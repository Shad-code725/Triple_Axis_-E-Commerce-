import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { mfaConfigFromEnv, open, seal } from './mfa.config';

describe('MFA key and sealing', () => {
  it('refuses to start in production without a key, and refuses a wrong-length key', () => {
    expect(() => mfaConfigFromEnv({ NODE_ENV: 'production' })).toThrow(/MFA_ENCRYPTION_KEY is not set/);
    expect(() => mfaConfigFromEnv({ MFA_ENCRYPTION_KEY: randomBytes(16).toString('base64') })).toThrow(/32 bytes/);
    expect(() => mfaConfigFromEnv({ MFA_KEY_VERSION: '0' })).toThrow(/MFA_KEY_VERSION/);
    expect(mfaConfigFromEnv({ NODE_ENV: 'production', MFA_ENCRYPTION_KEY: randomBytes(32).toString('base64'), MFA_KEY_VERSION: '2' }).keyVersion).toBe(2);
  });

  it('seals a secret for one user only, and detects tampering', () => {
    const key = randomBytes(32);
    const secret = randomBytes(20);
    const sealed = seal(key, secret, 'user-a');
    expect(sealed.includes(secret)).toBe(false);
    expect(open(key, sealed, 'user-a').equals(secret)).toBe(true);
    expect(() => open(key, sealed, 'user-b')).toThrow();
    expect(() => open(randomBytes(32), sealed, 'user-a')).toThrow();
    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 1;
    expect(() => open(key, tampered, 'user-a')).toThrow();
  });
});
