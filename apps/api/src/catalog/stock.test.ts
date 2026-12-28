import 'reflect-metadata';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../common/session';
import { createTestApp, TEST_USER_HEADER } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';

// Sprint 4 task 4: stock levels and the value of seller-owned stock (FR-SEL-02, TC-SEL-02; ADR 0009).
const SELLER = '71000000-0000-4000-8000-000000000001';
const OTHER = '71000000-0000-4000-8000-000000000002';
const U = (n: number) => `72000000-0000-4000-8000-00000000000${n}`;
const CAT = '73000000-0000-4000-8000-000000000001';

const member = (n: number, orgId: string, role: Principal['memberships'][number]['role']): Principal => ({
  userId: U(n),
  memberships: [{ orgId, role, orgVerified: true, orgIsSeller: true }],
  staffRoles: [],
});
const principals: Record<string, Principal> = {
  owen: member(1, SELLER, 'owner'),
  fin: member(2, SELLER, 'finance'),
  bought: member(3, SELLER, 'buyer'),
  books: member(4, SELLER, 'accountant'),
  rival: member(5, OTHER, 'owner'),
};
const ORG_OF: Record<string, string> = { owen: SELLER, fin: SELLER, bought: SELLER, books: SELLER, rival: OTHER };

let testDb: TestDb;
let app: INestApplication;
const call = (who: string, method: 'get' | 'post', path: string) =>
  request(app.getHttpServer())[method](`/api/v1/${path}`).set(TEST_USER_HEADER, who).set('X-Organisation-Id', ORG_OF[who] ?? '');

// The seller's stock, by hand:
//   Cordless drill  DRILL-18  on hand 12, reserved 4, reorder 3, cost 52 000  -> 624 000
//   Cordless drill  DRILL-12  on hand  2, reserved 0, reorder 5, cost 40 000  ->  80 000 (low: 2 <= 5)
//   Masonry bits    BITS-SET  on hand 30, reserved 0, reorder 0, no cost      -> not counted
//   Masonry bits    BITS-8    on hand  0, reserved 0, reorder 0, cost  1 500  ->       0 (low: 0 <= 0)
// Seller-owned stock = 704 000 RWF, from 3 variants with a cost; 1 not counted.
const VALUE = 12 * 52_000 + 2 * 40_000 + 0 * 1_500;

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.db.exec(`
    INSERT INTO identity.users (id, phone_e164, full_name) VALUES
      ('${U(1)}', '+250780000071', 'Owen'), ('${U(2)}', '+250780000072', 'Fin'), ('${U(3)}', '+250780000073', 'Bought'), ('${U(4)}', '+250780000074', 'Books'), ('${U(5)}', '+250780000075', 'Rival');
    INSERT INTO identity.organisations (id, kind, is_seller, seller_tier, legal_name, verification_status) VALUES
      ('${SELLER}', 'business', true, 'starter', 'Ikaze Hardware Ltd', 'verified'), ('${OTHER}', 'business', true, 'starter', 'Rival Ltd', 'verified');
    INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES
      ('${SELLER}', '${U(1)}', 'owner'), ('${SELLER}', '${U(2)}', 'finance'), ('${SELLER}', '${U(3)}', 'buyer'), ('${SELLER}', '${U(4)}', 'accountant'), ('${OTHER}', '${U(5)}', 'owner');
    INSERT INTO catalog.categories (id, slug, name) VALUES ('${CAT}', 'power-tools', 'Power tools');`);
  app = await createTestApp({ pool: testDb.pool(), principals });

  const product = async (who: string, title: string) => (await call(who, 'post', 'seller/products').send({ category_id: CAT, title, channels: ['b2c'] }).expect(201)).body.id as string;
  const variant = (who: string, pid: string, v: Record<string, unknown>) => call(who, 'post', `seller/products/${pid}/variants`).send({ unit: 'piece', price: 1000, ...v }).expect(201);
  const drill = await product('owen', 'Cordless drill');
  await variant('owen', drill, { sku: 'DRILL-18', opening_stock: 12, reorder_point: 3, unit_cost: 52_000 });
  await variant('owen', drill, { sku: 'DRILL-12', opening_stock: 2, reorder_point: 5, unit_cost: 40_000 });
  const bits = await product('owen', 'Masonry bits');
  await variant('owen', bits, { sku: 'BITS-SET', opening_stock: 30 });
  await variant('owen', bits, { sku: 'BITS-8', unit_cost: 1_500 });
  // Four held for a buyer who is paying (DB spec 4.2: a reservation raises reserved, not on_hand).
  await testDb.db.exec(`UPDATE catalog.stock_items SET reserved = 4 WHERE variant_id = (SELECT id FROM catalog.variants WHERE sku = 'DRILL-18')`);
  // Another seller's stock, which must never show.
  const theirs = await product('rival', 'Rival drill');
  await variant('rival', theirs, { sku: 'R-1', opening_stock: 500, unit_cost: 99_000 });
});

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

