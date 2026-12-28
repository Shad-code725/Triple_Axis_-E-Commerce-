import 'reflect-metadata';
import { Controller, type INestApplication, Post, Req } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Member } from '../common/access';
import type { ApiRequest } from '../common/request-context';
import { currentDb } from '../db/database.service';
import { CSRF_HEADER, SESSION_COOKIE, SessionService } from '../sessions/session.service';
import { memoryRedis } from '../testing/memory-redis';
import { createTestApp } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';

// Sprint 3 task 7: the verification lock (FR-PLT-09, TC-PLT-09; DB spec 10.1; ADR 0008), for the locked
// action that existed then: a seller publishing a listing. A probe stands in for "publish". Since Sprint 5 a
// listing goes live only through staff review (migration 18), so once the lock lifts the database still
// refuses the seller's own write with 403 forbidden, never verification_required; the real path (send for
// review, then an admin's approval) is tested in staff-products.test.ts. Statuses change only through the real routes (owner submit,
// officer decision, admin suspension), and every call goes through real cookie sessions, so the lock reads
// the organisation's status as it is at that request.
const ADA = 'c0000000-0000-4000-8000-00000000000a'; // admin
const OLGA = 'c0000000-0000-4000-8000-00000000000b'; // verification officer
const BEN = 'c0000000-0000-4000-8000-00000000000c'; // owner of the shop
const MIA = 'c0000000-0000-4000-8000-00000000000d'; // its manager
const SHOP = 'd0000000-0000-4000-8000-000000000001';
let category = '';
// How often the guarded handler ran: a refusal by the API check never reaches it.
let reached = 0;

const publishActive = async (req: ApiRequest) => {
  const res = await currentDb().query<{ id: string }>(
    `INSERT INTO catalog.products (seller_org_id, category_id, title, status) VALUES ($1, $2, 'Isombe flour 1 kg', 'active') RETURNING id`,
    [req.orgId, category],
  );
  return { id: res.rows[0]?.id };
};

@Controller('lock-probe')
class PublishProbe {
  // As the product route will declare it: the API's policy check (verification_required).
  @Post('publish') @Member(['owner', 'manager'], { seller: true, verified: true })
  publish(@Req() req: ApiRequest) {
    reached += 1;
    return publishActive(req);
  }

  // The same write without the API's check: the database rule behind it (07_rls.sql, migration 14).
  @Post('publish-unguarded') @Member(['owner', 'manager'], { seller: true })
  unguarded(@Req() req: ApiRequest) {
    return publishActive(req);
  }
}

let testDb: TestDb;
let app: INestApplication;
interface Signed {
  cookie: string;
  csrf: string;
}
const session = async (userId: string, secondFactor = false): Promise<Signed> => {
  const created = await app.get(SessionService).create(userId, secondFactor);
  return { cookie: `${SESSION_COOKIE}=${created.token}`, csrf: created.csrfToken };
};
const post = (s: Signed, path: string, body: object = {}, org?: string) => {
  const r = http().post(`/api/v1/${path}`).set('Cookie', s.cookie).set(CSRF_HEADER, s.csrf);
  return (org === undefined ? r : r.set('X-Organisation-Id', org)).send(body);
};
const http = () => request(app.getHttpServer());
let ben: Signed;
let mia: Signed;
let olga: Signed;
let ada: Signed;

// Both ways in: the API check answers verification_required, and so does the database behind it.
async function expectLocked(status: string) {
  expect((await http().get(`/api/v1/organisations/${SHOP}`).set('Cookie', ben.cookie).set('X-Organisation-Id', SHOP)).body.verification_status).toBe(status);
  const before = reached;
  for (const who of [ben, mia]) {
    const guarded = await post(who, 'lock-probe/publish', {}, SHOP).expect(403);
    expect(guarded.body.code, `${status}: API check`).toBe('verification_required');
    const unguarded = await post(who, 'lock-probe/publish-unguarded', {}, SHOP).expect(403);
    expect(unguarded.body.code, `${status}: database rule`).toBe('verification_required');
  }
  expect(reached, `${status}: the API check refuses before the handler`).toBe(before);
  const live = await testDb.db.query(`SELECT count(*)::int AS n FROM catalog.products WHERE seller_org_id = $1 AND status = 'active'`, [SHOP]);
  return live.rows[0] as { n: number };
}

async function cleanDoc(caseId: string, docType: string) {
  const res = await testDb.db.query<{ id: string }>(
    `INSERT INTO identity.documents (case_id, doc_type, storage_key, sha256, uploaded_by) VALUES ($1, $2, gen_random_uuid()::text, 'h', $3) RETURNING id`,
    [caseId, docType, BEN],
  );
  await testDb.db.query(
    `UPDATE identity.documents SET scan_status = 'clean', checked_at = now(), content_type = 'application/pdf', size_bytes = 10,
            data_key_enc = '\\x00'::bytea, key_version = 1 WHERE id = $1`,
    [res.rows[0]?.id],
  );
}

