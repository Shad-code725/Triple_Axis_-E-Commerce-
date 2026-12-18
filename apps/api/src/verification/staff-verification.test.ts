import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../common/session';
import { createTestApp, TEST_USER_HEADER } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';

// Sprint 3 task 5: the verification officer's queue and decisions on the real migrations
// (FR-PLT-07, FR-PLT-43; TC-PLT-07, TC-PLT-43; DB spec 11.1; ADR 0008).
const OLGA = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a'; // verification officer
const ADA = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b'; // admin, not an officer
const OWEN = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c'; // owner of the seller
const SELLER = '10000000-0000-4000-8000-000000000001';
const LATE = '10000000-0000-4000-8000-000000000002';
const SOON = '10000000-0000-4000-8000-000000000003';
const LATER = '10000000-0000-4000-8000-000000000004';
const ASKED = '10000000-0000-4000-8000-000000000005';

const principals: Record<string, Principal> = {
  olga: { userId: OLGA, memberships: [], staffRoles: ['verification_officer'] },
  ada: { userId: ADA, memberships: [], staffRoles: ['admin'] },
  owen: { userId: OWEN, memberships: [{ orgId: SELLER, role: 'owner', orgVerified: false, orgIsSeller: true }], staffRoles: [] },
};

let testDb: TestDb;
let app: INestApplication;
const cases: Record<string, string> = {};

const as = (who: string, method: 'get' | 'post', path: string) => {
  const r = request(app.getHttpServer())[method](`/api/v1/${path}`).set(TEST_USER_HEADER, who);
  return who === 'owen' ? r.set('X-Organisation-Id', SELLER) : r;
};
const decide = (id: string, body: object, who = 'olga') => as(who, 'post', `staff/verification-cases/${id}/decision`).send(body);

// A case submitted some hours ago, as the owner's route would have opened it.
async function openCase(org: string, level: string, hoursAgo: number): Promise<string> {
  const res = await testDb.db.query<{ id: string }>(
    `INSERT INTO identity.verification_cases (organisation_id, level, submitted_at) VALUES ($1, $2, now() - make_interval(hours => $3)) RETURNING id`,
    [org, level, hoursAgo],
  );
  return res.rows[0]?.id ?? '';
}

// A document that has passed the checks (task 4's checker writes these columns).
async function cleanDoc(caseId: string, docType: string): Promise<void> {
  const res = await testDb.db.query<{ id: string }>(
    `INSERT INTO identity.documents (case_id, doc_type, storage_key, sha256, uploaded_by) VALUES ($1, $2, gen_random_uuid()::text, 'h', $3) RETURNING id`,
    [caseId, docType, OWEN],
  );
  await testDb.db.query(
    `UPDATE identity.documents SET scan_status = 'clean', checked_at = now(), content_type = 'application/pdf', size_bytes = 10,
            data_key_enc = '\\x00'::bytea, key_version = 1 WHERE id = $1`,
    [res.rows[0]?.id],
  );
}

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.db.exec(`
    INSERT INTO identity.users (id, phone_e164, full_name) VALUES
      ('${OLGA}', '+250780000021', 'Olga Officer'), ('${ADA}', '+250780000022', 'Ada Admin'), ('${OWEN}', '+250780000023', 'Owen Owner');
    INSERT INTO identity.staff_roles (user_id, role) VALUES ('${OLGA}', 'verification_officer'), ('${ADA}', 'admin');
    INSERT INTO identity.organisations (id, kind, is_seller, seller_tier, legal_name) VALUES ('${SELLER}', 'business', true, 'starter', 'Duka Ltd');
    INSERT INTO identity.organisations (id, kind, legal_name) VALUES
      ('${LATE}', 'business', 'Late Ltd'), ('${SOON}', 'business', 'Soon Ltd'), ('${LATER}', 'business', 'Later Ltd'), ('${ASKED}', 'business', 'Asked Ltd');
    INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ('${SELLER}', '${OWEN}', 'owner');`);
  cases.late = await openCase(LATE, 'basic', 30);
  cases.later = await openCase(LATER, 'basic', 1);
  cases.soon = await openCase(SOON, 'basic', 5);
  cases.seller = await openCase(SELLER, 'full', 2);
  cases.asked = await openCase(ASKED, 'basic', 3);
  await testDb.db.query(`UPDATE identity.verification_cases SET status = 'needs_info', decided_by = $2, decision_reason = 'Send the TIN.' WHERE id = $1`, [
    cases.asked,
    OLGA,
  ]);
  app = await createTestApp({ pool: testDb.pool(), principals });
});

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

