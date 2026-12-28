import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { kigaliParts } from '@mercado-atlas/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../common/session';
import { createTestApp, TEST_USER_HEADER } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';
import { kigaliWindow } from './dashboard.service';

// Sprint 4 task 5: the seller dashboard (FR-SEL-01, TC-SEL-01; ADR 0009).
const SELLER = '81000000-0000-4000-8000-000000000001';
const OTHER = '81000000-0000-4000-8000-000000000002';
const CAFE = '81000000-0000-4000-8000-000000000003';
const U = (n: number) => `82000000-0000-4000-8000-00000000000${n}`;
const CAT = '83000000-0000-4000-8000-000000000001';

const member = (n: number, orgId: string, role: Principal['memberships'][number]['role'], seller = true): Principal => ({
  userId: U(n),
  memberships: [{ orgId, role, orgVerified: true, orgIsSeller: seller }],
  staffRoles: [],
});
const principals: Record<string, Principal> = {
  owen: member(1, SELLER, 'owner'),
  bought: member(2, SELLER, 'buyer'),
  books: member(3, SELLER, 'accountant'),
  rival: member(4, OTHER, 'owner'),
  cafe: member(5, CAFE, 'owner', false),
};
const ORG_OF: Record<string, string> = { owen: SELLER, bought: SELLER, books: SELLER, rival: OTHER, cafe: CAFE };

let testDb: TestDb;
let app: INestApplication;
const call = (who: string, path: string) => request(app.getHttpServer()).get(`/api/v1/${path}`).set(TEST_USER_HEADER, who).set('X-Organisation-Id', ORG_OF[who] ?? '');
const kigaliDay = (msAgo: number) => {
  const p = kigaliParts(new Date(Date.now() - msAgo));
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
};
const DAY = 86_400_000;
const v: Record<string, string> = {};
const order: Record<string, string> = {};

