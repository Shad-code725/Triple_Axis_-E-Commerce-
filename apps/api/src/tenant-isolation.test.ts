import 'reflect-metadata';
import { createHash } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from './common/session';
import { DOCUMENTS_CONFIG, documentsConfigFromEnv } from './documents/documents.config';
import { OBJECT_STORE } from './documents/object-store';
import { SCANNER } from './documents/scanner';
import { appRoutes } from './testing/app-routes';
import { FakeScanner, MemoryObjectStore } from './testing/memory-objects';
import { createTestApp, TEST_USER_HEADER } from './testing/test-app';
import { startTestDb, type TestDb } from './testing/test-db';

// The tenant-isolation suite (NFR-SEC-02, TC-NFR-SEC-02; Sprint 4 task 7). Signed in as seller A, it calls
// every route that reaches an organisation's data with seller B's identifiers, and again with
// X-Organisation-Id changed to B. Every answer is 403 or 404, no body carries B's data, and B's rows are
// unchanged afterwards. A route added later fails the coverage test until it has a case here or a stated
// reason why it reaches no other tenant's data. Enterprise and bidder routes join when they are built (RFQ).
// Row-level security, the second line, is checked table by table in db/tests/test_rls.cjs.

const A = '81000000-0000-4000-8000-00000000000a';
const B = '81000000-0000-4000-8000-00000000000b';
const U = (n: number) => `82000000-0000-4000-8000-00000000000${n}`;
const CAT = '83000000-0000-4000-8000-000000000001';
// uA owns seller A; uB owns seller B; uK is B's stock clerk; uX is invited to B and has not answered.
const uA = U(1);
const uB = U(2);
const uK = U(3);
const uX = U(4);

const seller = (userId: string, orgId: string, role: Principal['memberships'][number]['role'] = 'owner'): Principal => ({
  userId,
  memberships: [{ orgId, role, orgVerified: true, orgIsSeller: true }],
  staffRoles: [],
});
const principals: Record<string, Principal> = { a: seller(uA, A), b: seller(uB, B), x: { userId: uX, memberships: [], staffRoles: [] } };

// What only seller B has: any of these in a response to A is a leak.
const SECRETS = [/b secret/i, /b-secret/i, /987654/];

type Method = 'get' | 'post' | 'patch' | 'delete';
interface Call {
  method: Method;
  path: string;
  body?: Record<string, unknown>;
  ifMatch?: string;
}
interface Case {
  // The route as the app declares it, such as 'PATCH /seller/variants/:id'.
  route: string;
  // Seller A's attempt with B's identifiers, sent with A's organisation in X-Organisation-Id.
  attack: () => Promise<Call> | Call;
}

const config = documentsConfigFromEnv({});
let testDb: TestDb;
let app: INestApplication;
let store: MemoryObjectStore;
const ids = { pA: '', pB: '', vB: '', iB: '', caseA: '', caseB: '', memberK: '', inviteX: '', keyB: '', keyBdoc: '', shaB: '', keyA: '', shaA: '' };

const send = (who: string | null, org: string | null, c: Call) => {
  let r = request(app.getHttpServer())[c.method](`/api/v1${c.path}`);
  if (who !== null) r = r.set(TEST_USER_HEADER, who);
  if (org !== null) r = r.set('X-Organisation-Id', org);
  if (c.ifMatch !== undefined) r = r.set('If-Match', c.ifMatch);
  return c.body === undefined ? r : r.send(c.body);
};
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const jpeg = () => sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 10, g: 120, b: 60 } } }).jpeg().toBuffer();
const stored = (bucket: string, key: string) => store.objects.has(`${bucket}/${key}`);
const withoutRequestId = ({ request_id: _, ...rest }: Record<string, unknown>) => rest;
const leaks = (body: unknown) => SECRETS.filter((s) => s.test(JSON.stringify(body ?? null))).map(String);