describe('the verification queue (FR-PLT-43, TC-PLT-43)', () => {
  it('is for verification officers only', async () => {
    await as('ada', 'get', 'staff/verification-cases').expect(403);
    await as('owen', 'get', 'staff/verification-cases').expect(403);
    await decide(cases.soon ?? '', { decision: 'rejected', reason: 'No.' }, 'ada').expect(403);
    await decide(cases.soon ?? '', { decision: 'rejected', reason: 'No.' }, 'owen').expect(403);
  });

  it('lists the cases waiting for an officer, oldest due first, with age and SLA timers; overdue cases are flagged', async () => {
    const res = await as('olga', 'get', 'staff/verification-cases').expect(200);
    expect(res.body.data.map((c: { id: string }) => c.id)).toEqual([cases.late, cases.soon, cases.seller, cases.later]);
    const [late, soon] = res.body.data;
    expect(late).toMatchObject({ organisation: { id: LATE, legal_name: 'Late Ltd', kind: 'business', is_seller: false }, level: 'basic', status: 'pending', overdue: true });
    expect(late.age_seconds).toBeGreaterThanOrEqual(30 * 3600);
    expect(late.age_seconds).toBeLessThan(30 * 3600 + 120);
    expect(late.time_left_seconds).toBeLessThanOrEqual(-6 * 3600);
    expect(late.time_left_seconds).toBeGreaterThan(-6 * 3600 - 120);
    expect(soon).toMatchObject({ overdue: false, missing: ['registration', 'tin'], documents: [], events: [{ action: 'submitted', reason: null }] });
    expect(soon.time_left_seconds).toBeGreaterThan(19 * 3600 - 120);
    expect(Date.parse(soon.due_at) - Date.parse(soon.submitted_at)).toBe(24 * 3600_000);
    // A case waiting for its owner is not in the queue.
    expect(res.body.data.map((c: { id: string }) => c.id)).not.toContain(cases.asked);
    expect(res.body.page).toEqual({ next_cursor: null, has_more: false });
  });

  it('pages with a cursor and refuses one it did not issue', async () => {
    const first = await as('olga', 'get', 'staff/verification-cases?limit=3').expect(200);
    expect(first.body.data).toHaveLength(3);
    expect(first.body.page.has_more).toBe(true);
    const second = await as('olga', 'get', `staff/verification-cases?limit=3&cursor=${first.body.page.next_cursor}`).expect(200);
    expect(second.body.data.map((c: { id: string }) => c.id)).toEqual([cases.later]);
    expect(second.body.page.has_more).toBe(false);
    const forged = Buffer.from(JSON.stringify({ due_at: 'yesterday', id: cases.late })).toString('base64url');
    await as('olga', 'get', `staff/verification-cases?cursor=${forged}`).expect(400);
    await as('olga', 'get', 'staff/verification-cases?status=approved').expect(400);
  });
});

