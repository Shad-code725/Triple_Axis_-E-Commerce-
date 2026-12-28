import { randomBytes, scrypt as scryptCb, type ScryptOptions, timingSafeEqual } from 'node:crypto';

// Password hashing with Node's built-in scrypt (ADR 0007). Stored as scrypt$N$r$p$salt$key, so the cost
// can rise later and old hashes still verify; needsRehash says when a stored hash is below today's cost.
// N=2^15, r=8, p=3 is one of the OWASP Password Storage Cheat Sheet's scrypt settings: 32 MiB per hash,
// where N=2^17 with p=1 would need 128 MiB (ASVS V11.4.2; docs/security/ASVS-L2.md, gap G2).
const N = 32_768;
const R = 8;
const P = 3;
const KEY_LENGTH = 32;

const scrypt = (password: string, salt: Buffer, keyLength: number, options: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) => {
    scryptCb(password.normalize('NFC'), salt, keyLength, options, (e, key) => (e === null ? resolve(key) : reject(e)));
  });

const options = (n: number, r: number, p: number): ScryptOptions => ({ N: n, r, p, maxmem: 256 * n * r });

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEY_LENGTH, options(N, R, P));
  return ['scrypt', N, R, P, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const parts = stored?.split('$') ?? [];
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    // Same work as a real check, so a missing account takes as long as a wrong password.
    await scrypt(password, randomBytes(16), KEY_LENGTH, options(N, R, P));
    return false;
  }
  const [, n, r, p, salt, key] = parts as [string, string, string, string, string, string];
  const expected = Buffer.from(key, 'base64url');
  const actual = await scrypt(password, Buffer.from(salt, 'base64url'), expected.length, options(Number(n), Number(r), Number(p)));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// True when a stored hash was made with less work than hashPassword does now, so a right password should
// be hashed again. An unreadable value is not rehashed here: verifyPassword already refuses it.
export function needsRehash(stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [n, r, p] = parts.slice(1, 4).map(Number) as [number, number, number];
  return n * r * p < N * R * P || n < N || r < R;
}
