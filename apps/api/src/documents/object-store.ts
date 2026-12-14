import { DeleteObjectCommand, GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { DocumentsConfig } from './documents.config';

// The object storage the documents flow needs: a signed upload URL, read with a size cap, write, delete.
export interface ObjectStore {
  // A URL the browser PUTs the file to. The content type and exact length are signed, so the store
  // refuses any other file.
  signedPut(bucket: string, key: string, contentType: string, length: number, ttlSeconds: number): Promise<string>;
  // null when there is no such object. Throws TooLarge past maxBytes, before reading the rest.
  get(bucket: string, key: string, maxBytes: number): Promise<Buffer | null>;
  put(bucket: string, key: string, body: Buffer, contentType: string): Promise<void>;
  delete(bucket: string, key: string): Promise<void>;
}

export const OBJECT_STORE = Symbol('OBJECT_STORE');

export class TooLarge extends Error {
  constructor() {
    super('object is larger than allowed');
  }
}

export class S3ObjectStore implements ObjectStore {
  private readonly client: S3Client;

  constructor(config: DocumentsConfig['s3']) {
    this.client = new S3Client({
      region: config.region,
      ...(config.endpoint === undefined ? {} : { endpoint: config.endpoint }),
      forcePathStyle: config.forcePathStyle,
      // Only when the operation needs one: a signed upload URL cannot carry a checksum of a file not yet sent.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      ...(config.accessKeyId === undefined || config.secretAccessKey === undefined
        ? {}
        : { credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey } }),
    });
  }

  signedPut(bucket: string, key: string, contentType: string, length: number, ttlSeconds: number): Promise<string> {
    const command = new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType, ContentLength: length });
    // The SDK signs the Content-Type and Content-Length headers of the command; the contract test checks the
    // store refuses another type or length.
    return getSignedUrl(this.client, command, { expiresIn: ttlSeconds });
  }

  async get(bucket: string, key: string, maxBytes: number): Promise<Buffer | null> {
    let res;
    try {
      res = await this.client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    } catch (e) {
      if (e instanceof NoSuchKey || (e as { name?: string }).name === 'NoSuchKey' || (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
      throw e;
    }
    const body = res.Body as (AsyncIterable<Uint8Array> & { destroy?: () => void }) | undefined;
    if (body === undefined) return Buffer.alloc(0);
    if (res.ContentLength !== undefined && res.ContentLength > maxBytes) {
      body.destroy?.();
      throw new TooLarge();
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of body) {
      total += chunk.length;
      if (total > maxBytes) {
        body.destroy?.();
        throw new TooLarge();
      }
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }

  async put(bucket: string, key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }));
  }

  async delete(bucket: string, key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  }
}
