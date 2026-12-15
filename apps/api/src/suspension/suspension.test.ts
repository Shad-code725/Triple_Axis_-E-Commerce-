import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../auth/password';
import { CSRF_HEADER, SESSION_COOKIE, SessionService } from '../sessions/session.service';
import { memoryRedis } from '../testing/memory-redis';
import { createTestApp } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';

// Sprint 3 task 6: suspend and restore (FR-PLT-13, TC-PLT-13; ADR 0008), with real cookie sessions and
// sign-in, so "cannot sign in or act" is checked end to end.
const ADA = 'a0000000-0000-4000-8000-00000000000a'; // admin
const OLGA = 'a0000000-0000-4000-8000-00000000000b'; // verification officer
const BEN = 'a0000000-0000-4000-8000-00000000000c'; // owner of the shop
const ORG = 'b0000000-0000-4000-8000-000000000001';
const PASSWORD = 'suspension test password';
const BEN_PHONE = '0780000031';

let testDb: TestDb;
let app: INestApplication;
const http = () => request(app.getHttpServer());

interface Signed {
  cookie: string;
  csrf: string;
}
const session = async (userId: string, secondFactor = false): Promise<Signed> => {
  const created = await app.get(SessionService).create(userId, secondFactor);
  return { cookie: `${SESSION_COOKIE}=${created.token}`, csrf: created.csrfToken };
};
const get = (s: Signed, path: string, org?: string) => {
  const r = http().get(`/api/v1/${path}`).set('Cookie', s.cookie);
  return org === undefined ? r : r.set('X-Organisation-Id', org);
};
const post = (s: Signed, path: string, body: object) => http().post(`/api/v1/${path}`).set('Cookie', s.cookie).set(CSRF_HEADER, s.csrf).send(body);
const login = () => http().post('/api/v1/auth/login').send({ phone: BEN_PHONE, password: PASSWORD });

let admin: Signed;

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.db.query(
    `INSERT INTO identity.users (id, phone_e164, full_name, password_hash, phone_verified_at) VALUES
       ($1, '+250780000032', 'Ada Admin', NULL, now()), ($2, '+250780000033', 'Olga Officer', NULL, now()), ($3, '+250780000031', 'Ben Owner', $4, now())`,
    [ADA, OLGA, BEN, await hashPassword(PASSWORD)],
  );
  await testDb.db.exec(`
    INSERT INTO identity.staff_roles (user_id, role) VALUES ('${ADA}', 'admin'), ('${OLGA}', 'verification_officer');
    INSERT INTO identity.organisations (id, kind, is_seller, seller_tier, legal_name, verification_status) VALUES ('${ORG}', 'business', true, 'starter', 'Duka Ltd', 'verified');
    INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ('${ORG}', '${BEN}', 'owner');`);
  app = await createTestApp({ pool: testDb.pool(), sessions: 'cookie', redis: memoryRedis() });
  admin = await session(ADA, true);
});

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

