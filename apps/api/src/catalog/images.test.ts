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
import { EICAR, FakeScanner, MemoryObjectStore } from '../testing/memory-objects';
import { createTestApp, TEST_USER_HEADER } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';

// Sprint 4 task 3b: product photos (FR-PLT-14, TC-PLT-14; ADR 0009). They take the upload checks of ADR 0008
// (Architecture 5.1, Uploads): type from the bytes, size, malware scan, re-encoding that drops location and
// device metadata. A seller never reaches another seller's photos (NFR-SEC-02); the public sees photos of
// listed products only.
const SELLER = '61000000-0000-4000-8000-000000000001';
const OTHER = '61000000-0000-4000-8000-000000000002';
const U = (n: number) => `62000000-0000-4000-8000-00000000000${n}`;
const CAT = '63000000-0000-4000-8000-000000000001';

const principals: Record<string, Principal> = {
  owen: { userId: U(1), memberships: [{ orgId: SELLER, role: 'owner', orgVerified: true, orgIsSeller: true }], staffRoles: [] },
  clerk: { userId: U(2), memberships: [{ orgId: SELLER, role: 'stock_clerk', orgVerified: true, orgIsSeller: true }], staffRoles: [] },
  rival: { userId: U(3), memberships: [{ orgId: OTHER, role: 'owner', orgVerified: true, orgIsSeller: true }], staffRoles: [] },
};
const ORG_OF: Record<string, string> = { owen: SELLER, clerk: SELLER, rival: OTHER };

const config = documentsConfigFromEnv({});
let testDb: TestDb;
let app: INestApplication;
let store: MemoryObjectStore;
let productId = '';

const call = (who: string, method: 'get' | 'post' | 'patch' | 'delete', path: string) =>
  request(app.getHttpServer())[method](`/api/v1/${path}`).set(TEST_USER_HEADER, who).set('X-Organisation-Id', ORG_OF[who] ?? '');
const anyone = (path: string) => request(app.getHttpServer()).get(`/api/v1/${path}`);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

// A photo with camera and location metadata, as a phone writes it.
const photo = (format: 'jpeg' | 'png' | 'webp' = 'jpeg', width = 40) => {
  const base = sharp({ create: { width, height: 30, channels: 3, background: { r: 200, g: 80, b: 40 } } }).withExif({
    IFD0: { Make: 'PhoneMaker', Model: 'Phone 12' },
    IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '1/1 56/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '30/1 4/1 0/1' },
  });
  return (format === 'jpeg' ? base.jpeg() : format === 'png' ? base.png() : base.webp()).toBuffer();
};

