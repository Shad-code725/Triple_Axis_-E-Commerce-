import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../common/session';
import { DocumentChecker } from '../documents/checker';
import { DOCUMENTS_CONFIG, documentsConfigFromEnv } from '../documents/documents.config';
import { OBJECT_STORE } from '../documents/object-store';
import { SCANNER } from '../documents/scanner';
import { type AppRoute, appRoutes } from '../testing/app-routes';
import { FakeScanner, MemoryObjectStore } from '../testing/memory-objects';
import { createTestApp, TEST_USER_HEADER } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';

// Sprint 3 task 9 (FR-PLT-45, TC-PLT-45): every privileged action writes an audit row. The inventory in
// docs/api/audit-inventory.json says, for every route that changes something and every staff route, which
// actions it writes or why it writes none. This test holds the inventory to the routes the API serves, then
// calls each route added this sprint and checks it writes exactly what the inventory says, as the caller, with
// the request id and without personal data (ADR 0005).

interface Entry { method: string; path: string; sprint: number; audit?: string[]; not_audited?: string; note?: string }
const inventory = (JSON.parse(readFileSync(join(__dirname, '..', '..', '..', '..', 'docs', 'api', 'audit-inventory.json'), 'utf8')) as { routes: Entry[] }).routes;
const shape = (path: string) => path.replace(/\{[^}]+\}|:[A-Za-z_]+/g, '{}');
const key = (method: string, path: string) => `${method} ${shape(path)}`;
// What must be in the inventory: anything that is not a read, and every staff route.
const needsEntry = (r: AppRoute) => r.method !== 'GET' || r.rule?.kind === 'staff';

const SELLER = '31000000-0000-4000-8000-000000000001';
const OWEN = '3a000000-0000-4000-8000-000000000001'; // owner of the seller
const OLGA = '3b000000-0000-4000-8000-000000000001'; // verification officer
const OSCAR = '3b000000-0000-4000-8000-000000000002'; // verification officer who is also a member of the seller
const ADA = '3c000000-0000-4000-8000-000000000001'; // admin
const BEN = '3d000000-0000-4000-8000-000000000001'; // a person an admin suspends
const PEOPLE = [
  { id: OWEN, phone: '+250780000031', name: 'Owen Mugisha' },
  { id: OLGA, phone: '+250780000032', name: 'Olga Uwase' },
  { id: OSCAR, phone: '+250780000033', name: 'Oscar Habimana' },
  { id: ADA, phone: '+250780000034', name: 'Ada Ingabire' },
  { id: BEN, phone: '+250780000035', name: 'Ben Nkurunziza' },
];

const principals: Record<string, Principal> = {
  owen: { userId: OWEN, memberships: [{ orgId: SELLER, role: 'owner', orgVerified: false, orgIsSeller: true }], staffRoles: [] },
  olga: { userId: OLGA, memberships: [], staffRoles: ['verification_officer'] },
  oscar: { userId: OSCAR, memberships: [{ orgId: SELLER, role: 'accountant', orgVerified: false, orgIsSeller: true }], staffRoles: ['verification_officer'] },
  ada: { userId: ADA, memberships: [], staffRoles: ['admin'], secondFactor: true },
};
const ids: Record<string, string> = { owen: OWEN, olga: OLGA, oscar: OSCAR, ada: ADA };

const config = documentsConfigFromEnv({});
const store = new MemoryObjectStore();
let testDb: TestDb;
let app: INestApplication;
let served: AppRoute[];

const call = (who: string, method: 'get' | 'post', path: string) => {
  const r = request(app.getHttpServer())[method](`/api/v1/${path}`).set(TEST_USER_HEADER, who);
  return who === 'owen' || who === 'oscar' ? r.set('X-Organisation-Id', SELLER) : r;
};