describe('decisions (FR-PLT-07, TC-PLT-07)', () => {
  it('refuses a rejection or a request for information without a written reason', async () => {
    const id = cases.soon ?? '';
    const bare = await decide(id, { decision: 'rejected' }).expect(422);
    expect(bare.body.errors[0]).toMatchObject({ field: 'reason', message: 'A rejection needs a written reason.' });
    await decide(id, { decision: 'rejected', reason: '   ' }).expect(422);
    const ask = await decide(id, { decision: 'needs_info' }).expect(422);
    expect(ask.body.errors[0]).toMatchObject({ field: 'reason', message: 'Say what the owner needs to send.' });
    await decide(id, { decision: 'maybe', reason: 'x' }).expect(422);
    expect((await as('olga', 'get', 'staff/verification-cases')).body.data.find((c: { id: string }) => c.id === id).status).toBe('pending');
  });

  it('will not approve a case that lacks a required item', async () => {
    await cleanDoc(cases.seller ?? '', 'registration');
    const res = await decide(cases.seller ?? '', { decision: 'approved' }).expect(409);
    expect(res.body).toMatchObject({ code: 'verification_conflict', detail: 'The case cannot be approved while it lacks: tin, owner_id, premises_photo, shop_location.' });
  });

  it('approves a seller with registration, TIN, owner ID and shop location, storing the officer and the time', async () => {
    const id = cases.seller ?? '';
    for (const t of ['tin', 'owner_id', 'premises_photo']) await cleanDoc(id, t);
    await testDb.db.query(`UPDATE identity.organisations SET district = 'Gasabo', sector = 'Remera' WHERE id = $1`, [SELLER]);
    const before = Date.now();
    const res = await decide(id, { decision: 'approved' }).expect(200);
    expect(res.body).toMatchObject({ id, status: 'approved', overdue: false, decision_reason: null, missing: [] });
    expect(Date.parse(res.body.decided_at)).toBeGreaterThanOrEqual(before - 1000);
    expect(res.body.events.map((e: { action: string }) => e.action)).toEqual(['submitted', 'approved']);
    const row = await testDb.db.query<{ decided_by: string; decided_at: Date | null }>('SELECT decided_by, decided_at FROM identity.verification_cases WHERE id = $1', [id]);
    expect(row.rows[0]?.decided_by).toBe(OLGA);
    expect(row.rows[0]?.decided_at).not.toBeNull();
    // The owner sees the result (FR-PLT-08).
    const org = await as('owen', 'get', `organisations/${SELLER}`).expect(200);
    expect(org.body).toMatchObject({ verification_status: 'verified', verification_case: { id, status: 'approved' } });
    // It leaves the queue, and a decided case does not change.
    expect((await as('olga', 'get', 'staff/verification-cases')).body.data.map((c: { id: string }) => c.id)).not.toContain(id);
    const again = await decide(id, { decision: 'rejected', reason: 'Second thoughts.' }).expect(409);
    expect(again.body.detail).toBe('This case is already approved.');
  });

  it('asks for more information; then the case can only be rejected until the owner resubmits', async () => {
    const id = cases.late ?? '';
    const res = await decide(id, { decision: 'needs_info', reason: '  The TIN certificate is unreadable.  ' }).expect(200);
    expect(res.body).toMatchObject({ status: 'needs_info', decision_reason: 'The TIN certificate is unreadable.', overdue: false });
    expect((await testDb.db.query(`SELECT verification_status FROM identity.organisations WHERE id = $1`, [LATE])).rows[0]).toEqual({ verification_status: 'pending' });
    await decide(id, { decision: 'approved' }).expect(409);
    await decide(id, { decision: 'needs_info', reason: 'Again.' }).expect(409);
    const rejected = await decide(id, { decision: 'rejected', reason: 'No answer from the owner.' }).expect(200);
    expect(rejected.body).toMatchObject({ status: 'rejected', decision_reason: 'No answer from the owner.' });
    expect(rejected.body.events.map((e: { action: string }) => e.action)).toEqual(['submitted', 'info_requested', 'rejected']);
    expect((await testDb.db.query(`SELECT verification_status FROM identity.organisations WHERE id = $1`, [LATE])).rows[0]).toEqual({ verification_status: 'rejected' });
  });

  it('answers 404 for a case that does not exist', async () => {
    await decide('00000000-0000-4000-8000-000000000000', { decision: 'rejected', reason: 'x' }).expect(404);
    await decide('not-a-case', { decision: 'rejected', reason: 'x' }).expect(404);
  });

  it('audits each decision and publishes verification.decided to the outbox (FR-PLT-45)', async () => {
    const audit = await testDb.db.query<{ subject_id: string; actor_user_id: string; status: string }>(
      `SELECT subject_id, actor_user_id, details ->> 'status' AS status FROM platform.audit_log WHERE action = 'verification_case.decided' ORDER BY id`,
    );
    expect(audit.rows).toEqual([
      { subject_id: cases.seller, actor_user_id: OLGA, status: 'approved' },
      { subject_id: cases.late, actor_user_id: OLGA, status: 'needs_info' },
      { subject_id: cases.late, actor_user_id: OLGA, status: 'rejected' },
    ]);
    const outbox = await testDb.db.query<{ aggregate_id: string; payload: unknown }>(
      `SELECT aggregate_id, payload FROM platform.outbox WHERE event_type = 'verification.decided' ORDER BY id`,
    );
    expect(outbox.rows).toEqual([
      { aggregate_id: cases.seller, payload: { case_id: cases.seller, org_id: SELLER, status: 'approved' } },
      { aggregate_id: cases.late, payload: { case_id: cases.late, org_id: LATE, status: 'needs_info' } },
      { aggregate_id: cases.late, payload: { case_id: cases.late, org_id: LATE, status: 'rejected' } },
    ]);
  });
});

describe("an officer's own organisation (decision of 18 Dec 2026)", () => {
  it('refuses a decision on a case for an organisation the officer belongs to, leaves the case pending and audits the refusal', async () => {
    await testDb.db.query(`INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ($1, $2, 'accountant')`, [SOON, OLGA]);
    const res = await decide(cases.soon ?? '', { decision: 'rejected', reason: 'Not a real business.' }).expect(403);
    expect(res.body.code).toBe('forbidden');
    const after = await testDb.db.query(`SELECT status, decided_by FROM identity.verification_cases WHERE id = $1`, [cases.soon]);
    expect(after.rows).toEqual([{ status: 'pending', decided_by: null }]);
    const audit = await testDb.db.query(
      `SELECT actor_user_id, subject_type, subject_id, details FROM platform.audit_log WHERE action = 'verification_case.decision_refused'`,
    );
    expect(audit.rows).toEqual([
      {
        actor_user_id: OLGA,
        subject_type: 'verification_case',
        subject_id: cases.soon,
        details: { organisation_id: SOON, decision: 'rejected', why: 'officer_is_member', request_id: expect.any(String) },
      },
    ]);
  });

  it('lets the officer decide once the membership has ended', async () => {
    await testDb.db.query(`UPDATE identity.memberships SET status = 'removed' WHERE organisation_id = $1 AND user_id = $2`, [SOON, OLGA]);
    await decide(cases.soon ?? '', { decision: 'rejected', reason: 'The registration certificate is unreadable.' }).expect(200);
  });
});
