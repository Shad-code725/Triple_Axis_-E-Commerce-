import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { beforeEach, describe, expect, it } from 'vitest';
import { EICAR, FakeScanner, MemoryObjectStore } from '../testing/memory-objects';
import { documentsConfigFromEnv } from './documents.config';
import { DocumentIntake } from './intake.service';
import { type ScanResult, ScannerUnavailable } from './scanner';

// ADR 0008 and Architecture 5.1 (Uploads): type and size checks, malware scan, image re-encoding that strips
// location metadata, and encryption before the private bucket. TC-NFR-SEC-01 (storage part): a document
// read straight from the store is unreadable without the key.
const config = { ...documentsConfigFromEnv({}), maxBytes: 200_000 };
const USER = randomUUID();
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const PDF = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');

// A photo as a phone takes it: EXIF with GPS coordinates, a camera model and an orientation flag.
async function phonePhoto(): Promise<Buffer> {
  return sharp({ create: { width: 40, height: 20, channels: 3, background: { r: 200, g: 120, b: 40 } } })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .withExifMerge({
      IFD0: { Make: 'PhoneCo', Model: 'Camera 9' },
      IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '1/1 56/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '30/1 3/1 0/1' },
    })
    .toBuffer();
}

let store: MemoryObjectStore;
let scanner: FakeScanner;
let intake: DocumentIntake;

async function upload(file: Buffer, user = USER): Promise<string> {
  const ticket = await intake.issueUpload(user, 'application/pdf', file.length);
  await store.put(config.quarantineBucket, ticket.storage_key, file, 'application/pdf');
  return ticket.storage_key;
}

beforeEach(() => {
  store = new MemoryObjectStore();
  scanner = new FakeScanner();
  intake = new DocumentIntake(config, store, scanner);
});

describe('upload URL', () => {
  it('is for one file of the declared type and size, under the uploader, for five minutes', async () => {
    const now = new Date('2026-12-14T10:00:00.000Z');
    const ticket = await intake.issueUpload(USER, 'image/png', 1234, now);
    expect(ticket.storage_key).toMatch(new RegExp(`^${USER}/[0-9a-f-]{36}$`));
    expect(ticket).toMatchObject({ method: 'PUT', headers: { 'Content-Type': 'image/png' }, expires_at: '2026-12-14T10:05:00.000Z', max_bytes: 200_000 });
    expect(ticket.upload_url).toContain(`memory://${config.quarantineBucket}/${ticket.storage_key}`);
    expect(ticket.upload_url).toContain('content-length=1234');
    expect(intake.ownsUpload(USER, ticket.storage_key)).toBe(true);
    expect(intake.ownsUpload(randomUUID(), ticket.storage_key)).toBe(false);
    expect(intake.ownsUpload(USER, `${USER}/../${randomUUID()}`)).toBe(false);
  });
});