// Upload ticket plus the file in quarantine, as the browser does it.
async function upload(who: string, purpose: 'product_image' | 'verification_document', file: Buffer, type: string): Promise<string> {
  const t = await send(who, null, { method: 'post', path: '/uploads', body: { purpose, content_type: type, size_bytes: file.length } }).expect(201);
  await store.put(config.quarantineBucket, t.body.storage_key, file, type);
  return t.body.storage_key as string;
}
// The ETag B itself would send: A is refused for the tenant, never for a stale or missing If-Match.
const productEtag = async () => (await send('b', B, { method: 'get', path: `/seller/products/${ids.pB}` }).expect(200)).headers.etag as string;
const productOfB = async () => (await send('b', B, { method: 'get', path: `/seller/products/${ids.pB}` }).expect(200)).body;
const orgEtag = async () => (await send('b', B, { method: 'get', path: `/organisations/${B}` }).expect(200)).headers.etag as string;
const memberEtag = async () =>
  ((await send('b', B, { method: 'get', path: `/organisations/${B}/members` }).expect(200)).body.data as Array<{ membership_id: string; etag: string }>).find((m) => m.membership_id === ids.memberK)?.etag ?? '';

const CASES: Case[] = [
  // Seller routes (DB spec 11.2; ADR 0009).
  { route: 'GET /seller/products/:id', attack: () => ({ method: 'get', path: `/seller/products/${ids.pB}` }) },
  { route: 'PATCH /seller/products/:id', attack: async () => ({ method: 'patch', path: `/seller/products/${ids.pB}`, body: { title: 'Taken over' }, ifMatch: await productEtag() }) },
  { route: 'POST /seller/products/:id/submit', attack: () => ({ method: 'post', path: `/seller/products/${ids.pB}/submit`, body: {} }) },
  { route: 'POST /seller/products/:id/variants', attack: () => ({ method: 'post', path: `/seller/products/${ids.pB}/variants`, body: { sku: 'A-ON-B', unit: 'piece', price: 1 } }) },
  {
    route: 'PATCH /seller/variants/:id',
    attack: async () => ({ method: 'patch', path: `/seller/variants/${ids.vB}`, body: { price: 1, unit_cost: 1 }, ifMatch: (await productOfB()).variants[0].etag }),
  },
  { route: 'POST /seller/products/:id/images', attack: () => ({ method: 'post', path: `/seller/products/${ids.pB}/images`, body: { storage_key: ids.keyA, sha256: ids.shaA } }) },
  { route: 'GET /seller/products/:id/images/:imageId', attack: () => ({ method: 'get', path: `/seller/products/${ids.pB}/images/${ids.iB}` }) },
  {
    route: 'PATCH /seller/products/:id/images/:imageId',
    attack: async () => ({ method: 'patch', path: `/seller/products/${ids.pB}/images/${ids.iB}`, body: { alt_text: 'Taken over' }, ifMatch: (await productOfB()).images[0].etag }),
  },
  { route: 'DELETE /seller/products/:id/images/:imageId', attack: () => ({ method: 'delete', path: `/seller/products/${ids.pB}/images/${ids.iB}` }) },
  // B's photo reached through A's own product.
  { route: 'GET /seller/products/:id/images/:imageId', attack: () => ({ method: 'get', path: `/seller/products/${ids.pA}/images/${ids.iB}` }) },
  {
    route: 'PATCH /seller/products/:id/images/:imageId',
    attack: async () => ({ method: 'patch', path: `/seller/products/${ids.pA}/images/${ids.iB}`, body: { alt_text: 'Taken over' }, ifMatch: (await productOfB()).images[0].etag }),
  },
  { route: 'DELETE /seller/products/:id/images/:imageId', attack: () => ({ method: 'delete', path: `/seller/products/${ids.pA}/images/${ids.iB}` }) },
  // Organisations and members (DB spec 11.1): B in the path, or B's membership under A.
  { route: 'GET /organisations/:id', attack: () => ({ method: 'get', path: `/organisations/${B}` }) },
  { route: 'PATCH /organisations/:id', attack: async () => ({ method: 'patch', path: `/organisations/${B}`, body: { trade_name: 'Taken over' }, ifMatch: await orgEtag() }) },
  { route: 'GET /organisations/:id/members', attack: () => ({ method: 'get', path: `/organisations/${B}/members` }) },
  { route: 'POST /organisations/:id/members', attack: () => ({ method: 'post', path: `/organisations/${B}/members`, body: { phone: '+250780000099', role: 'manager' } }) },
  { route: 'PATCH /organisations/:id/members/:membershipId', attack: async () => ({ method: 'patch', path: `/organisations/${B}/members/${ids.memberK}`, body: { role: 'manager' }, ifMatch: await memberEtag() }) },
  { route: 'PATCH /organisations/:id/members/:membershipId', attack: async () => ({ method: 'patch', path: `/organisations/${A}/members/${ids.memberK}`, body: { role: 'manager' }, ifMatch: await memberEtag() }) },
  { route: 'DELETE /organisations/:id/members/:membershipId', attack: () => ({ method: 'delete', path: `/organisations/${B}/members/${ids.memberK}` }) },
  { route: 'DELETE /organisations/:id/members/:membershipId', attack: () => ({ method: 'delete', path: `/organisations/${A}/members/${ids.memberK}` }) },
  // Verification (ADR 0008).
  { route: 'POST /organisations/:id/verification-cases', attack: () => ({ method: 'post', path: `/organisations/${B}/verification-cases`, body: {} }) },
  { route: 'GET /verification-cases/:id', attack: () => ({ method: 'get', path: `/verification-cases/${ids.caseB}` }) },
  {
    route: 'POST /verification-cases/:id/documents',
    attack: () => ({ method: 'post', path: `/verification-cases/${ids.caseB}/documents`, body: { doc_type: 'registration', storage_key: ids.keyA, sha256: ids.shaA } }),
  },
  { route: 'POST /verification-cases/:id/resubmit', attack: () => ({ method: 'post', path: `/verification-cases/${ids.caseB}/resubmit`, body: {} }) },
  // Someone else's invitation, answered by A.
  { route: 'POST /me/invitations/:membershipId/accept', attack: () => ({ method: 'post', path: `/me/invitations/${ids.inviteX}/accept`, body: {} }) },
  { route: 'POST /me/invitations/:membershipId/decline', attack: () => ({ method: 'post', path: `/me/invitations/${ids.inviteX}/decline`, body: {} }) },
  // B's draft photo through the public route, signed in as A.
  { route: 'GET /catalog/images/:id', attack: () => ({ method: 'get', path: `/catalog/images/${ids.iB}` }) },
];