// Asks for an upload URL as the browser would, then puts the file where that URL points.
async function upload(who: string, file: Buffer, contentType = 'image/jpeg'): Promise<string> {
  const ticket = await call(who, 'post', 'uploads').send({ purpose: 'product_image', content_type: contentType, size_bytes: file.length }).expect(201);
  await store.put(config.quarantineBucket, ticket.body.storage_key, file, contentType);
  return ticket.body.storage_key as string;
}

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.db.exec(`
    INSERT INTO identity.users (id, phone_e164, full_name) VALUES ('${U(1)}', '+250780000061', 'Owen'), ('${U(2)}', '+250780000062', 'Clerk'), ('${U(3)}', '+250780000063', 'Rival');
    INSERT INTO identity.organisations (id, kind, is_seller, seller_tier, legal_name, verification_status) VALUES
      ('${SELLER}', 'business', true, 'starter', 'Ikaze Hardware Ltd', 'verified'), ('${OTHER}', 'business', true, 'starter', 'Rival Ltd', 'verified');
    INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ('${SELLER}', '${U(1)}', 'owner'), ('${SELLER}', '${U(2)}', 'stock_clerk'), ('${OTHER}', '${U(3)}', 'owner');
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
  productId = (await call('owen', 'post', 'seller/products').send({ category_id: CAT, title: 'Cordless drill', channels: ['b2c'] }).expect(201)).body.id;
});

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

describe('product photos (FR-PLT-14, TC-PLT-14; ADR 0009)', () => {
  it('issues an upload URL for a JPEG, PNG or WebP photo up to 5 MB', async () => {
    await call('owen', 'post', 'uploads').send({ purpose: 'product_image', content_type: 'image/webp', size_bytes: 5 * 1024 * 1024 }).expect(201);
    const big = await call('owen', 'post', 'uploads').send({ purpose: 'product_image', content_type: 'image/jpeg', size_bytes: 5 * 1024 * 1024 + 1 }).expect(422);
    expect(big.body.errors[0]).toMatchObject({ field: 'size_bytes', code: 'too_big' });
    await call('owen', 'post', 'uploads').send({ purpose: 'product_image', content_type: 'application/pdf', size_bytes: 100 }).expect(422);
    // A verification document still may not be WebP.
    await call('owen', 'post', 'uploads').send({ purpose: 'verification_document', content_type: 'image/webp', size_bytes: 100 }).expect(422);
  });

  it('attaches a checked photo with its location and camera data removed', async () => {
    const file = await photo('jpeg');
    expect((await sharp(file).metadata()).exif).toBeDefined();
    const key = await upload('owen', file);
    const r = await call('owen', 'post', `seller/products/${productId}/images`).send({ storage_key: key, sha256: sha(file), alt_text: 'The drill, side view' }).expect(201);
    expect(r.body.images).toEqual([
      expect.objectContaining({ content_type: 'image/jpeg', width: 40, height: 30, alt_text: 'The drill, side view', sort_order: 0, url: `/api/v1/catalog/images/${r.body.images[0].id}` }),
    ]);
    // The quarantine copy is gone; the stored file is a re-encoded JPEG with no EXIF at all.
    expect(await store.get(config.quarantineBucket, key, 1e7)).toBeNull();
    const row = (await testDb.db.query<{ storage_key: string; sha256: string; size_bytes: number }>('SELECT storage_key, sha256, size_bytes FROM catalog.product_images')).rows[0];
    const stored = await store.get(config.imagesBucket, row?.storage_key ?? '', 1e7);
    expect(stored).not.toBeNull();
    expect((await sharp(stored ?? Buffer.alloc(0)).metadata()).exif).toBeUndefined();
    expect(row).toMatchObject({ sha256: sha(stored ?? Buffer.alloc(0)), size_bytes: stored?.length });
    expect(row?.storage_key).toMatch(/^products\/[0-9a-f-]{36}\.jpg$/);

    const png = await photo('png');
    await call('clerk', 'post', `seller/products/${productId}/images`).send({ storage_key: await upload('clerk', png, 'image/png'), sha256: sha(png) }).expect(201);
    const webp = await photo('webp');
    const three = await call('owen', 'post', `seller/products/${productId}/images`).send({ storage_key: await upload('owen', webp, 'image/webp'), sha256: sha(webp) }).expect(201);
    expect(three.body.images.map((i: { content_type: string; sort_order: number }) => [i.content_type, i.sort_order])).toEqual([
      ['image/jpeg', 0],
      ['image/png', 1],
      ['image/webp', 2],
    ]);
  });

  it('refuses a file that fails a check, and deletes the upload', async () => {
    const refused = async (file: Buffer, sentSha: string, type = 'image/jpeg') => {
      const key = await upload('owen', file, type);
      const r = await call('owen', 'post', `seller/products/${productId}/images`).send({ storage_key: key, sha256: sentSha }).expect(422);
      expect(await store.get(config.quarantineBucket, key, 1e7)).toBeNull();
      return r.body.errors[0] as { field: string; code: string; message: string };
    };
    const good = await photo();
    expect(await refused(good, sha(Buffer.from('other')))).toMatchObject({ field: 'storage_key', code: 'refused', message: expect.stringContaining('checksum') });
    const pdf = Buffer.from('%PDF-1.7 a document, not a photo');
    expect((await refused(pdf, sha(pdf))).message).toBe('The file is not a JPEG, PNG or WebP photo.');
    const infected = Buffer.concat([good, EICAR]);
    expect((await refused(infected, sha(infected))).message).toBe('The file failed the malware check.');
    const broken = Buffer.concat([good.subarray(0, 40)]);
    expect((await refused(broken, sha(broken))).message).toBe('The photo could not be read. Upload another.');
    // A key that was never issued, or was issued to someone else, finds nothing.
    const theirs = await upload('rival', good);
    expect((await call('owen', 'post', `seller/products/${productId}/images`).send({ storage_key: theirs, sha256: sha(good) }).expect(422)).body.errors[0]).toMatchObject({ code: 'not_found' });
    expect((await call('owen', 'get', `seller/products/${productId}`).expect(200)).body.images).toHaveLength(3);
  });

  it('describes and reorders a photo with If-Match', async () => {
    const product = (await call('owen', 'get', `seller/products/${productId}`).expect(200)).body;
    const last = product.images[2];
    await call('owen', 'patch', `seller/products/${productId}/images/${last.id}`).send({ sort_order: 0 }).expect(412);
    const r = await call('owen', 'patch', `seller/products/${productId}/images/${last.id}`).set('If-Match', last.etag).send({ sort_order: 0, alt_text: 'In its case' }).expect(200);
    // Moving a photo to a place renumbers the others, so the order has no ties.
    expect(r.body.images.map((i: { id: string; sort_order: number }) => [i.id, i.sort_order])).toEqual([
      [last.id, 0],
      [product.images[0].id, 1],
      [product.images[1].id, 2],
    ]);
    expect(r.body.images[0].alt_text).toBe('In its case');
    const moved = await call('owen', 'patch', `seller/products/${productId}/images/${last.id}`).set('If-Match', r.body.images[0].etag).send({ sort_order: 99 }).expect(200);
    expect(moved.body.images.map((i: { id: string }) => i.id)).toEqual([product.images[0].id, product.images[1].id, last.id]);
    expect(moved.body.images[2].sort_order).toBe(2);
    await call('owen', 'patch', `seller/products/${productId}/images/${last.id}`).set('If-Match', last.etag).send({ alt_text: 'Stale' }).expect(412);
  });

  it('allows at most the configured number of photos', async () => {
    await testDb.db.exec(`UPDATE platform.settings SET setting_value = '3' WHERE setting_key = 'catalog.max_images_per_product'`);
    const file = await photo('jpeg', 50);
    const key = await upload('owen', file);
    const r = await call('owen', 'post', `seller/products/${productId}/images`).send({ storage_key: key, sha256: sha(file) }).expect(409);
    expect(r.body).toMatchObject({ code: 'product_conflict', detail: 'A product has at most 3 photos. Remove one first.' });
    await testDb.db.exec(`UPDATE platform.settings SET setting_value = '8' WHERE setting_key = 'catalog.max_images_per_product'`);
  });

  it('the seller reads its draft photos; the public cannot until the product is listed', async () => {
    const image = (await call('owen', 'get', `seller/products/${productId}`).expect(200)).body.images[0];
    const own = await call('clerk', 'get', `seller/products/${productId}/images/${image.id}`).buffer(true).expect(200);
    expect(own.headers['content-type']).toBe(image.content_type);
    expect(own.headers['cache-control']).toBe('private, no-store');
    expect(own.headers['x-content-type-options']).toBe('nosniff');
    await anyone(`catalog/images/${image.id}`).expect(404);

    // Listed (Sprint 6 decides how; here directly): the photo is public. A suspended seller's listing is hidden.
    await testDb.db.exec(`UPDATE catalog.products SET status = 'active' WHERE id = '${productId}'`);
    const pub = await anyone(`catalog/images/${image.id}`).buffer(true).expect(200);
    expect(pub.headers['cache-control']).toBe('public, max-age=300');
    expect(sha(pub.body as Buffer)).toBe(sha(own.body as Buffer));
    await testDb.db.exec(`UPDATE identity.organisations SET verification_status = 'suspended', suspended_at = now(), suspended_by = '${U(1)}', suspension_reason = 'test', status_before_suspension = 'verified' WHERE id = '${SELLER}'`);
    await anyone(`catalog/images/${image.id}`).expect(404);
    await testDb.db.exec(`UPDATE identity.organisations SET verification_status = 'verified', suspended_at = NULL, suspended_by = NULL, suspension_reason = NULL, status_before_suspension = NULL WHERE id = '${SELLER}'`);

    // A listed product's photos no longer change, as the product does not (ADR 0009).
    const file = await photo();
    await call('owen', 'post', `seller/products/${productId}/images`).send({ storage_key: await upload('owen', file), sha256: sha(file) }).expect(409);
    await call('owen', 'delete', `seller/products/${productId}/images/${image.id}`).expect(409);
    await testDb.db.exec(`UPDATE catalog.products SET status = 'draft' WHERE id = '${productId}'`);
  });

  it('one seller never reaches another seller\'s photos (NFR-SEC-02)', async () => {
    const image = (await call('owen', 'get', `seller/products/${productId}`).expect(200)).body.images[0];
    await call('rival', 'get', `seller/products/${productId}/images/${image.id}`).expect(404);
    await call('rival', 'patch', `seller/products/${productId}/images/${image.id}`).set('If-Match', image.etag).send({ alt_text: 'Mine' }).expect(404);
    await call('rival', 'delete', `seller/products/${productId}/images/${image.id}`).expect(404);
    const file = await photo();
    await call('rival', 'post', `seller/products/${productId}/images`).send({ storage_key: await upload('rival', file), sha256: sha(file) }).expect(404);
    // Through its own product id, another seller's photo id still finds nothing.
    const theirs = (await call('rival', 'post', 'seller/products').send({ category_id: CAT, title: 'Rival drill', channels: ['b2c'] }).expect(201)).body.id;
    await call('rival', 'get', `seller/products/${theirs}/images/${image.id}`).expect(404);
    await call('rival', 'delete', `seller/products/${theirs}/images/${image.id}`).expect(404);
  });

  it('removes a photo and its file', async () => {
    const image = (await call('owen', 'get', `seller/products/${productId}`).expect(200)).body.images[0];
    const key = (await testDb.db.query<{ storage_key: string }>('SELECT storage_key FROM catalog.product_images WHERE id = $1', [image.id])).rows[0]?.storage_key ?? '';
    await call('owen', 'delete', `seller/products/${productId}/images/${image.id}`).expect(204);
    expect(await store.get(config.imagesBucket, key, 1e7)).toBeNull();
    expect((await call('owen', 'get', `seller/products/${productId}`).expect(200)).body.images).toHaveLength(2);
    await call('owen', 'delete', `seller/products/${productId}/images/${image.id}`).expect(404);
  });
});
