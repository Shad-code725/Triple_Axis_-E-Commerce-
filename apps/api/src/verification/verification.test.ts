import 'reflect-metadata';
import { createHash } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../common/session';
import { DocumentChecker } from '../documents/checker';
import { DOCUMENTS_CONFIG, documentsConfigFromEnv } from '../documents/documents.config';
import { OBJECT_STORE } from '../documents/object-store';
import { SCANNER, type ScanResult, ScannerUnavailable } from '../documents/scanner';
import { EICAR, MemoryObjectStore } from '../testing/memory-objects';
import { createTestApp, TEST_USER_HEADER } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';

// Sprint 3 task 4: the owner's verification routes on the real migrations (FR-PLT-07, FR-PLT-08; ADR 0008).
// TC-PLT-07 (the owner's part: documents collected, checked, and counted only once clean) and TC-PLT-08 (one
// status, which the owner sees). Decisions are the officer's routes (task 5); here the officer's step is
// written straight to the database as that task's route will.
const SELLER = '11111111-1111-4111-8111-111111111111';
const BUYER = '22222222-2222-4222-8222-222222222222';
const OWEN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MIA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const BEA = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OLGA = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const principals: Record<string, Principal> = {
  owen: { userId: OWEN, memberships: [{ orgId: SELLER, role: 'owner', orgVerified: false, orgIsSeller: true }], staffRoles: [] },
  mia: { userId: MIA, memberships: [{ orgId: SELLER, role: 'manager', orgVerified: false, orgIsSeller: true }], staffRoles: [] },
  bea: { userId: BEA, memberships: [{ orgId: BUYER, role: 'owner', orgVerified: false, orgIsSeller: false }], staffRoles: [] },
};

// A scanner the test can take down.
class SwitchScanner {
  down = false;
  scan(file: Buffer): Promise<ScanResult> {
    if (this.down) return Promise.reject(new ScannerUnavailable('scanner down'));
    return Promise.resolve(file.includes(EICAR) ? { clean: false, signature: 'Eicar-Test-Signature' } : { clean: true });
  }
}

const config = documentsConfigFromEnv({});
const store = new MemoryObjectStore();
const scanner = new SwitchScanner();
let testDb: TestDb;
let app: INestApplication;
let checker: DocumentChecker;
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const pdf = (text: string) => Buffer.from(`%PDF-1.7\n${text}\n%%EOF\n`);

const as = (who: string, org: string | null, method: 'get' | 'post', path: string) => {
  const r = request(app.getHttpServer())[method](`/api/v1/${path}`).set(TEST_USER_HEADER, who);
  return org === null ? r : r.set('X-Organisation-Id', org);
};

// The browser's part: ask for an upload URL, then PUT the file (here straight into the stand-in store).
async function upload(who: string, file: Buffer): Promise<string> {
  const res = await as(who, null, 'post', 'uploads').send({ purpose: 'verification_document', content_type: 'application/pdf', size_bytes: file.length }).expect(201);
  await store.put(config.quarantineBucket, res.body.storage_key, file, 'application/pdf');
  return res.body.storage_key as string;
}

function attach(who: string, org: string, caseId: string, docType: string, file: Buffer, hash = sha(file)) {
  return {
    expect: async (status: number) => {
      const key = await upload(who, file);
      return as(who, org, 'post', `verification-cases/${caseId}/documents`).send({ doc_type: docType, storage_key: key, sha256: hash }).expect(status);
    },
  };
}

// The officer's step until task 5 brings its route: as the owner role, which bypasses RLS but not triggers.
async function decide(caseId: string, status: string, reason: string | null) {
  await testDb.db.query(`UPDATE identity.verification_cases SET status = $2, decided_by = $3, decision_reason = $4 WHERE id = $1`, [caseId, status, OLGA, reason]);
}

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.db.exec(`
    INSERT INTO identity.users (id, phone_e164, full_name) VALUES
      ('${OWEN}', '+250780000011', 'Owen Owner'), ('${MIA}', '+250780000012', 'Mia Manager'),
      ('${BEA}', '+250780000013', 'Bea Buyer'), ('${OLGA}', '+250780000014', 'Olga Officer');
    INSERT INTO identity.staff_roles (user_id, role) VALUES ('${OLGA}', 'verification_officer');
    INSERT INTO identity.organisations (id, kind, is_seller, seller_tier, legal_name) VALUES ('${SELLER}', 'business', true, 'starter', 'Duka Ltd');
    INSERT INTO identity.organisations (id, kind, legal_name) VALUES ('${BUYER}', 'business', 'Hoteli Ltd');
    INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES
      ('${SELLER}', '${OWEN}', 'owner'), ('${SELLER}', '${MIA}', 'manager'), ('${BUYER}', '${BEA}', 'owner');`);
  app = await createTestApp({
    pool: testDb.pool(),
    principals,
    overrides: [
      [DOCUMENTS_CONFIG, config],
      [OBJECT_STORE, store],
      [SCANNER, scanner],
    ],
  });
  checker = app.get(DocumentChecker);
});

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

