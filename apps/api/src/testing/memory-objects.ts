import { type ObjectStore, TooLarge } from '../documents/object-store';
import type { Scanner, ScanResult } from '../documents/scanner';

// In-process stand-ins for object storage and the malware scanner, for tests about other things. The same
// contract tests run against these and, in CI, against SeaweedFS and ClamAV (documents/storage.contract.test.ts).
export class MemoryObjectStore implements ObjectStore {
  readonly objects = new Map<string, { body: Buffer; contentType: string }>();

  signedPut(bucket: string, key: string, contentType: string, length: number, ttlSeconds: number): Promise<string> {
    const q = new URLSearchParams({ 'content-type': contentType, 'content-length': String(length), expires: String(ttlSeconds) });
    return Promise.resolve(`memory://${bucket}/${key}?${q.toString()}`);
  }

  get(bucket: string, key: string, maxBytes: number): Promise<Buffer | null> {
    const o = this.objects.get(`${bucket}/${key}`);
    if (o === undefined) return Promise.resolve(null);
    if (o.body.length > maxBytes) return Promise.reject(new TooLarge());
    return Promise.resolve(Buffer.from(o.body));
  }

  put(bucket: string, key: string, body: Buffer, contentType: string): Promise<void> {
    this.objects.set(`${bucket}/${key}`, { body: Buffer.from(body), contentType });
    return Promise.resolve();
  }

  delete(bucket: string, key: string): Promise<void> {
    this.objects.delete(`${bucket}/${key}`);
    return Promise.resolve();
  }
}

export const EICAR = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');

// Finds the EICAR test string, as every real scanner does, and nothing else.
export class FakeScanner implements Scanner {
  scans = 0;
  scan(file: Buffer): Promise<ScanResult> {
    this.scans += 1;
    return Promise.resolve(file.includes(EICAR) ? { clean: false, signature: 'Eicar-Test-Signature' } : { clean: true });
  }
}
