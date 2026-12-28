import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CSRF_HEADER } from '../sessions/session.service';
import { as, signUpAndIn, TEST_PASSWORD, type TestAccount } from '../testing/accounts';
import { createTestApp } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';
import { codeAt, fromBase32, stepAt } from './totp';

// NFR-SEC-03 and TC-NFR-SEC-03: multi-factor sign-in is required for admins and offered to sellers and
// enterprise admins; wrong codes are limited. ADR 0007, "Second factor" (setup-only ticket for admins).
let testDb: TestDb;
let app: INestApplication;
const http = () => request(app.getHttpServer());
const STEP = 30_000;

beforeAll(async () => {
  testDb = await startTestDb();
  app = await createTestApp({ pool: testDb.pool(), sessions: 'cookie', rateLimits: { auth: 10_000, default: 10_000 } });
});

afterAll(async () => {
  await app?.close();
  await testDb?.stop();
});

afterEach(() => {
  vi.useRealTimers();
});

// Each code below belongs to a later 30-second step than the one before, as a real app's would.
let clock = Date.now();
const tick = () => {
  clock += STEP;
  vi.useFakeTimers({ toFake: ['Date'], now: clock });
};
const codeFor = (secret: string) => codeAt(fromBase32(secret), stepAt(Date.now()));

