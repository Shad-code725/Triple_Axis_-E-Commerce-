import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../common/session';
import { createTestApp, TEST_USER_HEADER } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';

// Sprint 4 task 2: the category tree (FR-PLT-16, TC-PLT-16; ADR 0009). Anyone reads the active tree; admins
// create and change categories, each change audited (FR-PLT-45). The submit rule that refuses a product
// missing a required attribute is checked with the product routes (task 3) and in db/tests.
const ADA = '41000000-0000-4000-8000-000000000001'; // admin
const OLGA = '41000000-0000-4000-8000-000000000002'; // verification officer
const OWEN = '41000000-0000-4000-8000-000000000003'; // seller owner
const SELLER = '42000000-0000-4000-8000-000000000001';

const principals: Record<string, Principal> = {
  ada: { userId: ADA, memberships: [], staffRoles: ['admin'], secondFactor: true },
  olga: { userId: OLGA, memberships: [], staffRoles: ['verification_officer'], secondFactor: true },
  owen: { userId: OWEN, memberships: [{ orgId: SELLER, role: 'owner', orgVerified: true, orgIsSeller: true }], staffRoles: [] },
};

let testDb: TestDb;
let app: INestApplication;
const http = () => request(app.getHttpServer());
const as = (who: string | null, r: request.Test) => (who === null ? r : r.set(TEST_USER_HEADER, who));
const create = (who: string | null, body: object) => as(who, http().post('/api/v1/staff/categories')).send(body);
const patch = (who: string, id: string, etag: string | null, body: object) => {
  const r = as(who, http().patch(`/api/v1/staff/categories/${id}`));
  return (etag === null ? r : r.set('If-Match', etag)).send(body);
};
const tree = () => http().get('/api/v1/catalog/categories').expect(200);
const auditRows = async (action: string) =>
  (await testDb.db.query<{ actor_user_id: string; subject_id: string; details: Record<string, unknown> }>(
    'SELECT actor_user_id, subject_id, details FROM platform.audit_log WHERE action = $1 ORDER BY id', [action])).rows;

const DRILL_ATTRS = [
  { key: 'voltage', label: 'Voltage', type: 'number' },
  { key: 'power_source', label: 'Power source', type: 'choice', options: ['Battery', 'Mains'] },
];

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.db.exec(`
    INSERT INTO identity.users (id, phone_e164, full_name) VALUES
      ('${ADA}', '+250780000041', 'Ada Ingabire'), ('${OLGA}', '+250780000042', 'Olga Uwase'), ('${OWEN}', '+250780000043', 'Owen Mugisha');
    INSERT INTO identity.staff_roles (user_id, role) VALUES ('${ADA}', 'admin'), ('${OLGA}', 'verification_officer');
    INSERT INTO identity.organisations (id, kind, is_seller, seller_tier, legal_name, verification_status) VALUES ('${SELLER}', 'business', true, 'starter', 'Duka Ltd', 'verified');
    INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ('${SELLER}', '${OWEN}', 'owner');`);
  app = await createTestApp({ pool: testDb.pool(), principals });
});

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

