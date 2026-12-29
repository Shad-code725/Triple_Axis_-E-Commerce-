import 'reflect-metadata';
import { Controller, Get, type INestApplication } from '@nestjs/common';
import { randomBytes, scrypt } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SignedIn } from '../common/access';
import { currentDb } from '../db/database.service';
import { DevMessageSender, MESSAGE_SENDER } from '../messages/message-sender';
import { CSRF_HEADER } from '../sessions/session.service';
import { createTestApp } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';

// Sign-in (DB spec 11.1, NFR-SEC-03) and password reset by one-time code (FR-PLT-03, TC-PLT-03). ADR 0007.
@Controller('test')
class WhoAmI {
  @Get('me') @SignedIn()
  async me() {
    return (await currentDb().query(`SELECT current_setting('app.user_id', true) AS user_id`)).rows[0];
  }
}

let testDb: TestDb;
let app: INestApplication;
let sender: DevMessageSender;
const http = () => request(app.getHttpServer());
const PASSWORD = 'first password here';

let n = 0;
const fields = (res: request.Response) => (res.body.errors as Array<{ field: string; code: string }>).map((e) => `${e.field}:${e.code}`);
const signUp = async (extra: Record<string, unknown> = {}) => {
  n += 1;
  const phone = `+25072${String(1_000_000 + n).slice(1)}0`;
  const email = `person${n}@example.test`;
  const res = await http()
    .post('/api/v1/auth/register')
    .send({ account_type: 'shopper', full_name: 'Jean Bosco', phone, email, password: PASSWORD, terms_version: 'draft', privacy_version: 'draft', age_18: true, ...extra })
    .expect(201);
  return { id: res.body.user_id as string, phone, email };
};
const login = (body: Record<string, unknown>, cookie?: string, csrf?: string) => {
  const req = http().post('/api/v1/auth/login').send(body);
  if (cookie !== undefined) req.set('Cookie', cookie);
  if (csrf !== undefined) req.set(CSRF_HEADER, csrf);
  return req;
};
const cookieOf = (res: request.Response) => String(res.headers['set-cookie']).split(';')[0] ?? '';
const me = (cookie: string) => http().get('/api/v1/test/me').set('Cookie', cookie);
const codeFor = (to: string) => sender.sent.filter((m) => m.to === to).at(-1)?.params.code ?? '';
const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

beforeAll(async () => {
  testDb = await startTestDb();
  app = await createTestApp({ pool: testDb.pool(), sessions: 'cookie', rateLimits: { auth: 10_000 }, controllers: [WhoAmI] });
  sender = app.get<DevMessageSender>(MESSAGE_SENDER);
});

