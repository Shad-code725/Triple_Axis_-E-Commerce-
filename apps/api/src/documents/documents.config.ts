import { createHash } from 'node:crypto';

// KYB document storage (ADR 0008, NFR-SEC-01). The browser uploads to a quarantine bucket through a
// short-lived signed URL; the API checks the file and moves it, encrypted, to the private documents
// bucket. Every value comes from the environment; the limits are configuration (DB spec 10.1, File uploads).
export interface DocumentsConfig {
  s3: { endpoint: string | undefined; region: string; accessKeyId: string | undefined; secretAccessKey: string | undefined; forcePathStyle: boolean };
  quarantineBucket: string;
  documentsBucket: string;
  // Product photos (ADR 0009): checked like documents, then kept unencrypted, since listing photos are public.
  imagesBucket: string;
  imageMaxBytes: number;
  uploadUrlTtlSeconds: number;
  maxBytes: number;
  // The largest image the checks will decode, in pixels, so a small file cannot unpack into a huge one.
  maxImagePixels: number;
  key: Buffer;
  keyVersion: number;
  clamav: { host: string; port: number; timeoutMs: number } | null;
}

export const DOCUMENTS_CONFIG = Symbol('DOCUMENTS_CONFIG');

// The file types a KYB document may be (ADR 0008, proposed): what phones and scanners produce.
export const DOCUMENT_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const;
export type DocumentContentType = (typeof DOCUMENT_TYPES)[number];

// The file types a product photo may be (ADR 0009).
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type ImageContentType = (typeof IMAGE_TYPES)[number];
// The largest photo catalog.product_images accepts (migration 17); configuration may only lower it.
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;

const DEV_KEY = createHash('sha256').update('mercado-atlas development document key, never for real documents').digest();

function positive(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive whole number`);
  return value;
}

function imageLimit(env: NodeJS.ProcessEnv): number {
  const value = positive(env, 'PRODUCT_IMAGE_MAX_BYTES', IMAGE_MAX_BYTES);
  if (value > IMAGE_MAX_BYTES) throw new Error(`PRODUCT_IMAGE_MAX_BYTES can be at most ${IMAGE_MAX_BYTES} (ADR 0009).`);
  return value;
}

export function documentsConfigFromEnv(env: NodeJS.ProcessEnv = process.env): DocumentsConfig {
  const production = env.NODE_ENV === 'production';
  const raw = env.DOCUMENT_ENCRYPTION_KEY;
  let key: Buffer;
  if (raw === undefined || raw === '') {
    if (production) throw new Error('DOCUMENT_ENCRYPTION_KEY is not set: 32 random bytes, base64 (openssl rand -base64 32).');
    key = DEV_KEY;
  } else {
    key = Buffer.from(raw, 'base64');
    if (key.length !== 32) throw new Error('DOCUMENT_ENCRYPTION_KEY must be 32 bytes, base64.');
  }

  // No scanner means no document passes the checks: a missing scanner never lets a file through.
  const clamHost = env.CLAMAV_HOST;
  if ((clamHost === undefined || clamHost === '') && production) throw new Error('CLAMAV_HOST is not set: documents cannot be scanned.');

  const bucket = (name: string, fallback: string) => {
    const value = env[name];
    if (value === undefined || value === '') {
      if (production) throw new Error(`${name} is not set.`);
      return fallback;
    }
    return value;
  };

  return {
    s3: {
      endpoint: env.S3_ENDPOINT === '' ? undefined : env.S3_ENDPOINT,
      region: env.S3_REGION ?? 'us-east-1',
      accessKeyId: env.S3_ACCESS_KEY_ID === '' ? undefined : env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY === '' ? undefined : env.S3_SECRET_ACCESS_KEY,
      // An endpoint other than AWS (SeaweedFS locally) serves buckets by path, not by host name.
      forcePathStyle: env.S3_ENDPOINT !== undefined && env.S3_ENDPOINT !== '',
    },
    quarantineBucket: bucket('S3_QUARANTINE_BUCKET', 'mercado-quarantine'),
    documentsBucket: bucket('S3_DOCUMENTS_BUCKET', 'mercado-documents'),
    imagesBucket: bucket('S3_BUCKET', 'mercado-uploads'),
    imageMaxBytes: imageLimit(env),
    uploadUrlTtlSeconds: positive(env, 'UPLOAD_URL_TTL_SECONDS', 300),
    maxBytes: positive(env, 'DOCUMENT_MAX_BYTES', 10 * 1024 * 1024),
    maxImagePixels: positive(env, 'DOCUMENT_MAX_IMAGE_PIXELS', 50_000_000),
    key,
    keyVersion: positive(env, 'DOCUMENT_KEY_VERSION', 1),
    clamav:
      clamHost === undefined || clamHost === ''
        ? null
        : { host: clamHost, port: positive(env, 'CLAMAV_PORT', 3310), timeoutMs: positive(env, 'CLAMAV_TIMEOUT_MS', 30_000) },
  };
}