// Routes that answer A with A's own data: the list must hold nothing of B's (and B's own does).
const LISTS = ['/seller/products', '/seller/stock', '/seller/dashboard', '/me', '/me/invitations', '/me/consents', '/me/mfa'];

// Routes with no other tenant to reach, and why. Anything else must be in CASES or LISTS.
const NO_TENANT: Record<string, string> = {
  'GET /healthz': 'no data',
  'GET /openapi.json': 'the API description, the same for every caller (TC-INT-13)',
  'GET /readyz': 'no data',
  'GET /catalog/categories': 'the category tree is public and belongs to no tenant',
  'PATCH /me': "changes the caller's own profile; takes no identifier",
  'POST /me/consents': "records the caller's own consent; takes no identifier",
  'POST /me/mfa/setup': "the caller's own authenticator; takes no identifier",
  'POST /me/mfa/confirm': "the caller's own authenticator; takes no identifier",
  'POST /me/mfa/disable': "the caller's own authenticator; takes no identifier",
  'POST /me/mfa/recovery-codes': "the caller's own recovery codes; takes no identifier",
  'POST /auth/logout': "ends the caller's own session",
  'POST /organisations': 'creates a new organisation owned by the caller',
  'POST /seller/products': "creates a product for the caller's organisation; the category is public",
  'POST /uploads': 'issues an upload key under the caller\'s own user id; using another\'s key is a case below',
};

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.db.exec(`
    INSERT INTO identity.users (id, phone_e164, full_name) VALUES
      ('${uA}', '+250780000081', 'Ama'), ('${uB}', '+250780000082', 'B secret owner'), ('${uK}', '+250780000083', 'B secret clerk'), ('${uX}', '+250780000084', 'Xavi');
    INSERT INTO identity.organisations (id, kind, is_seller, seller_tier, legal_name, verification_status) VALUES
      ('${A}', 'business', true, 'starter', 'Amahoro Goods Ltd', 'unverified'), ('${B}', 'business', true, 'starter', 'B Secret Traders Ltd', 'unverified');
    INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ('${A}', '${uA}', 'owner'), ('${B}', '${uB}', 'owner');
    INSERT INTO catalog.categories (id, slug, name) VALUES ('${CAT}', 'power-tools', 'Power tools');`);
  ids.memberK = (await testDb.db.query<{ id: string }>(`INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ('${B}', '${uK}', 'stock_clerk') RETURNING id`)).rows[0]?.id ?? '';
  store = new MemoryObjectStore();
  app = await createTestApp({ pool: testDb.pool(), principals, overrides: [[DOCUMENTS_CONFIG, config], [OBJECT_STORE, store], [SCANNER, new FakeScanner()]] });

  ids.caseB = (await testDb.db.query<{ id: string }>(`INSERT INTO identity.verification_cases (organisation_id, level) VALUES ('${B}', 'full') RETURNING id`)).rows[0]?.id ?? '';
  ids.caseA = (await testDb.db.query<{ id: string }>(`INSERT INTO identity.verification_cases (organisation_id, level) VALUES ('${A}', 'full') RETURNING id`)).rows[0]?.id ?? '';
  // A case is opened only while unverified (ADR 0008); both sellers are verified from here on.
  await testDb.db.exec(`UPDATE identity.organisations SET verification_status = 'verified' WHERE id IN ('${A}', '${B}')`);
  // Seller B: a draft with a costed, stocked variant and a photo; an invitation; a verification case; a paid order.
  ids.pB = (await send('b', B, { method: 'post', path: '/seller/products', body: { category_id: CAT, title: 'B secret drill', description: 'B-SECRET description', channels: ['b2c'] } }).expect(201)).body.id;
  ids.vB = (await send('b', B, { method: 'post', path: `/seller/products/${ids.pB}/variants`, body: { sku: 'B-SECRET-1', unit: 'piece', price: 55_000, opening_stock: 7, reorder_point: 9, unit_cost: 987_654 } }).expect(201)).body.variants[0].id;
  const photoB = await jpeg();
  const keyPhotoB = await upload('b', 'product_image', photoB, 'image/jpeg');
  ids.iB = (await send('b', B, { method: 'post', path: `/seller/products/${ids.pB}/images`, body: { storage_key: keyPhotoB, sha256: sha(photoB), alt_text: 'B secret photo' } }).expect(201)).body.images[0].id;
  ids.inviteX = (await send('b', B, { method: 'post', path: `/organisations/${B}/members`, body: { phone: '+250780000084', role: 'manager' } }).expect(201)).body.membership_id;
  const order = (
    await testDb.db.query<{ id: string }>(
      `INSERT INTO orders.orders (reference, channel, buyer_user_id, seller_org_id, status, payment_terms, subtotal, total, placed_at, paid_at, accept_by)
       VALUES ('B-SECRET-ORDER', 'b2c', '${uX}', '${B}', 'paid', 'prepaid', 110000, 110000, now() - interval '2 hours', now() - interval '1 hour', now() + interval '22 hours') RETURNING id`,
    )
  ).rows[0]?.id;
  await testDb.db.query(`INSERT INTO orders.order_lines (order_id, variant_id, title, sku, qty, unit_price, line_total) VALUES ($1, $2, 'B secret drill', 'B-SECRET-1', 2, 55000, 110000)`, [order, ids.vB]);
  // Uploads still in quarantine: B's (which A must not use) and A's own.
  const fileB = await jpeg();
  ids.keyB = await upload('b', 'product_image', fileB, 'image/jpeg');
  ids.keyBdoc = await upload('b', 'verification_document', Buffer.from('%PDF-1.4\n%%EOF\n'), 'application/pdf');
  ids.shaB = sha(fileB);
  const fileA = await jpeg();
  ids.keyA = await upload('a', 'product_image', fileA, 'image/jpeg');
  ids.shaA = sha(fileA);

  // Seller A: one draft of its own.
  ids.pA = (await send('a', A, { method: 'post', path: '/seller/products', body: { category_id: CAT, title: 'Amahoro hammer', channels: ['b2c'] } }).expect(201)).body.id;
  // Every identifier is set: a case never passes on an id that was never made.
  for (const [k, v] of Object.entries(ids)) expect(v, k).toMatch(/[0-9a-f-]{36}/);
  expect(await memberEtag(), 'etag of B\'s member').not.toBe('');
}, 60_000);

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