// The lock has lifted: the API check lets the seller through to the handler, and the database answers with
// the review rule (migration 18), not the verification lock.
const liftedFor = async (who: Signed, path: string) => {
  const before = reached;
  const res = await post(who, path, {}, SHOP).expect(403);
  expect(res.body.code).toBe('forbidden');
  if (path === 'lock-probe/publish') expect(reached).toBe(before + 1);
};

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.db.exec(`
    INSERT INTO identity.users (id, phone_e164, full_name) VALUES
      ('${ADA}', '+250780000041', 'Ada Admin'), ('${OLGA}', '+250780000042', 'Olga Officer'),
      ('${BEN}', '+250780000043', 'Ben Owner'), ('${MIA}', '+250780000044', 'Mia Manager');
    INSERT INTO identity.staff_roles (user_id, role) VALUES ('${ADA}', 'admin'), ('${OLGA}', 'verification_officer');
    INSERT INTO identity.organisations (id, kind, is_seller, seller_tier, legal_name, district, sector)
      VALUES ('${SHOP}', 'business', true, 'starter', 'Duka Ltd', 'Nyarugenge', 'Nyamirambo');
    INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ('${SHOP}', '${BEN}', 'owner'), ('${SHOP}', '${MIA}', 'manager');`);
  category = (await testDb.db.query<{ id: string }>(`INSERT INTO catalog.categories (slug, name) VALUES ('flour', 'Flour') RETURNING id`)).rows[0]?.id ?? '';
  app = await createTestApp({ pool: testDb.pool(), sessions: 'cookie', redis: memoryRedis(), controllers: [PublishProbe] });
  [ben, mia, olga, ada] = await Promise.all([session(BEN), session(MIA), session(OLGA), session(ADA, true)]);
});

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

describe('the verification lock on publishing (FR-PLT-09, TC-PLT-09)', () => {
  it('holds while the seller is unverified, pending, asked for more, or rejected', async () => {
    expect(await expectLocked('unverified')).toEqual({ n: 0 });

    const first = await post(ben, `organisations/${SHOP}/verification-cases`, {}, SHOP).expect(201);
    expect(await expectLocked('pending')).toEqual({ n: 0 });

    await post(olga, `staff/verification-cases/${first.body.id}/decision`, { decision: 'needs_info', reason: 'Send the TIN certificate.' }).expect(200);
    expect(await expectLocked('pending')).toEqual({ n: 0 });

    await post(olga, `staff/verification-cases/${first.body.id}/decision`, { decision: 'rejected', reason: 'The documents name another business.' }).expect(200);
    expect(await expectLocked('rejected')).toEqual({ n: 0 });
  });

  it('lifts for the owner and manager once an officer approves', async () => {
    const second = await post(ben, `organisations/${SHOP}/verification-cases`, {}, SHOP).expect(201);
    for (const t of ['registration', 'tin', 'owner_id', 'premises_photo']) await cleanDoc(second.body.id, t);
    await post(olga, `staff/verification-cases/${second.body.id}/decision`, { decision: 'approved' }).expect(200);
    await liftedFor(ben, 'lock-probe/publish');
    await liftedFor(mia, 'lock-probe/publish-unguarded');
    // Two listings, as staff review leaves them (written here as the table owner): the suspension below
    // must leave them in place, hidden (migration 15).
    await testDb.db.query(
      `INSERT INTO catalog.products (seller_org_id, category_id, title, status) VALUES ($1, $2, 'Isombe flour 1 kg', 'active'), ($1, $2, 'Isombe flour 5 kg', 'active')`,
      [SHOP, category],
    );
  });

  it('holds again while the seller is suspended, and lifts on restore', async () => {
    await post(ada, `staff/organisations/${SHOP}/suspension`, { action: 'suspend', reason: 'Licence expired.' }).expect(200);
    expect(await expectLocked('suspended')).toEqual({ n: 2 });
    await post(ada, `staff/organisations/${SHOP}/suspension`, { action: 'restore', reason: 'New licence received.' }).expect(200);
    await liftedFor(mia, 'lock-probe/publish');
  });

  it('holds for staff writes too: an unverified seller\'s draft cannot be made live (migration 14)', async () => {
    await testDb.db.query(`INSERT INTO identity.organisations (id, kind, is_seller, seller_tier, legal_name) VALUES ('d0000000-0000-4000-8000-000000000002', 'business', true, 'starter', 'New Ltd')`);
    const draft = await testDb.db.query<{ id: string }>(
      `INSERT INTO catalog.products (seller_org_id, category_id, title) VALUES ('d0000000-0000-4000-8000-000000000002', $1, 'Draft') RETURNING id`,
      [category],
    );
    await expect(testDb.db.query(`UPDATE catalog.products SET status = 'active' WHERE id = $1`, [draft.rows[0]?.id])).rejects.toThrow(/verification lock/);
  });
});