// The seller's orders, and what the dashboard must make of them over the last 30 days, by hand:
//   1 b2c completed  paid  1 day ago   50 000 = 2 x 25 000 drill (single)          revenue
//   2 b2b delivered  paid  3 days ago 120 000 = 4 x 22 000 single + 2 x 16 000 pack revenue
//   3 b2e paid       paid 10 days ago 300 000 = 10 x 30 000 ladder                 revenue, queue (accept by)
//   4 b2c refunded   paid  5 days ago  40 000                                       not revenue (refunded)
//   5 b2b cancelled  paid  6 days ago  70 000                                       not revenue (cancelled)
//   6 b2c placed     prepaid, unpaid   15 000                                       not revenue, not queued
//   7 b2b placed     net_30, unpaid    60 000                                       queue (credit terms, accept by)
//   8 b2c completed  paid 40 days ago  99 000                                       outside the window
//   9 b2c accepted   paid  2 days ago  20 000 = 1 x 20 000 single                  revenue, queue
// Revenue 50 000 + 120 000 + 300 000 + 20 000 = 490 000 RWF from 4 orders.
// Channels: b2c 70 000 (2), b2b 120 000 (1), b2e 300 000 (1).
// Top products: Ladder 300 000 (10), Cordless drill 50 000 + 88 000 + 32 000 + 20 000 = 190 000 (9).
const REVENUE = 50_000 + 120_000 + 300_000 + 20_000;

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.db.exec(`
    INSERT INTO identity.users (id, phone_e164, full_name) VALUES
      ('${U(1)}', '+250780000081', 'Owen'), ('${U(2)}', '+250780000082', 'Bought'), ('${U(3)}', '+250780000083', 'Books'), ('${U(4)}', '+250780000084', 'Rival'), ('${U(5)}', '+250780000085', 'Cafe'), ('${U(6)}', '+250780000086', 'Shopper');
    INSERT INTO identity.organisations (id, kind, is_seller, seller_tier, legal_name, verification_status) VALUES
      ('${SELLER}', 'business', true, 'starter', 'Ikaze Hardware Ltd', 'verified'), ('${OTHER}', 'business', true, 'starter', 'Rival Ltd', 'verified');
    INSERT INTO identity.organisations (id, kind, legal_name, verification_status) VALUES ('${CAFE}', 'business', 'Cafe Ltd', 'verified');
    INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES
      ('${SELLER}', '${U(1)}', 'owner'), ('${SELLER}', '${U(2)}', 'buyer'), ('${SELLER}', '${U(3)}', 'accountant'), ('${OTHER}', '${U(4)}', 'owner'), ('${CAFE}', '${U(5)}', 'owner');
    INSERT INTO catalog.categories (id, slug, name) VALUES ('${CAT}', 'power-tools', 'Power tools');`);
  app = await createTestApp({ pool: testDb.pool(), principals });

  const post = (who: string, path: string, body: object) =>
    request(app.getHttpServer()).post(`/api/v1/${path}`).set(TEST_USER_HEADER, who).set('X-Organisation-Id', ORG_OF[who] ?? '').send(body).expect(201);
  const product = async (who: string, title: string) => (await post(who, 'seller/products', { category_id: CAT, title, channels: ['b2c', 'b2b', 'b2e'] })).body.id as string;
  const variant = async (who: string, pid: string, sku: string, stock: number, reorder: number) => {
    const p = (await post(who, `seller/products/${pid}/variants`, { sku, unit: 'piece', price: 1000, opening_stock: stock, reorder_point: reorder })).body;
    v[sku] = p.variants.find((x: { sku: string }) => x.sku === sku).id;
  };
  const drill = await product('owen', 'Cordless drill');
  await variant('owen', drill, 'DRILL-S', 2, 5); // low: 2 <= 5
  await variant('owen', drill, 'DRILL-C2', 50, 5);
  const ladder = await product('owen', 'Ladder');
  await variant('owen', ladder, 'LADDER', 0, 0); // low: sold out
  const theirs = await product('rival', 'Rival drill');
  await variant('rival', theirs, 'R-1', 1, 9);

  const ago = (ms: number) => `now() - interval '${Math.round(ms / 1000)} seconds'`;
  const add = async (
    key: string,
    o: { seller?: string; channel: string; status: string; total: number; paidAgo: number | null; placedAgo: number; terms?: string },
    lines: Array<[string, number, number]>,
  ) => {
    const buyer = o.channel === 'b2c' ? [U(6), 'NULL'] : [U(5), `'${CAFE}'`];
    const r = await testDb.db.query<{ id: string }>(
      `INSERT INTO orders.orders (reference, channel, buyer_user_id, buyer_org_id, seller_org_id, status, payment_terms, subtotal, total, placed_at, paid_at, accept_by)
       VALUES ('T-${key}', '${o.channel}', '${buyer[0]}', ${buyer[1]}, '${o.seller ?? SELLER}', '${o.status}', '${o.terms ?? 'prepaid'}', ${o.total}, ${o.total},
               ${ago(o.placedAgo)}, ${o.paidAgo === null ? 'NULL' : ago(o.paidAgo)}, ${ago(o.placedAgo)} + interval '24 hours') RETURNING id`,
    );
    order[key] = r.rows[0]?.id ?? '';
    for (const [sku, qty, price] of lines) {
      await testDb.db.query(`INSERT INTO orders.order_lines (order_id, variant_id, title, sku, qty, unit_price, line_total) VALUES ($1, $2, 'line', $3, $4, $5, $6)`, [
        order[key], v[sku], sku, qty, price, qty * price,
      ]);
    }
  };
  const H = 3_600_000;
  await add('1', { channel: 'b2c', status: 'completed', total: 50_000, paidAgo: DAY, placedAgo: DAY + H }, [['DRILL-S', 2, 25_000]]);
  await add('2', { channel: 'b2b', status: 'delivered', total: 120_000, paidAgo: 3 * DAY, placedAgo: 3 * DAY + H }, [['DRILL-S', 4, 22_000], ['DRILL-C2', 2, 16_000]]);
  await add('3', { channel: 'b2e', status: 'paid', total: 300_000, paidAgo: 10 * DAY, placedAgo: 10 * DAY + H }, [['LADDER', 10, 30_000]]);
  await add('4', { channel: 'b2c', status: 'refunded', total: 40_000, paidAgo: 5 * DAY, placedAgo: 5 * DAY + H }, [['DRILL-S', 1, 40_000]]);
  await add('5', { channel: 'b2b', status: 'cancelled', total: 70_000, paidAgo: 6 * DAY, placedAgo: 6 * DAY + H }, [['DRILL-C2', 1, 70_000]]);
  await add('6', { channel: 'b2c', status: 'placed', total: 15_000, paidAgo: null, placedAgo: 4 * H }, [['DRILL-S', 1, 15_000]]);
  await add('7', { channel: 'b2b', status: 'placed', total: 60_000, paidAgo: null, placedAgo: DAY / 2, terms: 'net_30' }, [['DRILL-C2', 3, 20_000]]);
  await add('8', { channel: 'b2c', status: 'completed', total: 99_000, paidAgo: 40 * DAY, placedAgo: 41 * DAY }, [['DRILL-S', 1, 99_000]]);
  await add('9', { channel: 'b2c', status: 'accepted', total: 20_000, paidAgo: 2 * DAY, placedAgo: 2 * DAY + H }, [['DRILL-S', 1, 20_000]]);
  // Another seller's order, which must never show.
  await add('R', { seller: OTHER, channel: 'b2c', status: 'paid', total: 1_000_000, paidAgo: DAY, placedAgo: DAY }, [['R-1', 1, 1_000_000]]);
});

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