interface Row { action: string; actor_user_id: string | null; details: Record<string, unknown> }
// The audit rows one request wrote, and the route it went to, for the coverage check below.
const seen = new Map<string, Set<string>>();
async function audited(who: string, route: [method: string, path: string], send: () => PromiseLike<{ status: number }>, status: number): Promise<Row[]> {
  const before = await testDb.db.query<{ id: string }>('SELECT coalesce(max(id), 0)::text AS id FROM platform.audit_log');
  const res = await send();
  expect(res.status, `${route.join(' ')} as ${who}`).toBe(status);
  const rows = (
    await testDb.db.query<Row>('SELECT action, actor_user_id, details FROM platform.audit_log WHERE id > $1 ORDER BY id', [before.rows[0]?.id])
  ).rows;
  const k = key(...route);
  const actions = seen.get(k) ?? new Set<string>();
  for (const r of rows) {
    actions.add(r.action);
    // As the caller, with the request id, and people by id only (ADR 0005, DPPL).
    expect(r.actor_user_id, r.action).toBe(ids[who]);
    expect(typeof r.details.request_id, r.action).toBe('string');
    const text = JSON.stringify(r.details);
    for (const p of PEOPLE) {
      expect(text, r.action).not.toContain(p.name);
      expect(text, r.action).not.toContain(p.phone);
    }
  }
  seen.set(k, actions);
  return rows;
}
const actionsOf = (rows: Row[]) => rows.map((r) => r.action);

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.db.exec(`
    INSERT INTO identity.users (id, phone_e164, full_name) VALUES
      ${PEOPLE.map((p) => `('${p.id}', '${p.phone}', '${p.name}')`).join(', ')};
    INSERT INTO identity.staff_roles (user_id, role) VALUES ('${OLGA}', 'verification_officer'), ('${OSCAR}', 'verification_officer'), ('${ADA}', 'admin');
    INSERT INTO identity.organisations (id, kind, is_seller, seller_tier, legal_name) VALUES ('${SELLER}', 'business', true, 'starter', 'Duka Ltd');
    INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ('${SELLER}', '${OWEN}', 'owner'), ('${SELLER}', '${OSCAR}', 'accountant');`);
  app = await createTestApp({
    pool: testDb.pool(),
    principals,
    overrides: [
      [DOCUMENTS_CONFIG, config],
      [OBJECT_STORE, store],
      [SCANNER, new FakeScanner()],
    ],
  });
  served = appRoutes(app);
});

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

describe('the audit inventory (FR-PLT-45)', () => {
  it('lists every route that changes something and every staff route, and nothing the API does not serve', () => {
    const want = served.filter(needsEntry).map((r) => key(r.method, r.path)).sort();
    const listed = inventory.map((e) => key(e.method, e.path)).sort();
    expect(listed).toEqual(want);
    expect(new Set(listed).size, 'one entry per route').toBe(listed.length);
  });

  it('says for each route which actions it writes, or why it writes none', () => {
    for (const e of inventory) {
      const label = `${e.method} ${e.path}`;
      const writes = e.audit !== undefined;
      expect(writes !== (e.not_audited !== undefined), `${label}: audit or not_audited, not both`).toBe(true);
      if (writes) {
        expect(e.audit?.length, label).toBeGreaterThan(0);
        for (const a of e.audit ?? []) expect(a, label).toMatch(/^[a-z_]+\.[a-z_]+$/);
      } else expect(e.not_audited?.trim().length, label).toBeGreaterThan(10);
    }
  });
});

