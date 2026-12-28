import 'reflect-metadata';
import { createHash } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../common/session';
import { FakeScanner, MemoryObjectStore } from '../testing/memory-objects';
import { createTestApp, TEST_USER_HEADER } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';
import { DOCUMENTS_CONFIG, documentsConfigFromEnv } from './documents.config';
import { DocumentIntake } from './intake.service';
import { OBJECT_STORE } from './object-store';
import { SCANNER } from './scanner';

// The upload URL (POST /uploads) and an officer's view of a stored document (GET /staff/documents/{id}/file),
// through the API on the real migrations (ADR 0008, NFR-SEC-01, FR-PLT-45).
const ORG = '11111111-1111-4111-8111-111111111111';
const OWEN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OLGA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ADA = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const principals: Record<string, Principal> = {
  owen: { userId: OWEN, memberships: [{ orgId: ORG, role: 'owner', orgVerified: false, orgIsSeller: true }], staffRoles: [] },
  olga: { userId: OLGA, memberships: [], staffRoles: ['verification_officer'] },
  ada: { userId: ADA, memberships: [], staffRoles: ['admin'], secondFactor: true },
};

const config = { ...documentsConfigFromEnv({}), maxBytes: 100_000 };
const PDF = Buffer.from('%PDF-1.7\nregistration certificate of Duka Ltd\n%%EOF\n');
let testDb: TestDb;
let app: INestApplication;
let store: MemoryObjectStore;
let intake: DocumentIntake;
let caseId: string;
const http = () => request(app.getHttpServer());

