import { describe, expect, it } from 'vitest';
import { base32, codeAt, fromBase32, otpauthUri, stepAt, verify } from './totp';

// RFC 6238 appendix B, SHA-1 rows: the ASCII secret "12345678901234567890", 8 digits there; the last 6 of
// each are what a 6-digit generator gives.
const RFC_SECRET = Buffer.from('12345678901234567890');
const RFC = [
  [59, '287082'],
  [1111111109, '081804'],
  [1111111111, '050471'],
  [1234567890, '005924'],
  [2000000000, '279037'],
  [20000000000, '353130'],
] as const;

describe('TOTP (RFC 6238)', () => {
  it('matches the RFC test vectors', () => {
    for (const [seconds, code] of RFC) expect(codeAt(RFC_SECRET, stepAt(seconds * 1000))).toBe(code);
  });

  it('round-trips base32 (RFC 4648)', () => {
    expect(base32(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(fromBase32('mzxw 6ytb-oi').toString()).toBe('foobar');
    expect(base32(RFC_SECRET)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  });

  it('accepts one step of drift either way, and never the same or an earlier step again', () => {
    const now = 1_765_000_000_000;
    const step = stepAt(now);
    expect(verify(RFC_SECRET, codeAt(RFC_SECRET, step), now, null)).toBe(step);
    expect(verify(RFC_SECRET, codeAt(RFC_SECRET, step - 1), now, null)).toBe(step - 1);
    expect(verify(RFC_SECRET, codeAt(RFC_SECRET, step + 1), now, null)).toBe(step + 1);
    expect(verify(RFC_SECRET, codeAt(RFC_SECRET, step - 2), now, null)).toBeNull();
    expect(verify(RFC_SECRET, codeAt(RFC_SECRET, step), now, step)).toBeNull();
    expect(verify(RFC_SECRET, codeAt(RFC_SECRET, step - 1), now, step - 1)).toBeNull();
    expect(verify(RFC_SECRET, '12345', now, null)).toBeNull();
    expect(verify(RFC_SECRET, 'abcdef', now, null)).toBeNull();
  });

  it('builds the otpauth link', () => {
    expect(otpauthUri(RFC_SECRET, 'Mercado Atlas', 'a@example.test')).toBe(
      'otpauth://totp/Mercado%20Atlas%3Aa%40example.test?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Mercado+Atlas&algorithm=SHA1&digits=6&period=30',
    );
  });
});