describe('category tree (FR-PLT-16, TC-PLT-16)', () => {
  let tools = '';
  let drills = '';

  it('only an admin creates categories', async () => {
    await create(null, { slug: 'tools', name: 'Tools' }).expect(401);
    await create('owen', { slug: 'tools', name: 'Tools' }).expect(403);
    await create('olga', { slug: 'tools', name: 'Tools' }).expect(403);
    expect((await testDb.db.query('SELECT count(*)::int AS n FROM catalog.categories')).rows[0]).toEqual({ n: 0 });
  });

  it('an admin builds a tree with required attributes, and anyone reads it', async () => {
    const t = await create('ada', { slug: 'tools', name: 'Tools', sort_order: 10 }).expect(201);
    tools = t.body.id;
    expect(t.headers.etag).toBe(t.body.etag);
    const d = await create('ada', { slug: 'drills', name: 'Drills', parent_id: tools, required_attributes: DRILL_ATTRS }).expect(201);
    drills = d.body.id;
    await create('ada', { slug: 'saws', name: 'Saws', parent_id: tools, sort_order: 20 }).expect(201);
    await create('ada', { slug: 'paint', name: 'Paint', sort_order: 5 }).expect(201);

    const read = await tree();
    expect(read.body.data.map((c: { slug: string }) => c.slug)).toEqual(['paint', 'tools']);
    const toolsNode = read.body.data[1];
    expect(toolsNode.children.map((c: { slug: string }) => c.slug)).toEqual(['drills', 'saws']);
    expect(toolsNode.children[0].required_attributes).toEqual(DRILL_ATTRS);
    // Signed-in callers read the same tree.
    expect((await as('owen', http().get('/api/v1/catalog/categories')).expect(200)).body).toEqual(read.body);

    const created = await auditRows('category.created');
    expect(created).toHaveLength(4);
    expect(created[1]).toMatchObject({ actor_user_id: ADA, subject_id: drills, details: { slug: 'drills', name: 'Drills', parent_id: tools } });
  });

  it('refuses a bad category with field errors', async () => {
    const field = async (body: object) => (await create('ada', body).expect(422)).body.errors.map((e: { field: string }) => e.field);
    expect(await field({ slug: 'Power Tools', name: 'Power tools' })).toEqual(['slug']);
    expect(await field({ slug: 'tools', name: 'Tools again' })).toEqual(['slug']);
    expect(await field({ slug: 'x', name: '  ' })).toEqual(['name']);
    expect(await field({ slug: 'x', name: 'X', parent_id: '42000000-0000-4000-8000-0000000000ff' })).toEqual(['parent_id']);
    expect(await field({ slug: 'x', name: 'X', required_attributes: [{ key: 'v', label: 'V', type: 'choice' }] })).toEqual(['required_attributes.0.options']);
    expect(await field({ slug: 'x', name: 'X', required_attributes: [{ key: 'Volt', label: 'V', type: 'text' }] })).toEqual(['required_attributes.0.key']);
    expect(await field({ slug: 'x', name: 'X', required_attributes: [{ key: 'v', label: 'V', type: 'date' }] })).toEqual(['required_attributes.0.type']);
    expect(await field({ slug: 'x', name: 'X', required_attributes: [{ key: 'v', label: 'V', type: 'text' }, { key: 'v', label: 'W', type: 'number' }] })).toEqual(['required_attributes']);
    expect(await field({ slug: 'x', name: 'X', colour: 'red' })).toEqual(['(body)']);
  });

  it('an admin changes a category with If-Match; a stale ETag is refused', async () => {
    const list = await as('ada', http().get('/api/v1/staff/categories')).expect(200);
    const etag = list.body.data.find((c: { id: string }) => c.id === drills).etag;
    await patch('ada', drills, null, { name: 'Drills and drivers' }).expect(412);
    await patch('owen', drills, etag, { name: 'Drills and drivers' }).expect(403);
    const changed = await patch('ada', drills, etag, { name: 'Drills and drivers', required_attributes: [DRILL_ATTRS[0]] }).expect(200);
    expect(changed.body).toMatchObject({ name: 'Drills and drivers', required_attributes: [DRILL_ATTRS[0]] });
    await patch('ada', drills, etag, { name: 'Again' }).expect(412);
    const updated = await auditRows('category.updated');
    expect(updated).toHaveLength(1);
    expect(updated[0]?.details).toMatchObject({ changed: ['name', 'required_attributes'], before: { name: 'Drills' }, after: { name: 'Drills and drivers' } });
    // Saving the same values writes no audit row.
    await patch('ada', drills, changed.body.etag, { name: 'Drills and drivers' }).expect(200);
    expect(await auditRows('category.updated')).toHaveLength(1);
  });

  it('refuses a loop in the tree', async () => {
    const etag = (await as('ada', http().get('/api/v1/staff/categories')).expect(200)).body.data.find((c: { id: string }) => c.id === tools).etag;
    const loop = await patch('ada', tools, etag, { parent_id: drills }).expect(422);
    expect(loop.body.errors[0]).toMatchObject({ field: 'parent_id', code: 'loop' });
    await patch('ada', tools, etag, { parent_id: tools }).expect(422);
    await patch('ada', '42000000-0000-4000-8000-0000000000ff', etag, { name: 'X' }).expect(404);
    await patch('ada', 'not-an-id', etag, { name: 'X' }).expect(404);
  });

  it('a turned-off category leaves the tree with everything under it, and comes back when turned on', async () => {
    const etagOf = async (id: string) => (await as('ada', http().get('/api/v1/staff/categories')).expect(200)).body.data.find((c: { id: string }) => c.id === id).etag;
    await patch('ada', tools, await etagOf(tools), { active: false }).expect(200);
    expect((await tree()).body.data.map((c: { slug: string }) => c.slug)).toEqual(['paint']);
    const all = (await as('ada', http().get('/api/v1/staff/categories')).expect(200)).body.data;
    expect(all).toHaveLength(4);
    expect(all.find((c: { id: string }) => c.id === tools).active).toBe(false);
    await patch('ada', tools, await etagOf(tools), { active: true }).expect(200);
    expect((await tree()).body.data.map((c: { slug: string }) => c.slug)).toEqual(['paint', 'tools']);
    await patch('ada', drills, await etagOf(drills), { parent_id: null }).expect(200);
    expect((await tree()).body.data.map((c: { slug: string }) => c.slug)).toEqual(['drills', 'paint', 'tools']); // drills has sort order 0
  });

  it('a staff read is for admins only', async () => {
    await as('olga', http().get('/api/v1/staff/categories')).expect(403);
    await as('owen', http().get('/api/v1/staff/categories')).expect(403);
  });
});