describe('each privileged action added in Sprint 3 writes its audit row (TC-PLT-45)', () => {
  it('verification, documents, decisions and suspension, as the inventory lists them', async () => {
    const submitted = await audited('owen', ['POST', '/organisations/{id}/verification-cases'], () => call('owen', 'post', `organisations/${SELLER}/verification-cases`).send({}), 201);
    expect(actionsOf(submitted)).toEqual(['verification_case.submitted']);
    const caseId = (await testDb.db.query<{ id: string }>('SELECT id FROM identity.verification_cases WHERE organisation_id = $1', [SELLER])).rows[0]?.id ?? '';

    const file = Buffer.from('%PDF-1.7\nregistration\n%%EOF\n');
    let storageKey = '';
    const upload = await audited(
      'owen',
      ['POST', '/uploads'],
      async () => {
        const res = await call('owen', 'post', 'uploads').send({ purpose: 'verification_document', content_type: 'application/pdf', size_bytes: file.length });
        storageKey = (res.body as { storage_key: string }).storage_key;
        return res;
      },
      201,
    );
    expect(upload).toEqual([]);
    await store.put(config.quarantineBucket, storageKey, file, 'application/pdf');
    const sha256 = createHash('sha256').update(file).digest('hex');
    const attached = await audited(
      'owen',
      ['POST', '/verification-cases/{id}/documents'],
      () => call('owen', 'post', `verification-cases/${caseId}/documents`).send({ doc_type: 'registration', storage_key: storageKey, sha256 }),
      201,
    );
    expect(actionsOf(attached)).toEqual(['document.attached']);
    expect(await app.get(DocumentChecker).runOnce()).toBe(1);
    const docId = (await testDb.db.query<{ id: string }>('SELECT id FROM identity.documents WHERE case_id = $1', [caseId])).rows[0]?.id ?? '';

    const queue = await audited('olga', ['GET', '/staff/verification-cases'], () => call('olga', 'get', 'staff/verification-cases'), 200);
    expect(queue).toEqual([]);
    const viewed = await audited('olga', ['GET', '/staff/documents/{id}/file'], () => call('olga', 'get', `staff/documents/${docId}/file`), 200);
    expect(actionsOf(viewed)).toEqual(['document.viewed']);

    // A refused request leaves no row, except the refusal the product owner asked to be recorded.
    const decision = ['POST', '/staff/verification-cases/{id}/decision'] as [string, string];
    expect(await audited('olga', decision, () => call('olga', 'post', `staff/verification-cases/${caseId}/decision`).send({ decision: 'rejected' }), 422)).toEqual([]);
    const refused = await audited('oscar', decision, () => call('oscar', 'post', `staff/verification-cases/${caseId}/decision`).send({ decision: 'needs_info', reason: 'Send the TIN.' }), 403);
    expect(actionsOf(refused)).toEqual(['verification_case.decision_refused']);
    const decided = await audited('olga', decision, () => call('olga', 'post', `staff/verification-cases/${caseId}/decision`).send({ decision: 'needs_info', reason: 'Send the TIN.' }), 200);
    expect(actionsOf(decided)).toEqual(['verification_case.decided']);

    const resubmitted = await audited('owen', ['POST', '/verification-cases/{id}/resubmit'], () => call('owen', 'post', `verification-cases/${caseId}/resubmit`), 200);
    expect(actionsOf(resubmitted)).toEqual(['verification_case.resubmitted']);

    const org = ['POST', '/staff/organisations/{id}/suspension'] as [string, string];
    const reason = 'Reported to support; under review.';
    expect(actionsOf(await audited('ada', org, () => call('ada', 'post', `staff/organisations/${SELLER}/suspension`).send({ action: 'suspend', reason }), 200))).toEqual(['organisation.suspended']);
    expect(await audited('ada', org, () => call('ada', 'post', `staff/organisations/${SELLER}/suspension`).send({ action: 'suspend', reason }), 409)).toEqual([]);
    expect(actionsOf(await audited('ada', org, () => call('ada', 'post', `staff/organisations/${SELLER}/suspension`).send({ action: 'restore', reason }), 200))).toEqual(['organisation.restored']);

    const user = ['POST', '/staff/users/{id}/suspension'] as [string, string];
    expect(actionsOf(await audited('ada', user, () => call('ada', 'post', `staff/users/${BEN}/suspension`).send({ action: 'suspend', reason }), 200))).toEqual(['user.suspended']);
    expect(actionsOf(await audited('ada', user, () => call('ada', 'post', `staff/users/${BEN}/suspension`).send({ action: 'restore', reason }), 200))).toEqual(['user.restored']);

    // Every Sprint 3 route was called, and wrote exactly the actions its entry lists.
    for (const e of inventory.filter((x) => x.sprint === 3)) {
      const label = `${e.method} ${e.path}`;
      expect(seen.has(key(e.method, e.path)), `${label} was not called`).toBe(true);
      expect([...(seen.get(key(e.method, e.path)) ?? [])].sort(), label).toEqual([...(e.audit ?? [])].sort());
    }
  });

  it('leaves the hash chain intact (TC-PLT-45, NFR-SEC-06)', async () => {
    const res = await call('ada', 'get', 'staff/audit-log/integrity').expect(200);
    expect(res.body).toMatchObject({ intact: true, first_broken_id: null });
    // The ten rows written above: submitted, attached, viewed, refused, decided, resubmitted, and two each for suspension.
    expect(res.body.rows_checked).toBe(10);
  });
});