describe('GET /seller/stock (FR-SEL-02, TC-SEL-02)', () => {
  it('lists each variant with on hand, reserved, available, reorder point, the low-stock flag and its value', async () => {
    const r = await call('owen', 'get', 'seller/stock').expect(200);
    expect(r.body.data.map((s: Record<string, unknown>) => [s.product_title, s.sku, s.on_hand, s.reserved, s.available, s.reorder_point, s.low_stock, s.unit_cost, s.value])).toEqual([
      ['Cordless drill', 'DRILL-12', 2, 0, 2, 5, true, 40_000, 80_000],
      ['Cordless drill', 'DRILL-18', 12, 4, 8, 3, false, 52_000, 624_000],
      ['Masonry bits', 'BITS-8', 0, 0, 0, 0, true, 1_500, 0],
      ['Masonry bits', 'BITS-SET', 30, 0, 30, 0, false, null, null],
    ]);
  });

  it('values seller-owned stock as on hand times unit cost, and never guesses a missing cost', async () => {
    const r = await call('fin', 'get', 'seller/stock').expect(200);
    expect(r.body.seller_owned_stock).toEqual({ value: VALUE, counted_variants: 3, not_counted_variants: 1 });
    expect(VALUE).toBe(704_000);
  });

  it('pages through the variants and keeps the total over all of them', async () => {
    const first = await call('owen', 'get', 'seller/stock?limit=3').expect(200);
    expect(first.body.data).toHaveLength(3);
    expect(first.body.page.has_more).toBe(true);
    const second = await call('owen', 'get', `seller/stock?limit=3&cursor=${first.body.page.next_cursor}`).expect(200);
    expect(second.body.data.map((s: { sku: string }) => s.sku)).toEqual(['BITS-SET']);
    expect(second.body.page).toEqual({ has_more: false, next_cursor: null });
    expect(second.body.seller_owned_stock.value).toBe(VALUE);
  });

  it('lists only low stock with low=true', async () => {
    const r = await call('owen', 'get', 'seller/stock?low=true').expect(200);
    expect(r.body.data.map((s: { sku: string }) => s.sku)).toEqual(['DRILL-12', 'BITS-8']);
    await call('owen', 'get', 'seller/stock?low=yes').expect(400);
  });

  it('is for sellers only: the buyer and accountant of a seller organisation are not (DB spec 11)', async () => {
    await call('bought', 'get', 'seller/stock').expect(403);
    await call('books', 'get', 'seller/stock').expect(403);
  });

  it('one seller never sees another seller\'s stock or its value (NFR-SEC-02)', async () => {
    const r = await call('rival', 'get', 'seller/stock').expect(200);
    expect(r.body.data.map((s: { sku: string }) => s.sku)).toEqual(['R-1']);
    expect(r.body.seller_owned_stock).toEqual({ value: 500 * 99_000, counted_variants: 1, not_counted_variants: 0 });
    await call('rival', 'get', 'seller/stock').set('X-Organisation-Id', SELLER).expect(403);
  });
});

describe('no screen or response calls it platform-held stock (FR-SEL-02, TC-SEL-02)', () => {
  const PHRASE = /platform[\s-]*(held|owned)|held by the platform|owned by the platform/i;

  it('is not in the stock response', async () => {
    const r = await call('owen', 'get', 'seller/stock').expect(200);
    expect(JSON.stringify(r.body)).not.toMatch(PHRASE);
  });

  it('is not in the web app or the API source', () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        if (name === 'node_modules' || name === '.next' || name.startsWith('.')) return [];
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : /\.(tsx?|json)$/.test(name) ? [path] : [];
      });
    const root = join(__dirname, '..', '..', '..');
    const sources = [join(root, 'web', 'app'), join(root, 'web', 'components'), join(root, 'web', 'lib'), join(root, 'api', 'src')].flatMap(files);
    expect(sources.length).toBeGreaterThan(50);
    // This file names the phrase in order to look for it.
    const found = sources.filter((f) => !f.endsWith('stock.test.ts') && PHRASE.test(readFileSync(f, 'utf8')));
    expect(found).toEqual([]);
  });
});
