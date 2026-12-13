import 'reflect-metadata';
import { Body, Controller, type INestApplication, Post } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Member, Public, SignedIn } from '../common/access';
import { ApiError } from '../common/errors';
import type { Principal } from '../common/session';
import { createTestApp, TEST_USER_HEADER } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';
import { AuditService } from './audit.service';

// FR-PLT-45 / TC-PLT-45 and NFR-SEC-06 / TC-NFR-SEC-06 through the API, on the real migrations.
const ORG = '11111111-1111-4111-8111-111111111111';
const ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SAM = '55555555-5555-4555-8555-555555555555';
const SUE = '66666666-6666-4666-8666-666666666666';
const THING = '77777777-7777-4777-8777-777777777777';

const principals: Record<string, Principal> = {
  alice: { userId: ALICE, memberships: [{ orgId: ORG, role: 'owner', orgVerified: true, orgIsSeller: true }], staffRoles: [] },
  sam: { userId: SAM, memberships: [], staffRoles: ['admin'], secondFactor: true },
  sue: { userId: SUE, memberships: [], staffRoles: ['support_agent'] },
};

@Controller('test')
class ActionsController {
  constructor(private readonly audit: AuditService) {}

  @Post('act') @SignedIn()
  async act(@Body() body: { subject_id?: string }) {
    await this.audit.record({ action: 'thing.approved', subjectType: 'thing', subjectId: body.subject_id ?? THING, details: { reason: 'Documents complete' } });
    return { ok: true };
  }

  @Post('org-act') @Member(['owner'])
  async orgAct() {
    await this.audit.record({ action: 'thing.priced', subjectType: 'thing', subjectId: THING });
    return { ok: true };
  }

  @Post('act-then-fail') @SignedIn()
  async actThenFail() {
    await this.audit.record({ action: 'thing.rolled_back', subjectType: 'thing', subjectId: THING });
    throw new ApiError('illegal_transition');
  }

  @Post('anonymous') @Public()
  async anonymous() {
    await this.audit.record({ action: 'thing.anonymous', subjectType: 'thing' });
  }

  @Post('bad-action') @SignedIn()
  async badAction() {
    await this.audit.record({ action: 'Approved', subjectType: 'thing' });
  }
}

let testDb: TestDb;
let app: INestApplication;
const http = () => request(app.getHttpServer());
const as = (who: string) => ({ [TEST_USER_HEADER]: who });
const rowsFor = async (action: string) =>
  (await testDb.db.query<{ actor_user_id: string | null; actor_org_id: string | null; subject_id: string; details: Record<string, unknown> }>(
    `SELECT actor_user_id, actor_org_id, subject_id, details FROM platform.audit_log WHERE action = $1`, [action])).rows;

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.db.exec(`
    INSERT INTO identity.users (id, full_name, email) VALUES ('${ALICE}', 'Alice Uwase', 'alice@example.test');
    INSERT INTO identity.organisations (id, kind, is_seller, seller_tier, legal_name, verification_status)
      VALUES ('${ORG}', 'business', true, 'starter', 'Kigali Hardware Ltd', 'verified');
  `);
  app = await createTestApp({ pool: testDb.pool(), principals, controllers: [ActionsController] });
});

afterAll(async () => {
  await app?.close();
  await testDb?.stop();
});

describe('recording privileged actions (FR-PLT-45)', () => {
  it('writes the actor, subject, details and request ID inside the request', async () => {
    const requestId = crypto.randomUUID();
    await http().post('/api/v1/test/act').set(as('alice')).set('X-Request-Id', requestId).send({}).expect(201);
    const [row] = await rowsFor('thing.approved');
    expect(row).toMatchObject({ actor_user_id: ALICE, actor_org_id: null, subject_id: THING });
    expect(row?.details).toEqual({ reason: 'Documents complete', request_id: requestId });
  });

  it('records the organisation chosen with X-Organisation-Id', async () => {
    await http().post('/api/v1/test/org-act').set(as('alice')).set('X-Organisation-Id', ORG).expect(201);
    expect((await rowsFor('thing.priced'))[0]).toMatchObject({ actor_user_id: ALICE, actor_org_id: ORG });
  });

  it('rolls the audit row back with a failed request', async () => {
    await http().post('/api/v1/test/act-then-fail').set(as('alice')).expect(409);
    expect(await rowsFor('thing.rolled_back')).toEqual([]);
  });

  it('refuses audit rows from anonymous callers', async () => {
    expect((await http().post('/api/v1/test/anonymous').expect(403)).body.code).toBe('forbidden');
    expect(await rowsFor('thing.anonymous')).toEqual([]);
  });

  it('treats a malformed action name as a defect', async () => {
    expect((await http().post('/api/v1/test/bad-action').set(as('alice')).expect(500)).body.code).toBe('internal_error');
  });
});

