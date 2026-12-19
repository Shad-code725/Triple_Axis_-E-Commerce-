import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { documentsConfigFromEnv } from './documents.config';
import { FieldCipher, open, openFile, seal, sealFile } from './envelope';

// NFR-SEC-01 (ADR 0008): envelope encryption of KYB files and field-level encryption of ID and TIN numbers.
const KEY = randomBytes(32);

describe('file envelope', () => {
  it('opens with the application key and the same storage key, and only so', () => {
    const plain = Buffer.from('%PDF-1.7 registration certificate for Duka Ltd');
    const sealed = sealFile(KEY, plain, 'doc-1');
    expect(sealed.body.includes(plain)).toBe(false);
    expect(sealed.body.length).toBe(plain.length + 28);
    expect(openFile(KEY, sealed, 'doc-1')).toEqual(plain);
    expect(() => openFile(randomBytes(32), sealed, 'doc-1')).toThrow();
    // A file or wrapped key copied to another document does not open.
    expect(() => openFile(KEY, sealed, 'doc-2')).toThrow();
    const other = sealFile(KEY, plain, 'doc-1');
    expect(() => openFile(KEY, { body: sealed.body, dataKeyEnc: other.dataKeyEnc }, 'doc-1')).toThrow();
  });

  it('refuses a changed byte', () => {
    const sealed = seal(KEY, Buffer.from('hello'), 'a');
    sealed[sealed.length - 1] = (sealed[sealed.length - 1] ?? 0) ^ 1;
    expect(() => open(KEY, sealed, 'a')).toThrow();
    expect(() => open(KEY, Buffer.alloc(10), 'a')).toThrow('too short');
  });
});

describe('field cipher (ID and TIN numbers)', () => {
  const cipher = new FieldCipher(KEY);

  it('seals a number that opens only in its own row and column', () => {
    const sealed = cipher.seal('100 234 567', 'organisation.tin:org-1');
    expect(sealed.includes(Buffer.from('100234567'))).toBe(false);
    expect(cipher.open(sealed, 'organisation.tin:org-1')).toBe('100234567');
    expect(() => cipher.open(sealed, 'organisation.tin:org-2')).toThrow();
    expect(() => new FieldCipher(randomBytes(32)).open(sealed, 'organisation.tin:org-1')).toThrow();
  });

  it('gives the same lookup hash for the same number however it is written, and keeps kinds apart', () => {
    expect(cipher.lookupHash('tin', '100 234 567')).toEqual(cipher.lookupHash('tin', '100-234-567'));
    expect(cipher.lookupHash('id_number', '1 1990 8 0012345 1 23')).toEqual(cipher.lookupHash('id_number', '1199080012345123'));
    expect(cipher.lookupHash('tin', '100234567')).not.toEqual(cipher.lookupHash('id_number', '100234567'));
    expect(cipher.lookupHash('tin', '100234567')).not.toEqual(cipher.lookupHash('tin', '100234568'));
    // Keyed: without the application key the hash cannot be recomputed from a guessed number.
    expect(new FieldCipher(randomBytes(32)).lookupHash('tin', '100234567')).not.toEqual(cipher.lookupHash('tin', '100234567'));
    expect(cipher.lookupHash('tin', '100234567')).toHaveLength(32);
  });
});

describe('documents configuration', () => {
  const production = { NODE_ENV: 'production', DOCUMENT_ENCRYPTION_KEY: KEY.toString('base64'), CLAMAV_HOST: 'clamav', S3_QUARANTINE_BUCKET: 'q', S3_DOCUMENTS_BUCKET: 'd', S3_BUCKET: 'i' };

  it('uses local defaults outside production, with no scanner unless one is named', () => {
    const c = documentsConfigFromEnv({});
    expect(c.key).toHaveLength(32);
    expect(c.clamav).toBeNull();
    expect(c).toMatchObject({ quarantineBucket: 'mercado-quarantine', documentsBucket: 'mercado-documents', uploadUrlTtlSeconds: 300, maxBytes: 10 * 1024 * 1024, keyVersion: 1 });
    expect(documentsConfigFromEnv({ CLAMAV_HOST: '127.0.0.1' }).clamav).toEqual({ host: '127.0.0.1', port: 3310, timeoutMs: 30_000 });
    expect(documentsConfigFromEnv({ S3_ENDPOINT: 'http://127.0.0.1:8333' }).s3.forcePathStyle).toBe(true);
    expect(documentsConfigFromEnv({}).s3.forcePathStyle).toBe(false);
  });

  it('refuses to start in production without the key, the scanner or the buckets', () => {
    expect(documentsConfigFromEnv(production).key).toEqual(KEY);
    for (const name of ['DOCUMENT_ENCRYPTION_KEY', 'CLAMAV_HOST', 'S3_QUARANTINE_BUCKET', 'S3_DOCUMENTS_BUCKET', 'S3_BUCKET']) {
      expect(() => documentsConfigFromEnv({ ...production, [name]: '' }), name).toThrow(name);
    }
    expect(() => documentsConfigFromEnv({ DOCUMENT_ENCRYPTION_KEY: randomBytes(16).toString('base64') })).toThrow('32 bytes');
    expect(() => documentsConfigFromEnv({ DOCUMENT_MAX_BYTES: '0' })).toThrow('DOCUMENT_MAX_BYTES');
    expect(() => documentsConfigFromEnv({ DOCUMENT_KEY_VERSION: 'two' })).toThrow('DOCUMENT_KEY_VERSION');
  });
});