describe('GET /seller/dashboard (FR-SEL-01, TC-SEL-01)', () => {
  it('counts paid orders that were not cancelled or refunded as revenue, matching the hand-computed total', async () => {
    const d = (await call('owen', 'seller/dashboard').expect(200)).body;
    expect(d).toMatchObject({ days: 30, ...kigaliWindow(30) });
    expect(d.revenue.total).toBe(REVENUE);
    expect(d.revenue.total).toBe(490_000);
    expect(d.revenue.orders).toBe(4);
  });

  it('gives the revenue trend by Kigali day, every day of the window present', async () => {
    const d = (await call('owen', 'seller/dashboard').expect(200)).body;
    expect(d.revenue.by_day).toHaveLength(30);
    expect(d.revenue.by_day[0].date).toBe(d.from);
    expect(d.revenue.by_day[29].date).toBe(d.to);
    const on = (msAgo: number) => d.revenue.by_day.find((x: { date: string }) => x.date === kigaliDay(msAgo));
    expect(on(DAY)).toMatchObject({ revenue: 50_000, orders: 1 });
    expect(on(2 * DAY)).toMatchObject({ revenue: 20_000, orders: 1 });
    expect(on(3 * DAY)).toMatchObject({ revenue: 120_000, orders: 1 });
    expect(on(10 * DAY)).toMatchObject({ revenue: 300_000, orders: 1 });
    expect(on(5 * DAY)).toMatchObject({ revenue: 0, orders: 0 });
    expect(d.revenue.by_day.reduce((t: number, x: { revenue: number }) => t + x.revenue, 0)).toBe(REVENUE);
  });

  it('shows orders by status, the channel mix and the top products', async () => {
    const d = (await call('owen', 'seller/dashboard').expect(200)).body;
    expect(d.orders_by_status).toEqual({ accepted: 1, cancelled: 1, completed: 1, delivered: 1, paid: 1, placed: 2, refunded: 1 });
    expect(d.channel_mix).toEqual([
      { channel: 'b2c', revenue: 70_000, orders: 2 },
      { channel: 'b2b', revenue: 120_000, orders: 1 },
      { channel: 'b2e', revenue: 300_000, orders: 1 },
    ]);
    expect(d.top_products.map((p: { title: string; qty: number; revenue: number }) => [p.title, p.qty, p.revenue])).toEqual([
      ['Ladder', 10, 300_000],
      ['Cordless drill', 9, 190_000],
    ]);
  });

  it('lists low-stock alerts and the order queue with deadlines', async () => {
    const d = (await call('owen', 'seller/dashboard').expect(200)).body;
    expect(d.low_stock).toEqual({
      items: [
        expect.objectContaining({ product_title: 'Cordless drill', sku: 'DRILL-S', available: 2, reorder_point: 5 }),
        expect.objectContaining({ product_title: 'Ladder', sku: 'LADDER', available: 0, reorder_point: 0 }),
      ],
      has_more: false,
    });
    expect(d.order_queue.total).toBe(3);
    expect(d.order_queue.orders.map((o: { id: string; status: string }) => [o.id, o.status])).toEqual([
      [order['3'], 'paid'],
      [order['9'], 'accepted'],
      [order['7'], 'placed'],
    ]);
    const deadline = (key: string) => d.order_queue.orders.find((o: { id: string }) => o.id === order[key]).accept_by;
    expect(deadline('3')).toMatch(/Z$/);
    expect(deadline('7')).toMatch(/Z$/);
    expect(deadline('9')).toBeNull();
  });

  it('a shorter window leaves older orders out', async () => {
    const d = (await call('owen', 'seller/dashboard?days=7').expect(200)).body;
    expect(d.revenue).toMatchObject({ total: 50_000 + 120_000 + 20_000, orders: 3 });
    expect(d.revenue.by_day).toHaveLength(7);
    for (const days of ['0', '91', '2.5', 'month']) await call('owen', `seller/dashboard?days=${days}`).expect(400);
  });

  it('is for every member of the seller organisation, and for sellers only (ADR 0009)', async () => {
    expect((await call('bought', 'seller/dashboard').expect(200)).body.revenue.total).toBe(REVENUE);
    expect((await call('books', 'seller/dashboard').expect(200)).body.revenue.total).toBe(REVENUE);
    await call('cafe', 'seller/dashboard').expect(403);
  });

  it('one seller never sees another seller\'s figures (NFR-SEC-02)', async () => {
    const d = (await call('rival', 'seller/dashboard').expect(200)).body;
    expect(d.revenue.total).toBe(1_000_000);
    expect(d.top_products.map((p: { title: string }) => p.title)).toEqual(['Rival drill']);
    expect(d.order_queue.orders.map((o: { id: string }) => o.id)).toEqual([order.R]);
    expect(d.low_stock.items.map((s: { sku: string }) => s.sku)).toEqual(['R-1']);
    await request(app.getHttpServer()).get('/api/v1/seller/dashboard').set(TEST_USER_HEADER, 'rival').set('X-Organisation-Id', SELLER).expect(403);
  });
});
