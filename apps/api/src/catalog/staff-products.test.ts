import 'reflect-metadata';
import { createHash } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../common/session';
import { DOCUMENTS_CONFIG, documentsConfigFromEnv } from '../documents/documents.config';
import { OBJECT_STORE } from '../documents/object-store';
import { SCANNER } from '../documents/scanner';
import { FakeScanner, MemoryObjectStore } from '../testing/memory-objects';
import { createTestApp, TEST_USER_HEADER } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';

// Sprint 5 task 1: staff review of a product, so a listing can go live (the R1 gate; FR-PLT-14; DB spec 11:
// GET /staff/products and POST /staff/products/{id}/decision). Admins decide (product owner, 28 December
// 2026), never for an organisation they belong to; a send-back carries a note the seller sees; the decision
// is audited (FR-PLT-45); a seller that is not verified, or is suspended, is never listed (FR-PLT-09).
const SELLER = '71000000-0000-4000-8000-000000000001';
const U = (n: number) => `72000000-0000-4000-8000-00000000000${n}`;
const CAT = '73000000-0000-4000-8000-000000000001';

const principals: Record<string, Principal> = {
  owen: { userId: U(1), memberships: [{ orgId: SELLER, role: 'owner', orgVerified: true, orgIsSeller: true }], staffRoles: [] },
  ada: { userId: U(2), memberships: [], staffRoles: ['admin'], secondFactor: true },
  // An admin who also manages the seller's shop.
  sam: { userId: U(3), memberships: [{ orgId: SELLER, role: 'manager', orgVerified: true, orgIsSeller: true }], staffRoles: ['admin'], secondFactor: true },
  olga: { userId: U(4), memberships: [], staffRoles: ['verification_officer'], secondFactor: true },
};

const config = documentsConfigFromEnv({});
let testDb: TestDb;
let app: INestApplication;
let store: MemoryObjectStore;

const call = (who: string, method: 'get' | 'post' | 'patch', path: string, org = who === 'owen' ? SELLER : '') => {
  const r = request(app.getHttpServer())[method](`/api/v1/${path}`).set(TEST_USER_HEADER, who);
  return org === '' ? r : r.set('X-Organisation-Id', org);
};
const audits = async (action: string) =>
  (await testDb.db.query<{ actor_user_id: string; subject_id: string; details: Record<string, unknown> }>(
    'SELECT actor_user_id, subject_id, details FROM platform.audit_log WHERE action = $1 ORDER BY id', [action])).rows;

// A draft with one priced variant, a unit cost and a photo, sent for review through the seller's routes.
async function submitted(title: string): Promise<string> {
  const id = (await call('owen', 'post', 'seller/products').send({ category_id: CAT, title, channels: ['b2c', 'b2b'] }).expect(201)).body.id as string;
  await call('owen', 'post', `seller/products/${id}/variants`).send({ sku: `SKU-${title.length}${title.charCodeAt(0)}`, unit: 'piece', price: 68000, opening_stock: 12, unit_cost: 52000 }).expect(201);
  const file = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 30, g: 90, b: 160 } } }).jpeg().toBuffer();
  const ticket = await call('owen', 'post', 'uploads').send({ purpose: 'product_image', content_type: 'image/jpeg', size_bytes: file.length }).expect(201);
  await store.put(config.quarantineBucket, ticket.body.storage_key, file, 'image/jpeg');
  await call('owen', 'post', `seller/products/${id}/images`)
    .send({ storage_key: ticket.body.storage_key, sha256: createHash('sha256').update(file).digest('hex'), alt_text: `${title}, front` })
    .expect(201);
  await call('owen', 'post', `seller/products/${id}/submit`).expect(200);
  return id;
}

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.db.exec(`
    INSERT INTO identity.users (id, phone_e164, full_name) VALUES
      ('${U(1)}', '+250780000071', 'Owen'), ('${U(2)}', '+250780000072', 'Ada'), ('${U(3)}', '+250780000073', 'Sam'), ('${U(4)}', '+250780000074', 'Olga');
    INSERT INTO identity.staff_roles (user_id, role) VALUES ('${U(2)}', 'admin'), ('${U(3)}', 'admin'), ('${U(4)}', 'verification_officer');
    INSERT INTO identity.organisations (id, kind, is_seller, seller_tier, legal_name, verification_status, district, sector)
      VALUES ('${SELLER}', 'business', true, 'starter', 'Ikaze Hardware Ltd', 'verified', 'Nyarugenge', 'Nyarugenge');
    INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ('${SELLER}', '${U(1)}', 'owner'), ('${SELLER}', '${U(3)}', 'manager');
    INSERT INTO catalog.categories (id, slug, name) VALUES ('${CAT}', 'power-tools', 'Power tools');`);
  store = new MemoryObjectStore();
  app = await createTestApp({
    pool: testDb.pool(),
    principals,
    overrides: [
      [DOCUMENTS_CONFIG, config],
      [OBJECT_STORE, store],
      [SCANNER, new FakeScanner()],
    ],
  });
});

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