describe('suspension (FR-PLT-13, TC-PLT-13)', () => {
  it('is for admins only, and needs a reason', async () => {
    const officer = await session(OLGA, true);
    await post(officer, `staff/organisations/${ORG}/suspension`, { action: 'suspend', reason: 'x' }).expect(403);
    await post(officer, `staff/users/${BEN}/suspension`, { action: 'suspend', reason: 'x' }).expect(403);
    await post(await session(BEN), `staff/users/${BEN}/suspension`, { action: 'suspend', reason: 'x' }).expect(403);
    const bare = await post(admin, `staff/users/${BEN}/suspension`, { action: 'suspend' }).expect(422);
    expect(bare.body.errors[0].field).toBe('reason');
    await post(admin, `staff/users/${BEN}/suspension`, { action: 'suspend', reason: '   ' }).expect(422);
    await post(admin, `staff/users/${BEN}/suspension`, { action: 'pause', reason: 'x' }).expect(422);
    await post(admin, 'staff/users/b0000000-0000-4000-8000-0000000000ff/suspension', { action: 'suspend', reason: 'x' }).expect(404);
    await post(admin, 'staff/organisations/nope/suspension', { action: 'suspend', reason: 'x' }).expect(404);
    expect((await testDb.db.query('SELECT count(*)::int AS n FROM identity.suspensions')).rows[0]).toEqual({ n: 0 });
  });

  it('a suspended person cannot sign in or act; restored, they can again', async () => {
    await login().expect(200);
    const ben = await session(BEN);
    await get(ben, 'me').expect(200);

    const res = await post(admin, `staff/users/${BEN}/suspension`, { action: 'suspend', reason: '  Reported fraud, under review.  ' }).expect(200);
    expect(res.body).toEqual({ id: BEN, status: 'suspended', suspended_at: expect.any(String), suspension_reason: 'Reported fraud, under review.' });
    // Suspending signs the person out everywhere at once, before any of their sessions is used again.
    expect(await app.get(SessionService).endAll(BEN)).toBe(0);
    await get(ben, 'me').expect(401);
    const refused = await login().expect(401);
    expect(refused.body.code).toBe('unauthenticated');
    const again = await post(admin, `staff/users/${BEN}/suspension`, { action: 'suspend', reason: 'Twice.' }).expect(409);
    expect(again.body).toMatchObject({ code: 'suspension_conflict', detail: 'This account is already suspended.' });

    const back = await post(admin, `staff/users/${BEN}/suspension`, { action: 'restore', reason: 'Review cleared the account.' }).expect(200);
    expect(back.body).toEqual({ id: BEN, status: 'active', suspended_at: null, suspension_reason: null });
    // The old session stays ended; signing in works again.
    await get(ben, 'me').expect(401);
    await login().expect(200);
    const twice = await post(admin, `staff/users/${BEN}/suspension`, { action: 'restore', reason: 'Twice.' }).expect(409);
    expect(twice.body.detail).toBe('This account is not suspended.');
  });

  it('an admin cannot suspend their own account', async () => {
    const res = await post(admin, `staff/users/${ADA}/suspension`, { action: 'suspend', reason: 'Oops.' }).expect(403);
    expect(res.body.detail).toBe('You cannot suspend your own account.');
  });

  it('a suspended organisation shows its members when and why; restore returns it to verified', async () => {
    const ben = await session(BEN);
    const res = await post(admin, `staff/organisations/${ORG}/suspension`, { action: 'suspend', reason: 'Trade licence expired.' }).expect(200);
    expect(res.body).toMatchObject({ id: ORG, status: 'suspended', suspension_reason: 'Trade licence expired.' });
    // The owner still signs in and sees the status and the reason (ADR 0008), and is no longer verified.
    const org = await get(ben, `organisations/${ORG}`, ORG).expect(200);
    expect(org.body).toMatchObject({ verification_status: 'suspended', suspension_reason: 'Trade licence expired.', suspended_at: expect.any(String) });
    const me = await get(ben, 'me').expect(200);
    expect(me.body.memberships).toEqual([expect.objectContaining({ organisation_id: ORG, verification_status: 'suspended' })]);
    await post(admin, `staff/organisations/${ORG}/suspension`, { action: 'suspend', reason: 'Twice.' }).expect(409);

    const back = await post(admin, `staff/organisations/${ORG}/suspension`, { action: 'restore', reason: 'New licence received.' }).expect(200);
    expect(back.body).toEqual({ id: ORG, status: 'verified', suspended_at: null, suspension_reason: null });
    expect((await get(ben, `organisations/${ORG}`, ORG).expect(200)).body).toMatchObject({ verification_status: 'verified', suspension_reason: null });
  });

  it('keeps each step with its reason and admin, and writes it to the audit log (FR-PLT-45)', async () => {
    const steps = await testDb.db.query(`SELECT subject_type, subject_id, action, reason, actor_id FROM identity.suspensions ORDER BY id`);
    expect(steps.rows).toEqual([
      { subject_type: 'user', subject_id: BEN, action: 'suspended', reason: 'Reported fraud, under review.', actor_id: ADA },
      { subject_type: 'user', subject_id: BEN, action: 'restored', reason: 'Review cleared the account.', actor_id: ADA },
      { subject_type: 'organisation', subject_id: ORG, action: 'suspended', reason: 'Trade licence expired.', actor_id: ADA },
      { subject_type: 'organisation', subject_id: ORG, action: 'restored', reason: 'New licence received.', actor_id: ADA },
    ]);
    const audit = await testDb.db.query(
      `SELECT action, subject_id, actor_user_id, details ->> 'reason' AS reason FROM platform.audit_log
        WHERE action IN ('user.suspended', 'user.restored', 'organisation.suspended', 'organisation.restored') ORDER BY id`,
    );
    expect(audit.rows).toEqual([
      { action: 'user.suspended', subject_id: BEN, actor_user_id: ADA, reason: 'Reported fraud, under review.' },
      { action: 'user.restored', subject_id: BEN, actor_user_id: ADA, reason: 'Review cleared the account.' },
      { action: 'organisation.suspended', subject_id: ORG, actor_user_id: ADA, reason: 'Trade licence expired.' },
      { action: 'organisation.restored', subject_id: ORG, actor_user_id: ADA, reason: 'New licence received.' },
    ]);
  });
});
