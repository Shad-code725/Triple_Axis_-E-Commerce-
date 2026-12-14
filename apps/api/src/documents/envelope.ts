import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

// Envelope encryption for KYB documents (ADR 0008, NFR-SEC-01). Each file gets its own random data key;
// the file is sealed with it, and the data key is sealed with the application key (DOCUMENT_ENCRYPTION_KEY)
// and stored on the row as data_key_enc. The object's storage key is the associated data of both, so a
// file or a wrapped key copied to another document does not open.
// Layout of every sealed value: iv (12 bytes) | tag (16 bytes) | ciphertext, as for authenticator secrets.

export function seal(key: Buffer, plain: Buffer, aad: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

export function open(key: Buffer, sealed: Buffer, aad: string): Buffer {
  if (sealed.length < 28) throw new Error('sealed value is too short');
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
}

export interface SealedFile {
  body: Buffer;
  dataKeyEnc: Buffer;
}

export function sealFile(appKey: Buffer, plain: Buffer, storageKey: string): SealedFile {
  const dataKey = randomBytes(32);
  try {
    return { body: seal(dataKey, plain, storageKey), dataKeyEnc: seal(appKey, dataKey, storageKey) };
  } finally {
    dataKey.fill(0);
  }
}

export function openFile(appKey: Buffer, sealed: SealedFile, storageKey: string): Buffer {
  const dataKey = open(appKey, sealed.dataKeyEnc, storageKey);
  try {
    return open(dataKey, sealed.body, storageKey);
  } finally {
    dataKey.fill(0);
  }
}

// Field-level encryption of ID and TIN numbers (Architecture 5.1; DB spec `_enc` and `_hash` columns).
// Two keys are derived from the application key, one to seal and one for the keyed lookup hash, so the
// hash finds a duplicate TIN without the number being stored in the clear. The hash key must stay the same
// for the life of the data: a new application key means recomputing every hash.
export class FieldCipher {
  private readonly sealKey: Buffer;
  private readonly hashKey: Buffer;

  constructor(appKey: Buffer) {
    this.sealKey = Buffer.from(hkdfSync('sha256', appKey, Buffer.alloc(0), 'mercado-atlas field seal v1', 32));
    this.hashKey = Buffer.from(hkdfSync('sha256', appKey, Buffer.alloc(0), 'mercado-atlas field hash v1', 32));
  }

  // The same number written differently (spaces, dashes, case) is the same number.
  static normalise(value: string): string {
    return value.replace(/[\s\-./]/g, '').toUpperCase();
  }

  // `context` names the column and row (for example "organisation.tin:<id>"), so a sealed value moved to
  // another row or column does not open.
  seal(value: string, context: string): Buffer {
    return seal(this.sealKey, Buffer.from(FieldCipher.normalise(value)), context);
  }

  open(sealed: Buffer, context: string): string {
    return open(this.sealKey, sealed, context).toString();
  }

  // `kind` keeps a TIN and an ID number with the same digits apart.
  lookupHash(kind: 'tin' | 'id_number', value: string): Buffer {
    return createHmac('sha256', this.hashKey).update(`${kind}:${FieldCipher.normalise(value)}`).digest();
  }
}
