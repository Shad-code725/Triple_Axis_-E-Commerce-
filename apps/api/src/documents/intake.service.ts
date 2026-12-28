import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { isUuid } from '@mercado-atlas/shared';
import sharp from 'sharp';
import { type DocumentContentType, DOCUMENTS_CONFIG, type DocumentsConfig, type ImageContentType } from './documents.config';
import { openFile, sealFile } from './envelope';
import { EXTENSION, sniff } from './file-type';
import { OBJECT_STORE, type ObjectStore, TooLarge } from './object-store';
import { SCANNER, type Scanner } from './scanner';

export interface UploadTicket {
  storage_key: string;
  upload_url: string;
  method: 'PUT';
  headers: { 'Content-Type': string };
  expires_at: string;
  max_bytes: number;
}

// What the checks found. "clean" carries what the documents row stores; "refused" carries the reason the
// owner reads (scan_detail); "missing" means nothing was uploaded under that key.
export type AdmitResult =
  | { status: 'clean'; storageKey: string; contentType: DocumentContentType; sizeBytes: number; dataKeyEnc: Buffer; keyVersion: number }
  | { status: 'refused'; detail: string }
  | { status: 'missing' };

// A checked product photo, written to the images bucket (ADR 0009).
export type AdmitImageResult =
  | { status: 'clean'; storageKey: string; contentType: ImageContentType; sizeBytes: number; sha256: string; width: number; height: number }
  | { status: 'refused'; detail: string }
  | { status: 'missing' };

export interface StoredDocument {
  storage_key: string;
  data_key_enc: Buffer;
  key_version: number;
}

// The quarantine key is "<uploader's user id>/<random id>", so a key only works for the person who asked
// for its upload URL.
const QUARANTINE_KEY = /^([0-9a-f-]{36})\/([0-9a-f-]{36})$/;

// KYB documents from upload to storage (ADR 0008, NFR-SEC-01; Architecture 5.1, Uploads):
// 1. issueUpload: a signed URL into the quarantine bucket, for one file of a declared type and size.
// 2. admit: the API reads the upload back and checks it: size, checksum, type from its bytes, a malware
//    scan, and for images a re-encode that drops every metadata block, location included. A clean file is
//    sealed under its own data key and written to the private documents bucket. Either way the quarantine
//    copy is deleted.
// 3. read: an officer's view of a stored file, opened in the API (there is no download link).
@Injectable()
export class DocumentIntake {
  private readonly log = new Logger('DocumentIntake');

  constructor(
    @Inject(DOCUMENTS_CONFIG) private readonly config: DocumentsConfig,
    @Inject(OBJECT_STORE) private readonly store: ObjectStore,
    @Inject(SCANNER) private readonly scanner: Scanner,
  ) {}

  get maxBytes(): number {
    return this.config.maxBytes;
  }

  get imageMaxBytes(): number {
    return this.config.imageMaxBytes;
  }

  async issueUpload(
    userId: string,
    contentType: DocumentContentType | ImageContentType,
    sizeBytes: number,
    now = new Date(),
    maxBytes = this.config.maxBytes,
  ): Promise<UploadTicket> {
    const key = `${userId}/${randomUUID()}`;
    const ttl = this.config.uploadUrlTtlSeconds;
    const url = await this.store.signedPut(this.config.quarantineBucket, key, contentType, sizeBytes, ttl);
    return {
      storage_key: key,
      upload_url: url,
      method: 'PUT',
      headers: { 'Content-Type': contentType },
      expires_at: new Date(now.getTime() + ttl * 1000).toISOString(),
      max_bytes: maxBytes,
    };
  }

  // True when the key is one this API would have issued to this user.
  ownsUpload(userId: string, storageKey: string): boolean {
    const m = QUARANTINE_KEY.exec(storageKey);
    return m !== null && m[1] === userId && isUuid(m[1]) && isUuid(m[2] ?? '');
  }

  // Throws when the store or the scanner cannot be reached: the file then stays in quarantine and the
  // caller may try again. A file is never passed without a scan.
  async admit(userId: string, storageKey: string, sha256: string): Promise<AdmitResult> {
    const bucket = this.config.quarantineBucket;
    const file = await this.fetchUpload(userId, storageKey, this.config.maxBytes);
    if (file.status !== 'found') return file;

    const result = await this.check(file.body, sha256);
    if (result.status === 'refused') {
      await this.store.delete(bucket, storageKey);
      return result;
    }

    const documentKey = randomUUID();
    const sealed = sealFile(this.config.key, result.file, documentKey);
    await this.store.put(this.config.documentsBucket, documentKey, sealed.body, 'application/octet-stream');
    await this.store.delete(bucket, storageKey);
    return {
      status: 'clean',
      storageKey: documentKey,
      contentType: result.contentType,
      sizeBytes: result.file.length,
      dataKeyEnc: sealed.dataKeyEnc,
      keyVersion: this.config.keyVersion,
    };
  }

