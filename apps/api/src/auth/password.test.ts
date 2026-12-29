import { describe, expect, it } from 'vitest';
import { hashPassword, needsRehash, verifyPassword } from './password';

describe('password hashing (ADR 0007)', () => {
  it('verifies the right password only', async () => {
    const stored = await hashPassword('correct horse battery');
    expect(stored).toMatch(/^scrypt\$32768\$8\$3\$[\w-]{22}\$[\w-]{43}$/);
    expect(await verifyPassword('correct horse battery', stored)).toBe(true);
    expect(await verifyPassword('correct horse batterY', stored)).toBe(false);
  });

  it('salts each hash', async () => {
    expect(await hashPassword('same password')).not.toBe(await hashPassword('same password'));
  });

  it('treats composed and decomposed accents as the same password', async () => {
    const stored = await hashPassword('café au lait');
    expect(await verifyPassword('café au lait', stored)).toBe(true);
  });

  it('refuses a missing or malformed hash', async () => {
    expect(await verifyPassword('anything', null)).toBe(false);
    expect(await verifyPassword('anything', 'md5$abc')).toBe(false);
  });

  // ASVS V11.4.2 (docs/security/ASVS-L2.md, gap G2): N=2^15, r=8, p=3 from the OWASP cheat sheet.
  it('asks for a new hash only when the stored one did less work', async () => {
    expect(needsRehash(await hashPassword('correct horse battery'))).toBe(false);
    expect(needsRehash('scrypt$32768$8$1$c2FsdA$a2V5')).toBe(true);
    expect(needsRehash('scrypt$16384$8$3$c2FsdA$a2V5')).toBe(true);
    expect(needsRehash('scrypt$131072$8$1$c2FsdA$a2V5')).toBe(false);
    expect(needsRehash('md5$abc')).toBe(false);
  });
});