describe('staff review of a product (Sprint 5 task 1; the R1 gate)', () => {
  let drill = '';
  let grinder = '';

  it('lists products waiting for review, the longest-waiting first, without the seller\'s costs', async () => {
    drill = await submitted('Cordless drill 18 V');
    grinder = await submitted('Angle grinder 115 mm');
    const q = await call('ada', 'get', 'staff/products').expect(200);
    expect(q.body.data.map((p: { id: string }) => p.id)).toEqual([drill, grinder]);
    const first = q.body.data[0];
    expect(first).toMatchObject({
      title: 'Cordless drill 18 V',
      status: 'pending_review',
      channels: ['b2c', 'b2b'],
      category: { id: CAT, name: 'Power tools' },
      seller: { id: SELLER, legal_name: 'Ikaze Hardware Ltd', verification_status: 'verified' },
      moderation_note: null,
      reviewed_at: null,
    });
    expect(first.variants).toEqual([expect.objectContaining({ unit: 'piece', price: 68000, on_hand: 12 })]);
    expect(JSON.stringify(q.body)).not.toContain('unit_cost');
    // The cost as a number anywhere in the body (a timestamp such as 10:25:36.952000Z holds the digits too).
    expect(JSON.stringify(q.body)).not.toMatch(/[:,[]52000[,}\]]/);
    expect(first.images).toEqual([expect.objectContaining({ alt_text: 'Cordless drill 18 V, front', url: `/api/v1/staff/products/${drill}/images/${first.images[0].id}` })]);

    const paged = await call('ada', 'get', 'staff/products?limit=1').expect(200);
    expect(paged.body.data.map((p: { id: string }) => p.id)).toEqual([drill]);
    const next = await call('ada', 'get', `staff/products?limit=1&cursor=${encodeURIComponent(paged.body.page.next_cursor)}`).expect(200);
    expect(next.body.data.map((p: { id: string }) => p.id)).toEqual([grinder]);
    await call('ada', 'get', 'staff/products?cursor=nonsense').expect(400);
  });

  it('shows the reviewer a photo that is not public yet', async () => {
    const image = (await call('ada', 'get', 'staff/products').expect(200)).body.data[0].images[0];
    const file = await call('ada', 'get', image.url.replace('/api/v1/', '')).expect(200);
    expect(file.headers['content-type']).toBe('image/jpeg');
    expect(file.headers['cache-control']).toBe('private, no-store');
    expect(file.headers['content-disposition']).toBe('inline; filename="photo.jpg"');
    expect(file.headers['content-security-policy']).toBe("sandbox; default-src 'none'; frame-ancestors 'none'");
    await request(app.getHttpServer()).get(`/api/v1/catalog/images/${image.id}`).expect(404);
    await call('ada', 'get', `staff/products/${grinder}/images/${image.id}`).expect(404);
  });

  it('is for admins only', async () => {
    await call('olga', 'get', 'staff/products').expect(403);
    await call('olga', 'post', `staff/products/${drill}/decision`).send({ decision: 'approved' }).expect(403);
    await call('owen', 'post', `staff/products/${drill}/decision`).send({ decision: 'approved' }).expect(403);
  });

  it('never lets an admin decide for an organisation they belong to, and audits the refusal', async () => {
    const r = await call('sam', 'post', `staff/products/${drill}/decision`).send({ decision: 'approved' }).expect(403);
    expect(r.body.detail).toMatch(/belong to/);
    expect(await audits('product.decision_refused')).toEqual([
      expect.objectContaining({ actor_user_id: U(3), subject_id: drill, details: expect.objectContaining({ organisation_id: SELLER, why: 'admin_is_member' }) }),
    ]);
    expect((await call('owen', 'get', `seller/products/${drill}`).expect(200)).body.status).toBe('pending_review');
  });

  it('sends a product back with a note the seller sees, and takes it again once changed', async () => {
    const noNote = await call('ada', 'post', `staff/products/${grinder}/decision`).send({ decision: 'rejected' }).expect(422);
    expect(noNote.body.errors[0]).toMatchObject({ field: 'note' });
    const back = await call('ada', 'post', `staff/products/${grinder}/decision`).send({ decision: 'rejected', note: 'Name the disc size in the title.' }).expect(200);
    expect(back.body).toMatchObject({ status: 'rejected', moderation_note: 'Name the disc size in the title.' });
    expect(back.body.reviewed_at).not.toBeNull();
    expect((await call('owen', 'get', `seller/products/${grinder}`).expect(200)).body).toMatchObject({ status: 'rejected', moderation_note: 'Name the disc size in the title.' });
    await call('ada', 'post', `staff/products/${grinder}/decision`).send({ decision: 'approved' }).expect(409);

    const seen = await call('owen', 'get', `seller/products/${grinder}`).expect(200);
    await call('owen', 'patch', `seller/products/${grinder}`).set('If-Match', String(seen.headers.etag)).send({ title: 'Angle grinder, 115 mm disc' }).expect(200);
    const again = await call('owen', 'post', `seller/products/${grinder}/submit`).expect(200);
    expect(again.body).toMatchObject({ status: 'pending_review', moderation_note: null });
    expect((await call('ada', 'get', 'staff/products').expect(200)).body.data.map((p: { id: string }) => p.id)).toContain(grinder);
  });

  it('approves a product: it is listed, its photo is public, and the decision is audited', async () => {
    const r = await call('ada', 'post', `staff/products/${drill}/decision`).send({ decision: 'approved', note: 'Looks right.' }).expect(200);
    expect(r.body).toMatchObject({ status: 'active', moderation_note: null });
    expect((await call('owen', 'get', `seller/products/${drill}`).expect(200)).body.status).toBe('active');
    const image = r.body.images[0];
    const listed = await request(app.getHttpServer()).get(`/api/v1/catalog/images/${image.id}`).expect(200);
    expect(listed.headers['cache-control']).toBe('public, max-age=300');
    expect(listed.headers['content-disposition']).toBe('inline; filename="photo.jpg"');
    expect(await audits('product.decided')).toEqual([
      expect.objectContaining({ actor_user_id: U(2), subject_id: grinder, details: expect.objectContaining({ decision: 'rejected', note: 'Name the disc size in the title.' }) }),
      expect.objectContaining({ actor_user_id: U(2), subject_id: drill, details: expect.objectContaining({ organisation_id: SELLER, decision: 'approved', note: null }) }),
    ]);
    // Decided once: a second decision is a conflict, and the listed product has left the queue.
    await call('ada', 'post', `staff/products/${drill}/decision`).send({ decision: 'rejected', note: 'Changed my mind.' }).expect(409);
    expect((await call('ada', 'get', 'staff/products').expect(200)).body.data.map((p: { id: string }) => p.id)).not.toContain(drill);
    await call('ada', 'post', 'staff/products/73000000-0000-4000-8000-0000000000ff/decision').send({ decision: 'approved' }).expect(404);
    await call('ada', 'post', 'staff/products/not-an-id/decision').send({ decision: 'approved' }).expect(404);
  });

  it('never lists a product of a suspended seller (verification lock), but can still send it back', async () => {
    await testDb.db.exec(`UPDATE identity.organisations SET verification_status = 'suspended', suspended_at = now(), suspended_by = '${U(2)}',
                                 suspension_reason = 'Licence expired.', status_before_suspension = 'verified' WHERE id = '${SELLER}'`);
    const r = await call('ada', 'post', `staff/products/${grinder}/decision`).send({ decision: 'approved' }).expect(403);
    expect(r.body).toMatchObject({ code: 'verification_required' });
    expect(r.body.detail).toMatch(/suspended/);
    await call('ada', 'post', `staff/products/${grinder}/decision`).send({ decision: 'rejected', note: 'The shop is suspended.' }).expect(200);
    await testDb.db.exec(`UPDATE identity.organisations SET verification_status = 'verified', suspended_at = NULL, suspended_by = NULL,
                                 suspension_reason = NULL, status_before_suspension = NULL WHERE id = '${SELLER}'`);
  });
});
