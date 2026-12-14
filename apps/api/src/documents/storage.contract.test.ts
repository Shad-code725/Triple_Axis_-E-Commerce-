import { createHash, randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { EICAR, FakeScanner, MemoryObjectStore } from '../testing/memory-objects';
import { documentsConfigFromEnv } from './documents.config';
import { DocumentIntake } from './intake.service';
import { type ObjectStore, S3ObjectStore, TooLarge } from './object-store';
import { ClamdScanner, NoScanner, type Scanner, ScannerUnavailable } from './scanner';

// The same checks against the in-process stand-ins and, when S3_TEST_ENDPOINT and CLAMAV_TEST_HOST are set
// (the CI "Local environment" job), against SeaweedFS and ClamAV, so the stand-ins cannot drift from the
// adapters (ADR 0008).
const s3Endpoint = process.env.S3_TEST_ENDPOINT;
const clamHost = process.env.CLAMAV_TEST_HOST;
const BUCKET = 'mercado-quarantine';

const stores: Array<[string, () => ObjectStore]> = [['memory', () => new MemoryObjectStore()]];
if (s3Endpoint !== undefined && s3Endpoint !== '') {
  const env = { S3_ENDPOINT: s3Endpoint, S3_ACCESS_KEY_ID: 'mercado-local', S3_SECRET_ACCESS_KEY: 'mercado-local-secret' };
  stores.push(['s3', () => new S3ObjectStore(documentsConfigFromEnv(env).s3)]);
}

describe.each(stores)('object store (%s)', (name, make) => {
  const store = make();
  const keys: string[] = [];
  const key = () => {
    const k = `contract/${randomUUID()}`;
    keys.push(k);
    return k;
  };
  afterAll(async () => {
    for (const k of keys) await store.delete(BUCKET, k);
  });

  it('writes, reads with a size cap, and deletes', async () => {
    const k = key();
    expect(await store.get(BUCKET, k, 100)).toBeNull();
    await store.put(BUCKET, k, Buffer.from('a document'), 'application/octet-stream');
    expect(await store.get(BUCKET, k, 100)).toEqual(Buffer.from('a document'));
    await expect(store.get(BUCKET, k, 5)).rejects.toBeInstanceOf(TooLarge);
    await store.delete(BUCKET, k);
    expect(await store.get(BUCKET, k, 100)).toBeNull();
    await store.delete(BUCKET, k);
  });

  it.runIf(name === 's3')('takes an upload through the signed URL only with the signed type and length', async () => {
    const k = key();
    const file = Buffer.from('%PDF-1.7 signed upload');
    const url = await store.signedPut(BUCKET, k, 'application/pdf', file.length, 60);
    expect(url).not.toContain('mercado-local-secret');
    const put = (body: Buffer, type: string) => fetch(url, { method: 'PUT', body: new Uint8Array(body), headers: { 'Content-Type': type } });
    expect((await put(Buffer.from('<html>other</html>'), 'text/html')).status).toBe(403);
    expect((await put(Buffer.concat([file, Buffer.from('more')]), 'application/pdf')).status).toBe(403);
    expect(await store.get(BUCKET, k, 1000)).toBeNull();
    expect((await put(file, 'application/pdf')).status).toBe(200);
    expect(await store.get(BUCKET, k, 1000)).toEqual(file);
    // Without the signature the store refuses: the buckets are private.
    expect((await fetch(url.split('?')[0] ?? '')).status).toBe(403);
  });

  it.runIf(name === 's3')('refuses a signed URL once it has expired', async () => {
    const url = await store.signedPut(BUCKET, key(), 'application/pdf', 4, 1);
    await new Promise((r) => setTimeout(r, 2100));
    expect((await fetch(url, { method: 'PUT', body: new Uint8Array(Buffer.from('%PDF')), headers: { 'Content-Type': 'application/pdf' } })).status).toBe(403);
  });
});

const scanners: Array<[string, () => Scanner]> = [['fake', () => new FakeScanner()]];
if (clamHost !== undefined && clamHost !== '') scanners.push(['clamd', () => new ClamdScanner({ host: clamHost, port: 3310, timeoutMs: 30_000 })]);

describe.each(scanners)('malware scanner (%s)', (_name, make) => {
  const scanner = make();

  it('passes a clean file and finds the EICAR test file', async () => {
    expect(await scanner.scan(Buffer.from('%PDF-1.7 a clean registration certificate'))).toEqual({ clean: true });
    const found = await scanner.scan(EICAR);
    expect(found.clean).toBe(false);
    if (!found.clean) expect(found.signature).toMatch(/eicar/i);
  });

  it('scans a file larger than one chunk', async () => {
    expect(await scanner.scan(Buffer.alloc(300_000, 'a'))).toEqual({ clean: true });
  });
});

describe('a scanner that cannot be reached', () => {
  it('fails rather than passing the file', async () => {
    await expect(new ClamdScanner({ host: '127.0.0.1', port: 1, timeoutMs: 2000 }).scan(Buffer.from('x'))).rejects.toBeInstanceOf(ScannerUnavailable);
    await expect(new NoScanner().scan()).rejects.toBeInstanceOf(ScannerUnavailable);
  });
});

// TC-NFR-SEC-01 (storage part) on the real services: a document uploaded through the signed URL, checked and
// stored, then read straight from the bucket, is not readable without the key.
describe.runIf(s3Endpoint !== undefined && s3Endpoint !== '' && clamHost !== undefined && clamHost !== '')('the whole path on SeaweedFS and ClamAV', () => {
  it('uploads, checks, stores encrypted and reads back', async () => {
    const env = { S3_ENDPOINT: s3Endpoint, S3_ACCESS_KEY_ID: 'mercado-local', S3_SECRET_ACCESS_KEY: 'mercado-local-secret', CLAMAV_HOST: clamHost };
    const config = documentsConfigFromEnv(env);
    const store = new S3ObjectStore(config.s3);
    const intake = new DocumentIntake(config, store, new ClamdScanner({ host: clamHost ?? '', port: 3310, timeoutMs: 30_000 }));
    const user = randomUUID();
    const file = Buffer.from('%PDF-1.7\nTIN certificate 100234567 for Duka Ltd\n%%EOF\n');

    const ticket = await intake.issueUpload(user, 'application/pdf', file.length);
    const put = await fetch(ticket.upload_url, { method: 'PUT', body: new Uint8Array(file), headers: ticket.headers });
    expect(put.status).toBe(200);
    const result = await intake.admit(user, ticket.storage_key, createHash('sha256').update(file).digest('hex'));
    if (result.status !== 'clean') throw new Error(JSON.stringify(result));

    expect(await store.get(config.quarantineBucket, ticket.storage_key, 1000)).toBeNull();
    const raw = await store.get(config.documentsBucket, result.storageKey, 1000);
    expect(raw).not.toBeNull();
    expect(raw?.includes(Buffer.from('%PDF'))).toBe(false);
    expect(raw?.includes(Buffer.from('100234567'))).toBe(false);
    expect(await intake.read({ storage_key: result.storageKey, data_key_enc: result.dataKeyEnc, key_version: result.keyVersion })).toEqual(file);

    // A file sent as a PDF that is not one (here the malware test file, which the scanner tests above show
    // ClamAV finds) is refused and leaves nothing in quarantine.
    const bad = await intake.issueUpload(user, 'application/pdf', EICAR.length);
    await fetch(bad.upload_url, { method: 'PUT', body: new Uint8Array(EICAR), headers: bad.headers });
    expect(await intake.admit(user, bad.storage_key, createHash('sha256').update(EICAR).digest('hex'))).toEqual({ status: 'refused', detail: 'The file is not a PDF, JPEG or PNG.' });
    expect(await store.get(config.quarantineBucket, bad.storage_key, 1000)).toBeNull();
    await store.delete(config.documentsBucket, result.storageKey);
  });
});