  // A product photo (ADR 0009): the same checks as a document, at the photo size limit, then re-encoded in
  // its own format and written unencrypted to the images bucket under a new key. The quarantine copy is
  // deleted either way. Throws, leaving the upload in quarantine, when the store or the scanner cannot be reached.
  async admitImage(userId: string, storageKey: string, sha256: string): Promise<AdmitImageResult> {
    const max = this.config.imageMaxBytes;
    const file = await this.fetchUpload(userId, storageKey, max);
    if (file.status !== 'found') return file;
    const bucket = this.config.quarantineBucket;
    const refuse = async (detail: string): Promise<AdmitImageResult> => {
      await this.store.delete(bucket, storageKey);
      return { status: 'refused', detail };
    };

    const body = file.body;
    if (body.length === 0) return refuse('The file is empty.');
    if (createHash('sha256').update(body).digest('hex') !== sha256.toLowerCase()) return refuse('The file does not match the checksum sent with it. Upload it again.');
    const type = sniff(body);
    if (type !== 'image/jpeg' && type !== 'image/png' && type !== 'image/webp') return refuse('The file is not a JPEG, PNG or WebP photo.');
    const scan = await this.scanner.scan(body);
    if (!scan.clean) {
      this.log.warn(`image upload refused by the malware scan: ${scan.signature}`);
      return refuse('The file failed the malware check.');
    }
    let out: { data: Buffer; info: sharp.OutputInfo };
    try {
      out = await this.reencodeImage(body, type);
    } catch {
      return refuse('The photo could not be read. Upload another.');
    }
    if (out.data.length > max) return refuse(`The photo is larger than ${this.mb(max)} once prepared. Upload a smaller one.`);

    const key = `products/${randomUUID()}.${EXTENSION[type]}`;
    await this.store.put(this.config.imagesBucket, key, out.data, type);
    await this.store.delete(bucket, storageKey);
    return {
      status: 'clean',
      storageKey: key,
      contentType: type,
      sizeBytes: out.data.length,
      sha256: createHash('sha256').update(out.data).digest('hex'),
      width: out.info.width,
      height: out.info.height,
    };
  }

  // A stored product photo, or null when it is not in the store.
  readImage(storageKey: string): Promise<Buffer | null> {
    return this.store.get(this.config.imagesBucket, storageKey, this.config.imageMaxBytes);
  }

  // Removes a product photo from the store. A photo already gone is not an error.
  deleteImage(storageKey: string): Promise<void> {
    return this.store.delete(this.config.imagesBucket, storageKey);
  }

  private async fetchUpload(
    userId: string,
    storageKey: string,
    maxBytes: number,
  ): Promise<{ status: 'found'; body: Buffer } | { status: 'refused'; detail: string } | { status: 'missing' }> {
    if (!this.ownsUpload(userId, storageKey)) return { status: 'missing' };
    const bucket = this.config.quarantineBucket;
    try {
      const body = await this.store.get(bucket, storageKey, maxBytes);
      return body === null ? { status: 'missing' } : { status: 'found', body };
    } catch (e) {
      if (!(e instanceof TooLarge)) throw e;
      await this.store.delete(bucket, storageKey);
      return { status: 'refused', detail: `The file is larger than ${this.mb(maxBytes)}.` };
    }
  }

  async read(doc: StoredDocument): Promise<Buffer> {
    if (doc.key_version !== this.config.keyVersion) throw new Error(`document key version ${doc.key_version} is not configured`);
    // A sealed file is the plain file plus 28 bytes; allow for that over the upload limit.
    const body = await this.store.get(this.config.documentsBucket, doc.storage_key, this.config.maxBytes + 1024);
    if (body === null) throw new Error(`stored document ${doc.storage_key} is missing`);
    return openFile(this.config.key, { body, dataKeyEnc: doc.data_key_enc }, doc.storage_key);
  }

  private async check(
    file: Buffer,
    sha256: string,
  ): Promise<{ status: 'clean'; file: Buffer; contentType: DocumentContentType } | { status: 'refused'; detail: string }> {
    if (file.length === 0) return { status: 'refused', detail: 'The file is empty.' };
    if (file.length > this.config.maxBytes) return { status: 'refused', detail: `The file is larger than ${this.limitText()}.` };
    if (createHash('sha256').update(file).digest('hex') !== sha256.toLowerCase()) {
      return { status: 'refused', detail: 'The file does not match the checksum sent with it. Upload it again.' };
    }
    const type = sniff(file);
    if (type === null || type === 'image/webp') return { status: 'refused', detail: 'The file is not a PDF, JPEG or PNG.' };

    const scan = await this.scanner.scan(file);
    if (!scan.clean) {
      // The signature goes to the log for the security team, not to the person who uploaded it.
      this.log.warn(`upload refused by the malware scan: ${scan.signature}`);
      return { status: 'refused', detail: 'The file failed the malware check.' };
    }

    if (type === 'application/pdf') return { status: 'clean', file, contentType: type };
    try {
      return { status: 'clean', file: await this.reencode(file, type), contentType: type };
    } catch {
      return { status: 'refused', detail: 'The image could not be read. Upload a clear photo or scan.' };
    }
  }

  // Decoding and encoding again keeps the pixels and drops EXIF, XMP and IPTC, so no location or device
  // data survives. The photo is turned upright first, since its orientation flag goes with the metadata.
  private async reencode(file: Buffer, type: 'image/jpeg' | 'image/png'): Promise<Buffer> {
    const image = sharp(file, { limitInputPixels: this.config.maxImagePixels, failOn: 'error' }).rotate();
    return type === 'image/jpeg' ? image.jpeg({ quality: 90 }).toBuffer() : image.png().toBuffer();
  }

  // As reencode, for a photo in any of the three formats, with its size.
  private reencodeImage(file: Buffer, type: ImageContentType): Promise<{ data: Buffer; info: sharp.OutputInfo }> {
    const image = sharp(file, { limitInputPixels: this.config.maxImagePixels, failOn: 'error' }).rotate();
    const typed = type === 'image/jpeg' ? image.jpeg({ quality: 90 }) : type === 'image/png' ? image.png() : image.webp({ quality: 90 });
    return typed.toBuffer({ resolveWithObject: true });
  }

  private limitText(): string {
    return this.mb(this.config.maxBytes);
  }

  private mb(bytes: number): string {
    const mb = bytes / (1024 * 1024);
    return Number.isInteger(mb) ? `${mb} MB` : `${bytes} bytes`;
  }
}