afterAll(async () => {
  await app?.close();
  await testDb?.stop();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('sign-in', () => {
  it('starts a session by phone or by email, however they are written', async () => {
    const u = await signUp();
    for (const body of [{ phone: u.phone }, { phone: `0${u.phone.slice(4)}` }, { email: u.email }, { email: u.email.toUpperCase() }]) {
      const res = await login({ ...body, password: PASSWORD }).expect(200);
      expect(res.body.user_id).toBe(u.id);
      expect(res.body.csrf_token).toMatch(/^[\w-]{43}$/);
      expect(Date.parse(res.body.expires_at)).toBeGreaterThan(Date.now() + 29 * 24 * 3600_000);
      expect(String(res.headers['set-cookie'])).toMatch(/HttpOnly; Secure; SameSite=Lax/);
      expect((await me(cookieOf(res)).expect(200)).body.user_id).toBe(u.id);
    }
  });

  // G2 (ASVS V11.4.2): a hash made at the old cost is replaced at the next right password, and the
  // profile's updated_at (its ETag) does not move.
  it('upgrades a password hash made at an older cost', async () => {
    const u = await signUp();
    const old = await new Promise<string>((resolve, reject) => {
      const salt = randomBytes(16);
      scrypt(PASSWORD, salt, 32, { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, key) =>
        e === null ? resolve(['scrypt', 32_768, 8, 1, salt.toString('base64url'), key.toString('base64url')].join('$')) : reject(e));
    });
    const before = await testDb.pool().query<{ updated_at: Date }>(
      `UPDATE identity.users SET password_hash = $2 WHERE id = $1 RETURNING updated_at`, [u.id, old]);
    await login({ phone: u.phone, password: 'not the password' }).expect(401);
    const unchanged = await testDb.pool().query<{ password_hash: string }>(`SELECT password_hash FROM identity.users WHERE id = $1`, [u.id]);
    expect(unchanged.rows[0]?.password_hash).toBe(old);
    await login({ phone: u.phone, password: PASSWORD }).expect(200);
    const after = await testDb.pool().query<{ password_hash: string; updated_at: Date }>(
      `SELECT password_hash, updated_at FROM identity.users WHERE id = $1`, [u.id]);
    expect(after.rows[0]?.password_hash).toMatch(/^scrypt\$32768\$8\$3\$/);
    expect(after.rows[0]?.updated_at).toEqual(before.rows[0]?.updated_at);
    await login({ phone: u.phone, password: PASSWORD }).expect(200);
  });

  it('gives the CSRF token that the session\'s changes need', async () => {
    const u = await signUp();
    const res = await login({ phone: u.phone, password: PASSWORD }).expect(200);
    await http().post('/api/v1/auth/logout').set('Cookie', cookieOf(res)).expect(403);
    await http().post('/api/v1/auth/logout').set('Cookie', cookieOf(res)).set(CSRF_HEADER, res.body.csrf_token).expect(204);
  });

  it('answers a wrong password, an unknown account and a suspended account the same way', async () => {
    const u = await signUp();
    const wrongPassword = await login({ phone: u.phone, password: 'not the password' }).expect(401);
    const unknown = await login({ phone: '+250789999990', password: PASSWORD }).expect(401);
    await testDb.db.query(`UPDATE identity.users SET status = 'suspended', suspended_at = now(), suspended_by = $1, suspension_reason = 'test' WHERE id = $1`, [u.id]);
    const suspended = await login({ phone: u.phone, password: PASSWORD }).expect(401);
    for (const res of [wrongPassword, unknown, suspended]) {
      expect(res.body.code).toBe('unauthenticated');
      expect(res.body.detail).toBe('The phone, email or password is wrong.');
      expect(res.headers['set-cookie']).toBeUndefined();
    }
  });

  it('locks the account for fifteen minutes after five wrong passwords (NFR-SEC-03)', async () => {
    const u = await signUp();
    vi.useFakeTimers({ toFake: ['Date'] });
    for (let i = 0; i < 5; i += 1) await login({ phone: u.phone, password: 'wrong guess' }).expect(401);
    const locked = await login({ email: u.email, password: PASSWORD }).expect(429);
    expect(locked.body.code).toBe('rate_limited');
    expect(Number(locked.headers['retry-after'])).toBe(900);
    vi.setSystemTime(Date.now() + 15 * 60_000 + 1);
    await login({ phone: u.phone, password: PASSWORD }).expect(200);
  });

  it('ends a session already on the request', async () => {
    const u = await signUp();
    const first = await login({ phone: u.phone, password: PASSWORD }).expect(200);
    const second = await login({ phone: u.phone, password: PASSWORD }, cookieOf(first), first.body.csrf_token).expect(200);
    await me(cookieOf(first)).expect(401);
    await me(cookieOf(second)).expect(200);
  });

  it('takes exactly one of phone or email', async () => {
    const u = await signUp();
    expect(fields(await login({ phone: u.phone, email: u.email, password: PASSWORD }).expect(422))).toEqual(['phone:custom']);
    expect(fields(await login({ password: PASSWORD }).expect(422))).toEqual(['phone:custom']);
    expect(fields(await login({ phone: '+254712345678', password: PASSWORD }).expect(422))).toEqual(['phone:custom']);
  });
});

describe('password reset (TC-PLT-03)', () => {
  const requestReset = (body: Record<string, unknown>) => http().post('/api/v1/auth/password/reset-request').send(body);
  const reset = (body: Record<string, unknown>) => http().post('/api/v1/auth/password/reset').send(body);
  const NEW = 'second password here';

  it('sets the new password, stops the old one, and refuses the code again', async () => {
    const u = await signUp();
    await requestReset({ phone: u.phone }).expect(202);
    expect(sender.sent.at(-1)).toMatchObject({ channel: 'sms', to: u.phone, template: 'otp_reset_password' });
    const code = codeFor(u.phone);
    await reset({ phone: u.phone, code, new_password: NEW }).expect(204);
    await login({ phone: u.phone, password: PASSWORD }).expect(401);
    await login({ phone: u.phone, password: NEW }).expect(200);
    expect(fields(await reset({ phone: u.phone, code, new_password: 'third password here' }).expect(422))).toEqual(['code:invalid_code']);
    await login({ phone: u.phone, password: NEW }).expect(200);
  });

  it('works by email too', async () => {
    const u = await signUp();
    await requestReset({ email: u.email.toUpperCase() }).expect(202);
    expect(sender.sent.at(-1)).toMatchObject({ channel: 'email', to: u.email, template: 'otp_reset_password' });
    await reset({ email: u.email, code: codeFor(u.email), new_password: NEW }).expect(204);
    await login({ email: u.email, password: NEW }).expect(200);
  });

  it('signs the account out everywhere', async () => {
    const u = await signUp();
    const before = await login({ phone: u.phone, password: PASSWORD }).expect(200);
    await requestReset({ phone: u.phone }).expect(202);
    await reset({ phone: u.phone, code: codeFor(u.phone), new_password: NEW }).expect(204);
    await me(cookieOf(before)).expect(401);
  });

  it('refuses a wrong or expired code and keeps the old password', async () => {
    const u = await signUp();
    vi.useFakeTimers({ toFake: ['Date'] });
    await requestReset({ phone: u.phone }).expect(202);
    const code = codeFor(u.phone);
    expect(fields(await reset({ phone: u.phone, code: wrong(code), new_password: NEW }).expect(422))).toEqual(['code:invalid_code']);
    vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
    await reset({ phone: u.phone, code, new_password: NEW }).expect(422);
    await login({ phone: u.phone, password: PASSWORD }).expect(200);
  });

  it('does not take a phone verification code', async () => {
    const u = await signUp();
    await http().post('/api/v1/auth/otp/request').send({ phone: u.phone }).expect(202);
    await reset({ phone: u.phone, code: codeFor(u.phone), new_password: NEW }).expect(422);
  });

  it('lifts a lockout', async () => {
    const u = await signUp();
    for (let i = 0; i < 5; i += 1) await login({ phone: u.phone, password: 'wrong guess' }).expect(401);
    await login({ phone: u.phone, password: PASSWORD }).expect(429);
    await requestReset({ phone: u.phone }).expect(202);
    await reset({ phone: u.phone, code: codeFor(u.phone), new_password: NEW }).expect(204);
    await login({ phone: u.phone, password: NEW }).expect(200);
  });

  it('answers 202 for an unknown account without sending, and still counts the limit', async () => {
    const sent = sender.sent.length;
    await requestReset({ email: 'nobody@example.test' }).expect(202);
    expect(sender.sent.length).toBe(sent);
    await requestReset({ email: 'nobody@example.test' }).expect(429);
    await reset({ email: 'nobody@example.test', code: '123456', new_password: NEW }).expect(422);
  });

  it('needs a new password of the usual length', async () => {
    const u = await signUp();
    await requestReset({ phone: u.phone }).expect(202);
    expect(fields(await reset({ phone: u.phone, code: codeFor(u.phone), new_password: 'short' }).expect(422))).toEqual(['new_password:too_small']);
    await reset({ phone: u.phone, code: codeFor(u.phone), new_password: NEW }).expect(204);
  });
});