const login = (a: TestAccount) => http().post('/api/v1/auth/login').send({ phone: a.phone, password: TEST_PASSWORD });
const cookieOf = (res: request.Response) => String(res.headers['set-cookie'] ?? '').split(';')[0] ?? '';
const withSession = (res: request.Response, a: TestAccount): TestAccount => ({ ...a, cookie: cookieOf(res), csrf: res.body.csrf_token });
const makeAdmin = (a: TestAccount) => testDb.db.query(`INSERT INTO identity.staff_roles (user_id, role) VALUES ($1, 'admin')`, [a.userId]);
const audit = async (action: string, userId: string) =>
  (await testDb.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM platform.audit_log WHERE action = $1 AND subject_id = $2`, [action, userId])).rows[0]?.n;

// Sets up and confirms an authenticator from a signed-in session; returns its secret and recovery codes.
async function enable(a: TestAccount): Promise<{ secret: string; codes: string[] }> {
  const setup = await as(app, a, 'post', 'me/mfa/setup').expect(200);
  tick();
  const confirmed = await as(app, a, 'post', 'me/mfa/confirm').send({ code: codeFor(setup.body.secret) }).expect(200);
  return { secret: setup.body.secret, codes: confirmed.body.recovery_codes };
}

describe('admins (TC-NFR-SEC-03)', () => {
  it('an admin without an authenticator gets no session, only a ticket to set one up', async () => {
    const admin = await signUpAndIn(app);
    await makeAdmin(admin);
    const res = await login(admin).expect(200);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.body).toEqual({ second_factor: 'setup_required', ticket: expect.any(String), ticket_expires_at: expect.any(String) });
    expect(res.body).not.toHaveProperty('csrf_token');

    // The ticket only sets up an authenticator: it is not a second-step ticket.
    await http().post('/api/v1/auth/mfa/verify').send({ ticket: res.body.ticket, code: '123456' }).expect(401);
    const setup = await http().post('/api/v1/auth/mfa/setup').send({ ticket: res.body.ticket }).expect(200);
    expect(setup.body.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setup.body.otpauth_uri).toMatch(/^otpauth:\/\/totp\/Mercado%20Atlas%3A.+\?secret=[A-Z2-7]{32}&issuer=Mercado\+Atlas/);

    tick();
    await http().post('/api/v1/auth/mfa/setup/confirm').send({ ticket: res.body.ticket, code: '000000' }).expect(401);
    const done = await http().post('/api/v1/auth/mfa/setup/confirm').send({ ticket: res.body.ticket, code: codeFor(setup.body.secret) }).expect(200);
    expect(done.body.recovery_codes).toHaveLength(10);
    expect(done.body.recovery_codes[0]).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    expect(done.headers['set-cookie']).toBeDefined();
    const signed = withSession(done, admin);
    await as(app, signed, 'get', 'staff/audit-log').expect(200);
    // The ticket is used up.
    await http().post('/api/v1/auth/mfa/setup').send({ ticket: res.body.ticket }).expect(401);
    expect(await audit('mfa.enabled', admin.userId)).toBe(1);
  });

  it('an admin with an authenticator signs in in two steps, and cannot turn it off', async () => {
    const admin = await signUpAndIn(app);
    const { secret } = await enable(admin);
    await makeAdmin(admin);
    const first = await login(admin).expect(200);
    expect(first.body.second_factor).toBe('required');
    expect(first.headers['set-cookie']).toBeUndefined();
    tick();
    const second = await http().post('/api/v1/auth/mfa/verify').send({ ticket: first.body.ticket, code: codeFor(secret) }).expect(200);
    const signed = withSession(second, admin);
    await as(app, signed, 'get', 'staff/audit-log').expect(200);
    expect((await as(app, signed, 'get', 'me/mfa').expect(200)).body).toMatchObject({ enabled: true, required: true, offered: true, recovery_codes_left: 10 });
    tick();
    expect((await as(app, signed, 'post', 'me/mfa/disable').send({ code: codeFor(secret) }).expect(403)).body.detail).toMatch(/Admins must keep/);
  });

  it('an admin session from before the role, without a second factor, cannot use staff routes', async () => {
    const admin = await signUpAndIn(app);
    await makeAdmin(admin);
    expect((await as(app, admin, 'get', 'staff/audit-log').expect(403)).body.detail).toMatch(/authenticator/);
  });
});

describe('everyone else (offered, not required)', () => {
  it('offers an authenticator to a seller owner, not to a shopper; sign-in stays one step until one is set up', async () => {
    const seller = await signUpAndIn(app, 'seller');
    const shopper = await signUpAndIn(app);
    expect((await as(app, seller, 'get', 'me/mfa').expect(200)).body).toEqual({ enabled: false, confirmed_at: null, recovery_codes_left: 0, required: false, offered: true });
    expect((await as(app, shopper, 'get', 'me/mfa').expect(200)).body).toMatchObject({ enabled: false, required: false, offered: false });
    expect((await as(app, (await signUpAndIn(app, 'enterprise')), 'get', 'me/mfa').expect(200)).body.offered).toBe(true);
    expect((await login(seller).expect(200)).body).toHaveProperty('csrf_token');
  });

  it('once set up, sign-in needs a code; recovery codes work once each', async () => {
    const seller = await signUpAndIn(app, 'seller');
    // An unconfirmed setup changes nothing.
    await as(app, seller, 'post', 'me/mfa/setup').expect(200);
    expect((await login(seller).expect(200)).body).toHaveProperty('csrf_token');
    const { secret, codes } = await enable(seller);
    await as(app, seller, 'post', 'me/mfa/setup').expect(422);

    const t1 = (await login(seller).expect(200)).body.ticket as string;
    const recovery = (codes[0] ?? '').toLowerCase().replace('-', ' ');
    await http().post('/api/v1/auth/mfa/verify').send({ ticket: t1, recovery_code: recovery }).expect(200);
    const t2 = (await login(seller).expect(200)).body.ticket as string;
    await http().post('/api/v1/auth/mfa/verify').send({ ticket: t2, recovery_code: codes[0] }).expect(401);
    await http().post('/api/v1/auth/mfa/verify').send({ ticket: t2, code: '123456', recovery_code: codes[1] }).expect(422);
    tick();
    const ok = await http().post('/api/v1/auth/mfa/verify').send({ ticket: t2, code: codeFor(secret) }).expect(200);
    expect((await as(app, withSession(ok, seller), 'get', 'me/mfa').expect(200)).body.recovery_codes_left).toBe(9);
    expect(await audit('mfa.recovery_code_used', seller.userId)).toBe(1);
  });

  // G2 (ASVS V6.5.2): codes are stored with scrypt and a salt each; codes stored the old way (SHA-256 of
  // the user id and the code) still work once, until replaced.
  it('stores recovery codes salted and slow, and still takes one stored the old way', async () => {
    const a = await signUpAndIn(app, 'seller');
    const { codes } = await enable(a);
    const stored = await testDb.db.query<{ code_hash: string }>(`SELECT code_hash FROM identity.mfa_recovery_codes WHERE user_id = $1`, [a.userId]);
    expect(stored.rows).toHaveLength(10);
    for (const r of stored.rows) expect(r.code_hash).toMatch(/^scrypt\$32768\$8\$3\$/);
    expect(new Set(stored.rows.map((r) => r.code_hash.split('$')[4])).size).toBe(10);

    const legacy = 'ABCDE-FGHJK';
    const digest = createHash('sha256').update(`${a.userId}:ABCDEFGHJK`).digest('hex');
    await testDb.db.query(`INSERT INTO identity.mfa_recovery_codes (user_id, code_hash) VALUES ($1, $2)`, [a.userId, digest]);
    await http().post('/api/v1/auth/mfa/verify').send({ ticket: (await login(a).expect(200)).body.ticket, recovery_code: legacy }).expect(200);
    await http().post('/api/v1/auth/mfa/verify').send({ ticket: (await login(a).expect(200)).body.ticket, recovery_code: legacy }).expect(401);
    await http().post('/api/v1/auth/mfa/verify').send({ ticket: (await login(a).expect(200)).body.ticket, recovery_code: codes[2] }).expect(200);
  });

  it('refuses a code used before (replay)', async () => {
    const a = await signUpAndIn(app, 'seller');
    const { secret } = await enable(a);
    tick();
    const code = codeFor(secret);
    await http().post('/api/v1/auth/mfa/verify').send({ ticket: (await login(a).expect(200)).body.ticket, code }).expect(200);
    await http().post('/api/v1/auth/mfa/verify').send({ ticket: (await login(a).expect(200)).body.ticket, code }).expect(401);
  });

  it('replaces recovery codes with a code from the app; the old ones stop working', async () => {
    const a = await signUpAndIn(app, 'seller');
    const { secret, codes } = await enable(a);
    expect(await audit('mfa.enabled', a.userId)).toBe(1);
    await as(app, a, 'post', 'me/mfa/recovery-codes').send({ code: '000000' }).expect(422);
    tick();
    const fresh = (await as(app, a, 'post', 'me/mfa/recovery-codes').send({ code: codeFor(secret) }).expect(200)).body.recovery_codes as string[];
    expect(fresh).toHaveLength(10);
    expect(fresh).not.toContain(codes[0]);
    await http().post('/api/v1/auth/mfa/verify').send({ ticket: (await login(a).expect(200)).body.ticket, recovery_code: codes[0] }).expect(401);
    await http().post('/api/v1/auth/mfa/verify').send({ ticket: (await login(a).expect(200)).body.ticket, recovery_code: fresh[0] }).expect(200);
  });

  it('turns the authenticator off with a code; sign-in is one step again', async () => {
    const a = await signUpAndIn(app, 'enterprise');
    const { codes } = await enable(a);
    await as(app, a, 'post', 'me/mfa/disable').send({ recovery_code: 'AAAAA-AAAAA' }).expect(422);
    await as(app, a, 'post', 'me/mfa/disable').send({ recovery_code: codes[3] }).expect(204);
    expect((await login(a).expect(200)).body).toHaveProperty('csrf_token');
    expect(await audit('mfa.disabled', a.userId)).toBe(1);
    expect((await as(app, a, 'get', 'me/mfa').expect(200)).body.enabled).toBe(false);
  });

  it('needs the CSRF token for the signed-in routes', async () => {
    const a = await signUpAndIn(app);
    await http().post('/api/v1/me/mfa/setup').set('Cookie', a.cookie).expect(403);
    await http().post('/api/v1/me/mfa/setup').set('Cookie', a.cookie).set(CSRF_HEADER, a.csrf).expect(200);
  });
});

describe('limits (TC-NFR-SEC-03)', () => {
  it('voids the ticket after 5 wrong codes and locks sign-in with a retry delay', async () => {
    const a = await signUpAndIn(app, 'seller');
    await enable(a);
    const ticket = (await login(a).expect(200)).body.ticket as string;
    for (let i = 0; i < 5; i++) expect((await http().post('/api/v1/auth/mfa/verify').send({ ticket, code: '000000' }).expect(401)).body.detail).toBe('The code is wrong.');
    expect((await http().post('/api/v1/auth/mfa/verify').send({ ticket, code: '000000' }).expect(401)).body.detail).toMatch(/expired or had too many wrong codes/);
    const locked = await login(a).expect(429);
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('a signed-in caller cannot guess codes without limit either', async () => {
    const a = await signUpAndIn(app, 'seller');
    await enable(a);
    for (let i = 0; i < 5; i++) await as(app, a, 'post', 'me/mfa/disable').send({ code: '000000' }).expect(422);
    await as(app, a, 'post', 'me/mfa/disable').send({ code: '000000' }).expect(429);
  });
});

describe('storage', () => {
  it('keeps the secret encrypted, bound to the user', async () => {
    const a = await signUpAndIn(app);
    const { secret } = await enable(a);
    const row = (await testDb.db.query<{ secret_cipher: Uint8Array; key_version: number }>(`SELECT secret_cipher, key_version FROM identity.mfa_factors WHERE user_id = $1`, [a.userId])).rows[0];
    expect(row?.key_version).toBe(1);
    expect(Buffer.from(row?.secret_cipher ?? []).includes(fromBase32(secret))).toBe(false);
    const codes = (await testDb.db.query<{ code_hash: string }>(`SELECT code_hash FROM identity.mfa_recovery_codes WHERE user_id = $1`, [a.userId])).rows;
    expect(codes).toHaveLength(10);
    expect(codes.every((c) => /^scrypt\$\d+\$\d+\$\d+\$[\w-]{22}\$[\w-]{43}$/.test(c.code_hash))).toBe(true);
  });
});
