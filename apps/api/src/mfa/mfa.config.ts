import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

// Authenticator secrets are encrypted by the API before they reach the database (migration 10, ADR 0007),
// with AES-256-GCM under MFA_ENCRYPTION_KEY from the secret store. The row's key_version names the key, so
// a new key can be introduced later; MFA_KEY_VERSION is the current one. Outside production a fixed
// development key is used, so local data survives a restart; production refuses to start without a key.
export interface MfaConfig {
  key: Buffer;
  keyVersion: number;
  issuer: string;
  ticketTtlMs: number;
  ticketMaxAttempts: number;
  recoveryCodes: number;
}

const DEV_KEY = createHash('sha256').update('mercado-atlas development mfa key, never for real accounts').digest();

export function mfaConfigFromEnv(env: NodeJS.ProcessEnv = process.env): MfaConfig {
  const raw = env.MFA_ENCRYPTION_KEY;
  let key: Buffer;
  if (raw === undefined || raw === '') {
    if (env.NODE_ENV === 'production') throw new Error('MFA_ENCRYPTION_KEY is not set: 32 random bytes, base64 (openssl rand -base64 32).');
    key = DEV_KEY;
  } else {
    key = Buffer.from(raw, 'base64');
    if (key.length !== 32) throw new Error('MFA_ENCRYPTION_KEY must be 32 bytes, base64.');
  }
  const version = Number(env.MFA_KEY_VERSION ?? '1');
  if (!Number.isInteger(version) || version <= 0) throw new Error('MFA_KEY_VERSION must be a positive whole number');
  return { key, keyVersion: version, issuer: 'Mercado Atlas', ticketTtlMs: 10 * 60_000, ticketMaxAttempts: 5, recoveryCodes: 10 };
}

export const MFA_CONFIG = Symbol('MFA_CONFIG');

// iv (12 bytes) | tag (16 bytes) | ciphertext. The user's id is the associated data, so a secret copied to
// another user's row does not decrypt.
export function seal(key: Buffer, secret: Buffer, userId: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(userId));
  const body = Buffer.concat([cipher.update(secret), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

export function open(key: Buffer, sealed: Buffer, userId: string): Buffer {
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12));
  decipher.setAAD(Buffer.from(userId));
  decipher.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
}
