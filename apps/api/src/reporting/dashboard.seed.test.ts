import 'reflect-metadata';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../common/session';
import { createTestApp, TEST_USER_HEADER } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';

// TC-SEL-01 on the demo world (ADR 0009): the dashboard of a seeded seller agrees with the seeded orders.
let testDb: TestDb;
let app: INestApplication;
let ikaze = '';
let owner = '';

beforeAll(async () => {
  testDb = await startTestDb();
  const path = pathToFileURL(join(__dirname, '..', '..', '..', '..', 'db', 'seed', 'seed.mjs')).href;
  const { seed } = (await import(path)) as { seed: (db: unknown) => Promise<unknown> };
  await seed(testDb.db);
  const row = (
    await testDb.db.query<{ org: string; owner: string }>(
      `SELECT o.id AS org, m.user_id AS owner FROM identity.organisations o JOIN identity.memberships m ON m.organisation_id = o.id AND m.role = 'owner'
        WHERE o.legal_name = 'Ikaze Hardware Ltd'`,
    )
  ).rows[0];
  ikaze = row?.org ?? '';
  owner = row?.owner ?? '';
  const principals: Record<string, Principal> = { owner: { userId: owner, memberships: [{ orgId: ikaze, role: 'owner', orgVerified: true, orgIsSeller: true }], staffRoles: [] } };
  app = await createTestApp({ pool: testDb.pool(), principals });
});

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

describe('the seeded seller\'s dashboard (TC-SEL-01)', () => {
  it('matches the seeded orders: revenue, channel mix, statuses and the queue', async () => {
    const orders = (
      await testDb.db.query<{ status: string; channel: string; total: string; paid: boolean; terms: string }>(
        `SELECT status, channel, total::text AS total, paid_at IS NOT NULL AS paid, payment_terms AS terms FROM orders.orders WHERE seller_org_id = $1`,
        [ikaze],
      )
    ).rows;
    expect(orders).toHaveLength(12);
    const earning = orders.filter((o) => o.paid && o.status !== 'cancelled' && o.status !== 'refunded');
    const sum = (list: typeof orders) => list.reduce((t, o) => t + Number(o.total), 0);

    const d = (await request(app.getHttpServer()).get('/api/v1/seller/dashboard').set(TEST_USER_HEADER, 'owner').set('X-Organisation-Id', ikaze).expect(200)).body;
    expect(d.revenue).toMatchObject({ total: sum(earning), orders: earning.length });
    expect(earning.length).toBe(9);
    for (const c of ['b2c', 'b2b', 'b2e']) {
      const mine = earning.filter((o) => o.channel === c);
      expect(d.channel_mix.find((x: { channel: string }) => x.channel === c)).toEqual({ channel: c, revenue: sum(mine), orders: mine.length });
    }
    const statuses: Record<string, number> = {};
    for (const o of orders) statuses[o.status] = (statuses[o.status] ?? 0) + 1;
    expect(d.orders_by_status).toEqual(statuses);
    expect(d.order_queue.total).toBe(orders.filter((o) => ['paid', 'accepted', 'packed'].includes(o.status)).length);
    expect(d.top_products.length).toBeGreaterThan(0);
    expect(d.top_products.reduce((t: number, p: { revenue: number }) => t + p.revenue, 0)).toBeLessThanOrEqual(sum(earning));
    // The seed leaves product 8 below its reorder point and product 7 sold out in each category.
    expect(d.low_stock.items.length).toBeGreaterThan(0);
  });
});
