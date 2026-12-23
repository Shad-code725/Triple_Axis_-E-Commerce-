import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../common/session';
import { createTestApp, TEST_USER_HEADER } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';

// Sprint 4 task 3: the seller's products (FR-PLT-14, TC-PLT-14; ADR 0009), the submit half of TC-PLT-16,
// the verification lock on submit (FR-PLT-09; ADR 0008) and one seller never reaching another's products
// (NFR-SEC-02).
const SELLER = '51000000-0000-4000-8000-000000000001'; // verified
const OTHER = '51000000-0000-4000-8000-000000000002'; // another verified seller
const NEW = '51000000-0000-4000-8000-000000000003'; // unverified seller
const BUYER = '51000000-0000-4000-8000-000000000004'; // business buyer, not a seller
const U = (n: number) => `52000000-0000-4000-8000-00000000000${n}`;
const CAT = '53000000-0000-4000-8000-000000000001';
const OFF = '53000000-0000-4000-8000-000000000002';

const principals: Record<string, Principal> = {
  owen: { userId: U(1), memberships: [{ orgId: SELLER, role: 'owner', orgVerified: true, orgIsSeller: true }], staffRoles: [] },
  clerk: { userId: U(2), memberships: [{ orgId: SELLER, role: 'stock_clerk', orgVerified: true, orgIsSeller: true }], staffRoles: [] },
  rival: { userId: U(3), memberships: [{ orgId: OTHER, role: 'owner', orgVerified: true, orgIsSeller: true }], staffRoles: [] },
  newbie: { userId: U(4), memberships: [{ orgId: NEW, role: 'owner', orgVerified: false, orgIsSeller: true }], staffRoles: [] },
  bea: { userId: U(5), memberships: [{ orgId: BUYER, role: 'owner', orgVerified: true, orgIsSeller: false }], staffRoles: [] },
};
const ORG_OF: Record<string, string> = { owen: SELLER, clerk: SELLER, rival: OTHER, newbie: NEW, bea: BUYER };

let testDb: TestDb;
let app: INestApplication;
const call = (who: string, method: 'get' | 'post' | 'patch', path: string, orgId = ORG_OF[who] ?? '') =>
  request(app.getHttpServer())[method](`/api/v1/${path}`).set(TEST_USER_HEADER, who).set('X-Organisation-Id', orgId);

const DRILL = { category_id: CAT, title: 'Cordless drill 18 V', description: 'Two batteries and a charger.', channels: ['b2c', 'b2b'] };
const VARIANT = { sku: 'DRILL-18', unit: 'piece', price: 68000, opening_stock: 12, reorder_point: 3, unit_cost: 52000 };

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.db.exec(`
    INSERT INTO identity.users (id, phone_e164, full_name) VALUES
      ('${U(1)}', '+250780000051', 'Owen'), ('${U(2)}', '+250780000052', 'Clerk'), ('${U(3)}', '+250780000053', 'Rival'), ('${U(4)}', '+250780000054', 'Newbie'), ('${U(5)}', '+250780000055', 'Bea');
    INSERT INTO identity.organisations (id, kind, is_seller, seller_tier, legal_name, verification_status) VALUES
      ('${SELLER}', 'business', true, 'starter', 'Ikaze Hardware Ltd', 'verified'), ('${OTHER}', 'business', true, 'starter', 'Rival Ltd', 'verified'),
      ('${NEW}', 'business', true, 'starter', 'New Shop Ltd', 'unverified');
    INSERT INTO identity.organisations (id, kind, legal_name, verification_status) VALUES ('${BUYER}', 'business', 'Cafe Ltd', 'verified');
    INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES
      ('${SELLER}', '${U(1)}', 'owner'), ('${SELLER}', '${U(2)}', 'stock_clerk'), ('${OTHER}', '${U(3)}', 'owner'), ('${NEW}', '${U(4)}', 'owner'), ('${BUYER}', '${U(5)}', 'owner');
    INSERT INTO catalog.categories (id, slug, name, required_attributes) VALUES
      ('${CAT}', 'power-tools', 'Power tools', '[{"key":"voltage","label":"Voltage","type":"number"},{"key":"power_source","label":"Power source","type":"choice","options":["Battery","Mains"]}]');
    INSERT INTO catalog.categories (id, slug, name, active) VALUES ('${OFF}', 'old', 'Old', false);`);
  app = await createTestApp({ pool: testDb.pool(), principals });
});

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