// Everything of B's that a request could change, read as the database owner.
const snapshotOfB = async () => {
  const q = async (sql: string) => (await testDb.db.query(sql)).rows;
  return {
    products: await q(`SELECT id, title, description, status, channels, attributes, updated_at FROM catalog.products WHERE seller_org_id = '${B}' ORDER BY id`),
    variants: await q(`SELECT v.* FROM catalog.variants v JOIN catalog.products p ON p.id = v.product_id WHERE p.seller_org_id = '${B}' ORDER BY v.id`),
    costs: await q(`SELECT c.* FROM catalog.variant_costs c JOIN catalog.variants v ON v.id = c.variant_id JOIN catalog.products p ON p.id = v.product_id WHERE p.seller_org_id = '${B}' ORDER BY c.variant_id`),
    prices: await q(`SELECT r.* FROM catalog.price_rules r JOIN catalog.variants v ON v.id = r.variant_id JOIN catalog.products p ON p.id = v.product_id WHERE p.seller_org_id = '${B}' ORDER BY r.id`),
    stock: await q(`SELECT s.* FROM catalog.stock_items s JOIN catalog.variants v ON v.id = s.variant_id JOIN catalog.products p ON p.id = v.product_id WHERE p.seller_org_id = '${B}' ORDER BY s.variant_id`),
    movements: await q(`SELECT m.id FROM catalog.stock_movements m JOIN catalog.variants v ON v.id = m.variant_id JOIN catalog.products p ON p.id = v.product_id WHERE p.seller_org_id = '${B}' ORDER BY m.id`),
    images: await q(`SELECT i.* FROM catalog.product_images i JOIN catalog.products p ON p.id = i.product_id WHERE p.seller_org_id = '${B}' ORDER BY i.id`),
    organisation: await q(`SELECT * FROM identity.organisations WHERE id = '${B}'`),
    memberships: await q(`SELECT id, user_id, role, status, spend_limit FROM identity.memberships WHERE organisation_id = '${B}' ORDER BY id`),
    cases: await q(`SELECT id, status FROM identity.verification_cases WHERE organisation_id = '${B}' ORDER BY id`),
    documents: await q(`SELECT d.id FROM identity.documents d JOIN identity.verification_cases c ON c.id = d.case_id WHERE c.organisation_id = '${B}' ORDER BY d.id`),
  };
};