// A document row as task 4's route will write it: inserted quarantined by the owner, then checked.
async function storedDocument(file: Buffer, docType = 'registration'): Promise<string> {
  const ticket = await intake.issueUpload(OWEN, 'application/pdf', file.length);
  await store.put(config.quarantineBucket, ticket.storage_key, file, 'application/pdf');
  const sha = createHash('sha256').update(file).digest('hex');
  const result = await intake.admit(OWEN, ticket.storage_key, sha);
  if (result.status !== 'clean') throw new Error(JSON.stringify(result));
  const inserted = await testDb.db.query<{ id: string }>(
    `INSERT INTO identity.documents (case_id, doc_type, storage_key, sha256, uploaded_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [caseId, docType, ticket.storage_key, sha, OWEN],
  );
  const id = inserted.rows[0]?.id ?? '';
  await testDb.db.query(
    `UPDATE identity.documents SET scan_status = 'clean', checked_at = now(), storage_key = $2, content_type = $3, size_bytes = $4,
            data_key_enc = $5, key_version = $6 WHERE id = $1`,
    [id, result.storageKey, result.contentType, result.sizeBytes, result.dataKeyEnc, result.keyVersion],
  );
  return id;
}

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.db.exec(`
    INSERT INTO identity.users (id, phone_e164, full_name) VALUES
      ('${OWEN}', '+250780000001', 'Owen Owner'), ('${OLGA}', '+250780000002', 'Olga Officer'), ('${ADA}', '+250780000003', 'Ada Admin');
    INSERT INTO identity.staff_roles (user_id, role) VALUES ('${OLGA}', 'verification_officer'), ('${ADA}', 'admin');
    INSERT INTO identity.organisations (id, kind, is_seller, seller_tier, legal_name) VALUES ('${ORG}', 'business', true, 'starter', 'Duka Ltd');
    INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ('${ORG}', '${OWEN}', 'owner');
    BEGIN;
    SELECT set_config('app.user_id', '${OWEN}', true), set_config('app.org_id', '${ORG}', true);
    INSERT INTO identity.verification_cases (organisation_id, level) VALUES ('${ORG}', 'full');
    COMMIT;`);
  caseId = (await testDb.db.query<{ id: string }>('SELECT id FROM identity.verification_cases')).rows[0]?.id ?? '';
  store = new MemoryObjectStore();
  intake = new DocumentIntake(config, store, new FakeScanner());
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

describe('POST /uploads', () => {
  const body = { purpose: 'verification_document', content_type: 'application/pdf', size_bytes: 2048 };

  it('gives a signed-in person a URL for one file, under their own key', async () => {
    const res = await http().post('/api/v1/uploads').set(TEST_USER_HEADER, 'owen').send(body).expect(201);
    expect(res.body).toMatchObject({ method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, max_bytes: 100_000 });
    expect(res.body.storage_key).toMatch(new RegExp(`^${OWEN}/[0-9a-f-]{36}$`));
    expect(res.body.upload_url).toContain(`${config.quarantineBucket}/${res.body.storage_key}`);
    expect(Date.parse(res.body.expires_at) - Date.now()).toBeGreaterThan(290_000);
  });

  it('refuses the signed out, other file types, sizes over the limit and unknown fields', async () => {
    await http().post('/api/v1/uploads').send(body).expect(401);
    const bad = async (b: Record<string, unknown>, field: string) => {
      const res = await http().post('/api/v1/uploads').set(TEST_USER_HEADER, 'owen').send(b).expect(422);
      expect(res.body.errors.map((e: { field: string }) => e.field)).toContain(field);
    };
    await bad({ ...body, content_type: 'text/html' }, 'content_type');
    await bad({ ...body, content_type: 'image/svg+xml' }, 'content_type');
    await bad({ ...body, size_bytes: 100_001 }, 'size_bytes');
    await bad({ ...body, size_bytes: 0 }, 'size_bytes');
    await bad({ ...body, purpose: 'avatar' }, 'purpose');
    // A product photo has its own types: a PDF is not one (ADR 0009).
    await bad({ ...body, purpose: 'product_image' }, 'content_type');
    await bad({ ...body, storage_key: 'chosen/by/me' }, '(body)');
  });
});

describe('GET /staff/documents/{id}/file', () => {
  it('opens the file for a verification officer, unstored on the way, and audits the view', async () => {
    const id = await storedDocument(PDF);
    const res = await http().get(`/api/v1/staff/documents/${id}/file`).set(TEST_USER_HEADER, 'olga').buffer(true).expect(200);
    expect(Buffer.from(res.body as Buffer)).toEqual(PDF);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe('inline; filename="registration.pdf"');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain('sandbox');
    const audit = await testDb.db.query<{ actor_user_id: string; subject_id: string; details: Record<string, unknown> }>(
      `SELECT actor_user_id, subject_id, details FROM platform.audit_log WHERE action = 'document.viewed'`,
    );
    expect(audit.rows).toEqual([{ actor_user_id: OLGA, subject_id: id, details: expect.objectContaining({ case_id: caseId, doc_type: 'registration' }) }]);
  });

  it('is for verification officers only: not the owner, not an admin, not the signed out', async () => {
    const id = await storedDocument(PDF, 'tin');
    await http().get(`/api/v1/staff/documents/${id}/file`).set(TEST_USER_HEADER, 'owen').expect(403);
    await http().get(`/api/v1/staff/documents/${id}/file`).set(TEST_USER_HEADER, 'ada').expect(403);
    await http().get(`/api/v1/staff/documents/${id}/file`).expect(401);
  });

  it('has nothing to show for a document not yet checked, or one that does not exist', async () => {
    const quarantined = await testDb.db.query<{ id: string }>(
      `INSERT INTO identity.documents (case_id, doc_type, storage_key, sha256, uploaded_by) VALUES ($1, 'owner_id', $2, 'h', $3) RETURNING id`,
      [caseId, `${OWEN}/00000000-0000-4000-8000-000000000000`, OWEN],
    );
    await http().get(`/api/v1/staff/documents/${quarantined.rows[0]?.id ?? ''}/file`).set(TEST_USER_HEADER, 'olga').expect(404);
    await http().get('/api/v1/staff/documents/99999999-9999-4999-8999-999999999999/file').set(TEST_USER_HEADER, 'olga').expect(404);
    await http().get('/api/v1/staff/documents/not-a-uuid/file').set(TEST_USER_HEADER, 'olga').expect(404);
  });
});