describe('verification, the owner side', () => {
  let caseId = '';

  it('an unverified seller shows that one status to its owner (TC-PLT-08)', async () => {
    const org = await as('owen', SELLER, 'get', `organisations/${SELLER}`).expect(200);
    expect(org.body).toMatchObject({ verification_status: 'unverified', verification_case: null });
    const me = await as('owen', null, 'get', 'me').expect(200);
    expect(me.body.memberships).toEqual([expect.objectContaining({ organisation_id: SELLER, verification_status: 'unverified' })]);
  });

  it('only the owner submits, at the level that fits, once', async () => {
    await as('mia', SELLER, 'post', `organisations/${SELLER}/verification-cases`).send({}).expect(403);
    await as('owen', BUYER, 'post', `organisations/${SELLER}/verification-cases`).send({}).expect(403);
    const wrong = await as('owen', SELLER, 'post', `organisations/${SELLER}/verification-cases`).send({ level: 'basic' }).expect(422);
    expect(wrong.body.errors[0]).toMatchObject({ field: 'level', message: 'This organisation is verified at the full level.' });

    const res = await as('owen', SELLER, 'post', `organisations/${SELLER}/verification-cases`).send({}).expect(201);
    caseId = res.body.id;
    expect(res.body).toMatchObject({
      organisation_id: SELLER,
      level: 'full',
      status: 'pending',
      decided_at: null,
      missing: ['registration', 'tin', 'owner_id', 'premises_photo', 'shop_location'],
      documents: [],
      events: [{ action: 'submitted', reason: null }],
    });
    expect(Date.parse(res.body.due_at) - Date.parse(res.body.submitted_at)).toBe(24 * 3600_000);

    const again = await as('owen', SELLER, 'post', `organisations/${SELLER}/verification-cases`).send({}).expect(409);
    expect(again.body).toMatchObject({ code: 'verification_conflict', detail: 'A verification case is already open for this organisation.' });

    const org = await as('owen', SELLER, 'get', `organisations/${SELLER}`).expect(200);
    expect(org.body).toMatchObject({ verification_status: 'pending', verification_case: { id: caseId, status: 'pending' } });
    // A manager sees the status but not the case (DB spec 11.1: cases are the owner's).
    const seen = await as('mia', SELLER, 'get', `organisations/${SELLER}`).expect(200);
    expect(seen.body).toMatchObject({ verification_status: 'pending', verification_case: null });
  });

  it('the case is the owner\'s alone', async () => {
    await as('owen', SELLER, 'get', `verification-cases/${caseId}`).expect(200);
    await as('mia', SELLER, 'get', `verification-cases/${caseId}`).expect(403);
    await as('bea', BUYER, 'get', `verification-cases/${caseId}`).expect(404);
    await as('owen', SELLER, 'get', 'verification-cases/not-a-case').expect(404);
  });

  it('an attached upload waits in quarantine until the platform has checked it, then counts (TC-PLT-07)', async () => {
    const file = pdf('Certificate of registration, Duka Ltd');
    const res = await attach('owen', SELLER, caseId, 'registration', file).expect(201);
    expect(res.body).toMatchObject({ doc_type: 'registration', scan_status: 'quarantined', scan_detail: null, checked_at: null, content_type: null });
    let c = await as('owen', SELLER, 'get', `verification-cases/${caseId}`).expect(200);
    expect(c.body.missing).toContain('registration');

    expect(await checker.runOnce()).toBe(1);
    c = await as('owen', SELLER, 'get', `verification-cases/${caseId}`).expect(200);
    expect(c.body.documents).toEqual([expect.objectContaining({ id: res.body.id, scan_status: 'clean', content_type: 'application/pdf', size_bytes: file.length })]);
    expect(c.body.missing).toEqual(['tin', 'owner_id', 'premises_photo', 'shop_location']);
    // The owner sees the check result, never where the file is or its key.
    expect(Object.keys(c.body.documents[0]).sort()).toEqual(['checked_at', 'content_type', 'doc_type', 'expires_on', 'id', 'scan_detail', 'scan_status', 'size_bytes', 'uploaded_at']);
  });

  it('a file that fails a check is refused with a reason the owner reads, and does not count', async () => {
    const res = await attach('owen', SELLER, caseId, 'tin', pdf('TIN certificate'), sha(Buffer.from('not this file'))).expect(201);
    const bad = await attach('owen', SELLER, caseId, 'owner_id', Buffer.concat([pdf('ID'), EICAR])).expect(201);
    expect(await checker.runOnce()).toBe(2);
    const c = await as('owen', SELLER, 'get', `verification-cases/${caseId}`).expect(200);
    const byId = Object.fromEntries(c.body.documents.map((d: { id: string }) => [d.id, d]));
    expect(byId[res.body.id]).toMatchObject({ scan_status: 'refused', scan_detail: 'The file does not match the checksum sent with it. Upload it again.' });
    expect(byId[bad.body.id]).toMatchObject({ scan_status: 'refused', scan_detail: 'The file failed the malware check.' });
    expect(c.body.missing).toEqual(['tin', 'owner_id', 'premises_photo', 'shop_location']);
  });

  it('an upload whose file never arrived is refused with a reason', async () => {
    const res = await as('owen', null, 'post', 'uploads').send({ purpose: 'verification_document', content_type: 'application/pdf', size_bytes: 100 }).expect(201);
    const att = await as('owen', SELLER, 'post', `verification-cases/${caseId}/documents`).send({ doc_type: 'tin', storage_key: res.body.storage_key, sha256: sha(Buffer.from('x')) }).expect(201);
    expect(await checker.runOnce()).toBe(1);
    const c = await as('owen', SELLER, 'get', `verification-cases/${caseId}`).expect(200);
    expect(c.body.documents.find((d: { id: string }) => d.id === att.body.id)).toMatchObject({ scan_status: 'refused', scan_detail: 'No file arrived for this upload. Upload it again.' });
  });

  it('nothing passes while the scanner is down; the file is checked once it is back', async () => {
    const res = await attach('owen', SELLER, caseId, 'tin', pdf('TIN certificate 2')).expect(201);
    scanner.down = true;
    expect(await checker.runOnce()).toBe(0);
    let c = await as('owen', SELLER, 'get', `verification-cases/${caseId}`).expect(200);
    expect(c.body.documents.find((d: { id: string }) => d.id === res.body.id)).toMatchObject({ scan_status: 'quarantined' });
    scanner.down = false;
    expect(await checker.runOnce()).toBe(1);
    c = await as('owen', SELLER, 'get', `verification-cases/${caseId}`).expect(200);
    expect(c.body.documents.find((d: { id: string }) => d.id === res.body.id)).toMatchObject({ scan_status: 'clean' });
  });

  it('refuses a document the organisation does not need, an upload that is not the caller\'s, and the same upload twice', async () => {
    const notNeeded = await attach('owen', SELLER, caseId, 'authorisation_letter', pdf('letter')).expect(422);
    expect(notNeeded.body.errors[0]).toMatchObject({ field: 'doc_type', code: 'not_required' });
    const beasKey = await upload('bea', pdf('someone else'));
    const stolen = await as('owen', SELLER, 'post', `verification-cases/${caseId}/documents`).send({ doc_type: 'owner_id', storage_key: beasKey, sha256: sha(pdf('someone else')) }).expect(422);
    expect(stolen.body.errors[0]).toMatchObject({ field: 'storage_key', code: 'unknown_upload' });
    const key = await upload('owen', pdf('ID card'));
    const body = { doc_type: 'owner_id', storage_key: key, sha256: sha(pdf('ID card')), expires_on: '2031-05-01' };
    const ok = await as('owen', SELLER, 'post', `verification-cases/${caseId}/documents`).send(body).expect(201);
    expect(ok.body.expires_on).toBe('2031-05-01');
    const twice = await as('owen', SELLER, 'post', `verification-cases/${caseId}/documents`).send(body).expect(422);
    expect(twice.body.errors[0]).toMatchObject({ field: 'storage_key', code: 'already_attached' });
    await as('owen', SELLER, 'post', `verification-cases/${caseId}/documents`).send({ ...body, sha256: 'abc' }).expect(422);
    await as('mia', SELLER, 'post', `verification-cases/${caseId}/documents`).send(body).expect(403);
    await checker.runOnce();
  });

  it('answers a request for more information by resubmitting; the case returns to the queue', async () => {
    await as('owen', SELLER, 'post', `verification-cases/${caseId}/resubmit`).expect(409);
    await decide(caseId, 'needs_info', 'The premises photo is missing.');
    let c = await as('owen', SELLER, 'get', `verification-cases/${caseId}`).expect(200);
    expect(c.body).toMatchObject({ status: 'needs_info', decision_reason: 'The premises photo is missing.' });
    expect((await as('owen', SELLER, 'get', `organisations/${SELLER}`)).body.verification_status).toBe('pending');

    await attach('owen', SELLER, caseId, 'premises_photo', pdf('photo of the shop')).expect(201);
    await checker.runOnce();
    await as('mia', SELLER, 'post', `verification-cases/${caseId}/resubmit`).expect(403);
    const res = await as('owen', SELLER, 'post', `verification-cases/${caseId}/resubmit`).expect(200);
    expect(res.body).toMatchObject({ status: 'pending', decision_reason: null, decided_at: null });
    expect(res.body.events.map((e: { action: string }) => e.action)).toEqual(['submitted', 'info_requested', 'resubmitted']);
    expect(res.body.events[1]).toEqual({ action: 'info_requested', reason: 'The premises photo is missing.', occurred_at: expect.any(String) });
    // The staff member's identity is not shown to the owner.
    expect(JSON.stringify(res.body)).not.toContain(OLGA);
    c = res;
    expect(c.body.missing).toEqual(['shop_location']);
  });

  it('once decided, a case takes no more documents, and the status the owner sees follows it (TC-PLT-08)', async () => {
    await testDb.db.query(`UPDATE identity.organisations SET district = 'Nyarugenge', sector = 'Nyamirambo' WHERE id = $1`, [SELLER]);
    expect((await as('owen', SELLER, 'get', `verification-cases/${caseId}`)).body.missing).toEqual([]);
    await decide(caseId, 'approved', null);
    const org = await as('owen', SELLER, 'get', `organisations/${SELLER}`).expect(200);
    expect(org.body).toMatchObject({ verification_status: 'verified', verification_case: { id: caseId, status: 'approved' } });
    const late = await attach('owen', SELLER, caseId, 'tin', pdf('late')).expect(409);
    expect(late.body.code).toBe('verification_conflict');
    const again = await as('owen', SELLER, 'post', `organisations/${SELLER}/verification-cases`).send({}).expect(409);
    expect(again.body.detail).toBe('This organisation is already verified.');
  });

  it('a rejected business buyer opens a new basic case', async () => {
    const first = await as('bea', BUYER, 'post', `organisations/${BUYER}/verification-cases`).send({ level: 'basic' }).expect(201);
    expect(first.body.missing).toEqual(['registration', 'tin']);
    await decide(first.body.id, 'rejected', 'The registration certificate belongs to another company.');
    expect((await as('bea', BUYER, 'get', `organisations/${BUYER}`)).body.verification_status).toBe('rejected');
    const second = await as('bea', BUYER, 'post', `organisations/${BUYER}/verification-cases`).send({}).expect(201);
    expect(second.body).toMatchObject({ level: 'basic', status: 'pending' });
    expect((await as('bea', BUYER, 'get', `organisations/${BUYER}`)).body).toMatchObject({ verification_status: 'pending', verification_case: { id: second.body.id } });
  });

  it('writes the owner\'s steps to the audit log (FR-PLT-45)', async () => {
    const rows = await testDb.db.query<{ action: string; n: number }>(
      `SELECT action, count(*)::int AS n FROM platform.audit_log WHERE action IN ('verification_case.submitted', 'document.attached', 'verification_case.resubmitted') GROUP BY action ORDER BY action`,
    );
    expect(rows.rows).toEqual([
      { action: 'document.attached', n: 7 },
      { action: 'verification_case.resubmitted', n: 1 },
      { action: 'verification_case.submitted', n: 3 },
    ]);
  });
});