describe('seller products (FR-PLT-14, TC-PLT-14)', () => {
  let productId = '';

  it('a seller creates a draft; an unknown channel is refused (TC-PLT-14)', async () => {
    const bad = await call('owen', 'post', 'seller/products').send({ ...DRILL, channels: ['b2c', 'b2x'] }).expect(422);
    expect(bad.body.errors[0].field).toBe('channels.1');
    await call('owen', 'post', 'seller/products').send({ ...DRILL, channels: [] }).expect(422);
    await call('owen', 'post', 'seller/products').send({ ...DRILL, channels: ['b2c', 'b2c'] }).expect(422);
    expect((await call('owen', 'post', 'seller/products').send({ ...DRILL, category_id: OFF }).expect(422)).body.errors[0]).toMatchObject({ field: 'category_id', code: 'turned_off' });
    expect((await call('owen', 'post', 'seller/products').send({ ...DRILL, attributes: { colour: 'red' } }).expect(422)).body.errors[0]).toMatchObject({ field: 'attributes.colour', code: 'unknown' });
    expect((await call('owen', 'post', 'seller/products').send({ ...DRILL, attributes: { voltage: 'high' } }).expect(422)).body.errors[0]).toMatchObject({ field: 'attributes.voltage', code: 'not_a_number' });

    const made = await call('owen', 'post', 'seller/products').send({ ...DRILL, attributes: { voltage: '18' } }).expect(201);
    productId = made.body.id;
    expect(made.body).toMatchObject({ status: 'draft', channels: ['b2c', 'b2b'], attributes: { voltage: '18' }, variants: [], missing_attributes: ['power_source'], unpriced_channels: ['b2b', 'b2c'] });
    expect(made.headers.etag).toBeDefined();
  });

  it('adds a variant with unit, price, opening stock and unit cost (TC-PLT-14)', async () => {
    const r = await call('owen', 'post', `seller/products/${productId}/variants`).send(VARIANT).expect(201);
    expect(r.body.variants).toHaveLength(1);
    expect(r.body.variants[0]).toMatchObject({ sku: 'DRILL-18', unit: 'piece', price: 68000, on_hand: 12, reserved: 0, reorder_point: 3, unit_cost: 52000 });
    expect(r.body.unpriced_channels).toEqual([]);
    const vid = r.body.variants[0].id;
    const prices = await testDb.db.query("SELECT channel, unit_price::int AS p FROM catalog.price_rules WHERE variant_id = $1 ORDER BY channel", [vid]);
    expect(prices.rows).toEqual([{ channel: 'b2b', p: 68000 }, { channel: 'b2c', p: 68000 }]);
    const moves = await testDb.db.query("SELECT delta, reason, note FROM catalog.stock_movements WHERE variant_id = $1", [vid]);
    expect(moves.rows).toEqual([{ delta: 12, reason: 'receive', note: 'Opening stock' }]);
    await call('owen', 'post', `seller/products/${productId}/variants`).send(VARIANT).expect(422);
    await call('owen', 'post', `seller/products/${productId}/variants`).send({ ...VARIANT, sku: 'X', price: 0 }).expect(422);
    await call('owen', 'post', `seller/products/${productId}/variants`).send({ ...VARIANT, sku: 'X', price: 10.5 }).expect(422);
  });

  it('a product missing a required attribute cannot be sent for review (TC-PLT-16)', async () => {
    const r = await call('owen', 'post', `seller/products/${productId}/submit`).expect(422);
    expect(r.body.errors).toEqual([{ field: 'attributes.power_source', code: 'required', message: 'This category needs a value for this detail.' }]);
  });

  it('edits with If-Match; a new channel gets the list price', async () => {
    const etag = (await call('owen', 'get', `seller/products/${productId}`).expect(200)).headers.etag as string;
    await call('owen', 'patch', `seller/products/${productId}`).send({ attributes: { voltage: '18', power_source: 'Battery' } }).expect(412);
    const r = await call('owen', 'patch', `seller/products/${productId}`).set('If-Match', etag).send({ attributes: { voltage: '18', power_source: 'Battery' }, channels: ['b2c', 'b2b', 'b2e'] }).expect(200);
    expect(r.body).toMatchObject({ missing_attributes: [], unpriced_channels: [], channels: ['b2c', 'b2b', 'b2e'] });
    await call('owen', 'patch', `seller/products/${productId}`).set('If-Match', etag).send({ title: 'Stale' }).expect(412);
    const v = r.body.variants[0];
    await call('owen', 'patch', `seller/variants/${v.id}`).send({ price: 65000 }).expect(412);
    const changed = await call('owen', 'patch', `seller/variants/${v.id}`).set('If-Match', v.etag).send({ price: 65000, unit_cost: 50000 }).expect(200);
    expect(changed.body.variants[0]).toMatchObject({ price: 65000, unit_cost: 50000, on_hand: 12 });
    const prices = await testDb.db.query("SELECT count(*)::int AS n FROM catalog.price_rules WHERE variant_id = $1 AND unit_price = 65000", [v.id]);
    expect(prices.rows[0]).toEqual({ n: 3 });
  });

  it('an unverified seller prepares drafts but cannot send them for review (FR-PLT-09)', async () => {
    const draft = await call('newbie', 'post', 'seller/products').send({ ...DRILL, attributes: { voltage: '12', power_source: 'Mains' } }).expect(201);
    await call('newbie', 'post', `seller/products/${draft.body.id}/variants`).send(VARIANT).expect(201);
    const r = await call('newbie', 'post', `seller/products/${draft.body.id}/submit`).expect(403);
    expect(r.body.code).toBe('verification_required');
  });

  it('a complete product is sent for review, audited, and then no longer changes', async () => {
    const r = await call('owen', 'post', `seller/products/${productId}/submit`).expect(200);
    expect(r.body.status).toBe('pending_review');
    const audit = await testDb.db.query("SELECT actor_user_id, subject_id, details FROM platform.audit_log WHERE action = 'product.submitted'");
    expect(audit.rows).toEqual([expect.objectContaining({ actor_user_id: U(1), subject_id: productId, details: expect.objectContaining({ organisation_id: SELLER, from: 'draft' }) })]);
    await call('owen', 'post', `seller/products/${productId}/submit`).expect(409);
    const etag = (await call('owen', 'get', `seller/products/${productId}`).expect(200)).headers.etag as string;
    expect((await call('owen', 'patch', `seller/products/${productId}`).set('If-Match', etag).send({ title: 'Changed' }).expect(409)).body.code).toBe('product_conflict');
    await call('owen', 'post', `seller/products/${productId}/variants`).send({ ...VARIANT, sku: 'DRILL-12' }).expect(409);
  });

  it('lists the seller\'s own products by status', async () => {
    await call('clerk', 'post', 'seller/products').send({ ...DRILL, title: 'Impact driver' }).expect(201);
    const all = await call('clerk', 'get', 'seller/products').expect(200);
    expect(all.body.data.map((p: { title: string }) => p.title)).toEqual(['Impact driver', 'Cordless drill 18 V']);
    const pending = await call('owen', 'get', 'seller/products?status=pending_review').expect(200);
    expect(pending.body.data).toEqual([expect.objectContaining({ id: productId, variant_count: 1, on_hand: 12 })]);
    const page1 = await call('owen', 'get', 'seller/products?limit=1').expect(200);
    expect(page1.body.page.has_more).toBe(true);
    const page2 = await call('owen', 'get', `seller/products?limit=1&cursor=${page1.body.page.next_cursor}`).expect(200);
    expect(page2.body.data[0].id).toBe(productId);
    await call('owen', 'get', 'seller/products?status=sold').expect(400);
  });

  it('one seller never reaches another seller\'s products (NFR-SEC-02)', async () => {
    const theirs = await call('rival', 'get', 'seller/products').expect(200);
    expect(theirs.body.data).toEqual([]);
    await call('rival', 'get', `seller/products/${productId}`).expect(404);
    await call('rival', 'patch', `seller/products/${productId}`).set('If-Match', '"x"').send({ title: 'Mine' }).expect(404);
    await call('rival', 'post', `seller/products/${productId}/submit`).expect(404);
    await call('rival', 'post', `seller/products/${productId}/variants`).send({ ...VARIANT, sku: 'R-1' }).expect(404);
    const vid = (await testDb.db.query<{ id: string }>('SELECT id FROM catalog.variants WHERE product_id = $1', [productId])).rows[0]?.id ?? '';
    await call('rival', 'patch', `seller/variants/${vid}`).set('If-Match', '"x"').send({ price: 1 }).expect(404);
    // Acting for an organisation that is not one's own is refused before anything is read.
    await call('rival', 'get', 'seller/products', SELLER).expect(403);
    // A business buyer is not a seller.
    await call('bea', 'get', 'seller/products').expect(403);
    await call('bea', 'post', 'seller/products').send(DRILL).expect(403);
  });
});