describe('tenant isolation (NFR-SEC-02, TC-NFR-SEC-02)', () => {
  it('has a case for every route that reaches an organisation or another person, or a reason it reaches none', () => {
    const covered = new Set([...CASES.map((c) => c.route), ...LISTS.map((p) => `GET ${p}`), ...Object.keys(NO_TENANT)]);
    const missing = appRoutes(app)
      .filter((r) => r.rule?.kind !== 'staff' && r.rule?.kind !== 'public_auth')
      .map((r) => `${r.method} ${r.path}`)
      .filter((r) => !covered.has(r));
    expect(missing).toEqual([]);
    // And every case names a route the app really serves.
    const served = new Set(appRoutes(app).map((r) => `${r.method} ${r.path}`));
    expect([...covered].filter((r) => !served.has(r))).toEqual([]);
  });

  it("refuses seller A every call made with seller B's identifiers, with 403 or 404 and nothing of B's in the body", async () => {
    const before = await snapshotOfB();
    const wrong: string[] = [];
    for (const c of CASES) {
      const call = await c.attack();
      const r = await send('a', A, call);
      if (![403, 404].includes(r.status)) wrong.push(`${c.route} ${call.path}: ${r.status} ${JSON.stringify(r.body)}`);
      const leaked = leaks(r.body);
      if (leaked.length > 0) wrong.push(`${c.route} ${call.path} leaked ${leaked.join(', ')}`);
    }
    expect(wrong).toEqual([]);
    expect(await snapshotOfB()).toEqual(before);
    // B's photo file is still stored.
    const key = (await testDb.db.query<{ k: string }>(`SELECT storage_key AS k FROM catalog.product_images WHERE id = '${ids.iB}'`)).rows[0]?.k ?? '';
    expect(stored(config.imagesBucket, key)).toBe(true);
  });

  it('refuses every call with 403 when X-Organisation-Id is changed to an organisation the caller does not belong to', async () => {
    const before = await snapshotOfB();
    const wrong: string[] = [];
    const memberRoutes = new Set(appRoutes(app).filter((r) => r.rule?.kind === 'member').map((r) => `${r.method} ${r.path}`));
    const calls: Array<[string, Call]> = [];
    for (const c of CASES) if (memberRoutes.has(c.route)) calls.push([c.route, await c.attack()]);
    for (const p of LISTS.filter((p) => p.startsWith('/seller/'))) calls.push([`GET ${p}`, { method: 'get', path: p }]);
    for (const [route, call] of calls) {
      const r = await send('a', B, call);
      if (r.status !== 403 || r.body.code !== 'forbidden') wrong.push(`${route} ${call.path}: ${r.status} ${r.body.code}`);
      if (leaks(r.body).length > 0) wrong.push(`${route} ${call.path} leaked`);
    }
    // Every member route is in that list.
    expect([...memberRoutes].filter((r) => !calls.some(([route]) => route === r) && r !== 'POST /seller/products')).toEqual([]);
    const create = await send('a', B, { method: 'post', path: '/seller/products', body: { category_id: CAT, title: 'A product in B', channels: ['b2c'] } });
    if (create.status !== 403) wrong.push(`POST /seller/products: ${create.status}`);
    expect(wrong).toEqual([]);
    expect(await snapshotOfB()).toEqual(before);
  });

  it("shows seller A its own lists and dashboard with nothing of seller B's, while B's own show B's", async () => {
    for (const p of LISTS) {
      const mine = await send('a', p.startsWith('/seller/') ? A : null, { method: 'get', path: p }).expect(200);
      expect(leaks(mine.body), `${p} for A`).toEqual([]);
    }
    for (const p of ['/seller/products', '/seller/stock', '/seller/dashboard']) {
      const theirs = await send('b', B, { method: 'get', path: p }).expect(200);
      expect(leaks(theirs.body).length, `${p} for B carries B's data`).toBeGreaterThan(0);
    }
    // B's invitation is shown to the person invited, not to A.
    const invited = await send('x', null, { method: 'get', path: '/me/invitations' }).expect(200);
    expect(JSON.stringify(invited.body)).toContain('B Secret Traders Ltd');
  });

  it("refuses another person's upload key exactly as a made-up key under someone else's id", async () => {
    // A key in the same form under someone who never uploaded anything: A learns nothing about whether
    // B's upload exists, only that the key is not one issued to A.
    const never = `89000000-0000-4000-8000-000000000009/00000000-0000-4000-8000-000000000000`;
    const theirs = await send('a', A, { method: 'post', path: `/seller/products/${ids.pA}/images`, body: { storage_key: ids.keyB, sha256: ids.shaB } });
    const absent = await send('a', A, { method: 'post', path: `/seller/products/${ids.pA}/images`, body: { storage_key: never, sha256: ids.shaB } });
    expect(theirs.status).toBe(absent.status);
    expect(withoutRequestId(theirs.body)).toEqual(withoutRequestId(absent.body));
    expect(theirs.body.errors).toEqual([expect.objectContaining({ field: 'storage_key', code: 'not_found' })]);
    const doc = await send('a', A, { method: 'post', path: `/verification-cases/${ids.caseA}/documents`, body: { doc_type: 'registration', storage_key: ids.keyBdoc, sha256: sha(Buffer.from('%PDF-1.4\n%%EOF\n')) } });
    const docAbsent = await send('a', A, { method: 'post', path: `/verification-cases/${ids.caseA}/documents`, body: { doc_type: 'registration', storage_key: never, sha256: sha(Buffer.from('%PDF-1.4\n%%EOF\n')) } });
    expect(doc.status).toBe(docAbsent.status);
    expect(withoutRequestId(doc.body)).toEqual(withoutRequestId(docAbsent.body));
    expect([403, 404, 422]).toContain(doc.status);
    // B's uploads are still waiting in quarantine for B.
    expect(stored(config.quarantineBucket, ids.keyB)).toBe(true);
    expect(stored(config.quarantineBucket, ids.keyBdoc)).toBe(true);
  });

  it("hides B's draft photo from the public route for everyone but B", async () => {
    await send(null, null, { method: 'get', path: `/catalog/images/${ids.iB}` }).expect(404);
    await send('a', null, { method: 'get', path: `/catalog/images/${ids.iB}` }).expect(404);
    await send('b', B, { method: 'get', path: `/seller/products/${ids.pB}/images/${ids.iB}` }).expect(200);
  });

  // The same requests are well formed: sent by B for B, the reads succeed (so A's refusals are for the
  // tenant, not for a malformed call).
  it("answers B's owner on the routes A was refused", async () => {
    await send('b', B, { method: 'get', path: `/seller/products/${ids.pB}` }).expect(200);
    await send('b', B, { method: 'get', path: `/organisations/${B}` }).expect(200);
    await send('b', B, { method: 'get', path: `/organisations/${B}/members` }).expect(200);
    await send('b', B, { method: 'get', path: `/verification-cases/${ids.caseB}` }).expect(200);
    await send('b', B, { method: 'patch', path: `/seller/products/${ids.pB}`, body: { title: 'B secret drill, 18 V' }, ifMatch: await productEtag() }).expect(200);
    await send('b', B, { method: 'patch', path: `/seller/variants/${ids.vB}`, body: { price: 56_000 }, ifMatch: (await productOfB()).variants[0].etag }).expect(200);
    await send('b', B, { method: 'patch', path: `/seller/products/${ids.pB}/images/${ids.iB}`, body: { alt_text: 'B secret photo, front' }, ifMatch: (await productOfB()).images[0].etag }).expect(200);
    await send('b', B, { method: 'patch', path: `/organisations/${B}`, body: { trade_name: 'B Secret' }, ifMatch: await orgEtag() }).expect(200);
    await send('b', B, { method: 'patch', path: `/organisations/${B}/members/${ids.memberK}`, body: { role: 'manager' }, ifMatch: await memberEtag() }).expect(200);
  });
});