describe('GET /staff/audit-log', () => {
  it('is for admins only', async () => {
    expect((await http().get('/api/v1/staff/audit-log').expect(401)).body.code).toBe('unauthenticated');
    expect((await http().get('/api/v1/staff/audit-log').set(as('alice')).expect(403)).body.code).toBe('forbidden');
    expect((await http().get('/api/v1/staff/audit-log').set(as('sue')).expect(403)).body.code).toBe('forbidden');
  });

  it('searches by subject and actor, newest first, a page at a time', async () => {
    const subject = crypto.randomUUID();
    for (let i = 0; i < 3; i++) await http().post('/api/v1/test/act').set(as('alice')).send({ subject_id: subject }).expect(201);

    const first = await http().get(`/api/v1/staff/audit-log?subject_id=${subject}&actor_user_id=${ALICE}&limit=2`).set(as('sam')).expect(200);
    expect(first.body.data).toHaveLength(2);
    expect(first.body.page.has_more).toBe(true);
    const ids = first.body.data.map((r: { id: string }) => Number(r.id));
    expect(ids[0]).toBeGreaterThan(ids[1]);
    expect(first.body.data[0]).toMatchObject({ action: 'thing.approved', subject_type: 'thing', subject_id: subject, actor_user_id: ALICE });
    expect(first.body.data[0].occurred_at).toMatch(/Z$/);
    expect(first.body.data[0].row_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(first.body.data[0].prev_hash).toMatch(/^[0-9a-f]{64}$/);

    const second = await http().get(`/api/v1/staff/audit-log?subject_id=${subject}&limit=2&cursor=${first.body.page.next_cursor}`).set(as('sam')).expect(200);
    expect(second.body.data).toHaveLength(1);
    expect(second.body.page).toEqual({ next_cursor: null, has_more: false });
  });

  it('filters by time range', async () => {
    const future = '2099-01-01T00:00:00Z';
    const res = await http().get(`/api/v1/staff/audit-log?occurred_from=${future}`).set(as('sam')).expect(200);
    expect(res.body.data).toEqual([]);
    const all = await http().get(`/api/v1/staff/audit-log?occurred_to=${future}&limit=100`).set(as('sam')).expect(200);
    expect(all.body.data.length).toBeGreaterThan(0);
  });

  it('refuses bad filters with invalid_query', async () => {
    const res = await http().get('/api/v1/staff/audit-log?subject_id=nope&occurred_from=2026-12-01&colour=red').set(as('sam')).expect(400);
    expect(res.body.code).toBe('invalid_query');
    expect(res.body.errors.map((e: { field: string }) => e.field).sort()).toEqual(['colour']);
    const values = await http().get('/api/v1/staff/audit-log?subject_id=nope&occurred_from=2026-12-01').set(as('sam')).expect(400);
    expect(values.body.errors.map((e: { field: string }) => e.field)).toEqual(['subject_id', 'occurred_from']);
  });
});

describe('GET /staff/audit-log/integrity (NFR-SEC-06)', () => {
  it('reports an intact chain, then names the first row whose content was changed', async () => {
    const intact = await http().get('/api/v1/staff/audit-log/integrity').set(as('sam')).expect(200);
    expect(intact.body).toMatchObject({ intact: true, first_broken_id: null });
    expect(intact.body.rows_checked).toBeGreaterThan(0);

    // Tamper as the table owner could, bypassing the append-only trigger.
    const { rows } = await testDb.db.query<{ id: string }>(`SELECT id::text AS id FROM platform.audit_log ORDER BY id OFFSET 1 LIMIT 1`);
    const victim = rows[0]?.id;
    await testDb.db.exec(`ALTER TABLE platform.audit_log DISABLE TRIGGER audit_append_only;
      UPDATE platform.audit_log SET details = '{"reason": "forged"}' WHERE id = ${victim};
      ALTER TABLE platform.audit_log ENABLE TRIGGER audit_append_only;`);

    const broken = await http().get('/api/v1/staff/audit-log/integrity').set(as('sam')).expect(200);
    expect(broken.body).toMatchObject({ intact: false, first_broken_id: victim });
  });

  it('is for admins only', async () => {
    await http().get('/api/v1/staff/audit-log/integrity').set(as('sue')).expect(403);
  });
});