describe('admit', () => {
  it('stores a clean PDF encrypted, removes the quarantine copy, and reads it back (TC-NFR-SEC-01)', async () => {
    const key = await upload(PDF);
    const result = await intake.admit(USER, key, sha(PDF).toUpperCase());
    if (result.status !== 'clean') throw new Error(JSON.stringify(result));
    expect(result).toMatchObject({ contentType: 'application/pdf', sizeBytes: PDF.length, keyVersion: 1 });
    expect(store.objects.has(`${config.quarantineBucket}/${key}`)).toBe(false);
    const raw = store.objects.get(`${config.documentsBucket}/${result.storageKey}`);
    expect(raw?.contentType).toBe('application/octet-stream');
    // Read straight from the store, the file is not readable: no PDF header, no text from it.
    expect(raw?.body.includes(Buffer.from('%PDF'))).toBe(false);
    expect(raw?.body.includes(Buffer.from('Catalog'))).toBe(false);
    expect(await intake.read({ storage_key: result.storageKey, data_key_enc: result.dataKeyEnc, key_version: result.keyVersion })).toEqual(PDF);
    expect(scanner.scans).toBe(1);
  });

  it('re-encodes a photo so no EXIF, GPS or camera data survives, and turns it upright', async () => {
    const photo = await phonePhoto();
    const before = await sharp(photo).metadata();
    expect(before.exif).toBeDefined();
    expect(before.orientation).toBe(6);
    expect(before.exif?.toString('latin1')).toContain('PhoneCo');
    expect(photo.includes(Buffer.from('PhoneCo'))).toBe(true);

    const key = await upload(photo);
    const result = await intake.admit(USER, key, sha(photo));
    if (result.status !== 'clean') throw new Error(JSON.stringify(result));
    expect(result.contentType).toBe('image/jpeg');
    const stored = await intake.read({ storage_key: result.storageKey, data_key_enc: result.dataKeyEnc, key_version: result.keyVersion });
    const after = await sharp(stored).metadata();
    expect(after.exif).toBeUndefined();
    expect(after.xmp).toBeUndefined();
    expect(after.iptc).toBeUndefined();
    expect(after.orientation).toBeUndefined();
    expect(stored.includes(Buffer.from('PhoneCo'))).toBe(false);
    // Orientation 6 means a quarter turn: 40 by 20 becomes 20 by 40.
    expect([after.width, after.height]).toEqual([20, 40]);
    expect(result.sizeBytes).toBe(stored.length);
  });

  it('keeps a PNG a PNG, without its text metadata', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: '#1f4677' } })
      .png()
      .withMetadata()
      .withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description>Kigali 1.9441 30.0619</rdf:Description></rdf:RDF></x:xmpmeta>')
      .toBuffer();
    expect((await sharp(png).metadata()).xmp?.toString()).toContain('Kigali');
    const result = await intake.admit(USER, await upload(png), sha(png));
    if (result.status !== 'clean') throw new Error(JSON.stringify(result));
    expect(result.contentType).toBe('image/png');
    const stored = await intake.read({ storage_key: result.storageKey, data_key_enc: result.dataKeyEnc, key_version: result.keyVersion });
    const after = await sharp(stored).metadata();
    expect(after.xmp).toBeUndefined();
    expect(after.exif).toBeUndefined();
    expect(after.format).toBe('png');
  });

  const refusals: Array<[string, () => Buffer | Promise<Buffer>, string, ((b: Buffer) => string)?]> = [
    ['an empty file', () => Buffer.alloc(0), 'The file is empty.'],
    ['a file whose checksum differs', () => PDF, 'does not match the checksum', () => sha(Buffer.from('another file'))],
    ['a program renamed as a PDF', () => Buffer.concat([Buffer.from('MZ\x90\x00'), Buffer.alloc(64)]), 'not a PDF, JPEG or PNG'],
    ['a web page', () => Buffer.from('<html><script>alert(1)</script></html>'), 'not a PDF, JPEG or PNG'],
    ['a PDF carrying the malware test string', () => Buffer.concat([PDF, EICAR]), 'failed the malware check'],
    ['an image that does not decode', () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 7)]), 'could not be read'],
  ];
  for (const [name, make, detail, hash] of refusals) {
    it(`refuses ${name}, and deletes it`, async () => {
      const file = await make();
      const key = await upload(file);
      const result = await intake.admit(USER, key, (hash ?? sha)(file));
      expect(result).toEqual({ status: 'refused', detail: expect.stringContaining(detail) });
      expect(store.objects.size).toBe(0);
    });
  }

  it('refuses a file over the limit without reading it into a case', async () => {
    const big = Buffer.concat([PDF, Buffer.alloc(config.maxBytes)]);
    const result = await intake.admit(USER, await upload(big), sha(big));
    expect(result).toEqual({ status: 'refused', detail: 'The file is larger than 200000 bytes.' });
    expect(store.objects.size).toBe(0);
    expect(scanner.scans).toBe(0);
  });

  it("finds nothing under another person's key, or a key never issued", async () => {
    const key = await upload(PDF);
    expect(await intake.admit(randomUUID(), key, sha(PDF))).toEqual({ status: 'missing' });
    expect(await intake.admit(USER, `${USER}/${randomUUID()}`, sha(PDF))).toEqual({ status: 'missing' });
    expect(await intake.admit(USER, 'documents/anything', sha(PDF))).toEqual({ status: 'missing' });
    expect(store.objects.has(`${config.quarantineBucket}/${key}`)).toBe(true);
  });

  it('never passes a file the scanner could not check: it stays in quarantine for another try', async () => {
    const down = new DocumentIntake(config, store, { scan: (): Promise<ScanResult> => Promise.reject(new ScannerUnavailable('down')) });
    const key = await upload(PDF);
    await expect(down.admit(USER, key, sha(PDF))).rejects.toThrow('down');
    expect(store.objects.has(`${config.quarantineBucket}/${key}`)).toBe(true);
    expect([...store.objects.keys()].some((k) => k.startsWith(config.documentsBucket))).toBe(false);
  });

  it('refuses to read a document sealed under a key version it does not hold', async () => {
    const result = await intake.admit(USER, await upload(PDF), sha(PDF));
    if (result.status !== 'clean') throw new Error('not clean');
    await expect(intake.read({ storage_key: result.storageKey, data_key_enc: result.dataKeyEnc, key_version: 2 })).rejects.toThrow('key version 2');
  });
});
