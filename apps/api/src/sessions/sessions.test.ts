import 'reflect-metadata';
import { Controller, Get, type INestApplication, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Member, PublicAuth, SignedIn, Staff } from '../common/access';
import { currentDb } from '../db/database.service';
import { memoryRedis } from '../testing/memory-redis';
import { createTestApp } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';
import { CSRF_HEADER, SESSION_COOKIE, SessionService } from './session.service';

// Server-side sessions (FR-PLT-05, ADR 0007; DB spec 10.1): cookie, CSRF token, idle limit on console
// use, sign out and sign out everywhere, and the caller's roles read from the database (FR-PLT-04).
const ORG = '11111111-1111-4111-8111-111111111111';
const ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BEN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SAM = '55555555-5555-4555-8555-555555555555';
const MINUTE = 60_000;

const whoami = async () =>
  (
    await currentDb().query(
      `SELECT current_user AS role, current_setting('app.user_id', true) AS user_id, current_setting('app.org_id', true) AS org_id`,
    )
  ).rows[0];

@Controller('test')
class ProbeController {
  @Get('me') @SignedIn() me() { return whoami(); }
  @Post('change') @SignedIn() change() { return whoami(); }
  @Get('finance') @Member(['finance']) finance() { return whoami(); }
  @Get('owners') @Member(['owner']) owners() { return whoami(); }
  @Get('staff') @Staff(['admin']) staff() { return whoami(); }
}

// Stands in for sign-in (task 5) to check the cookie the API sets.
@Controller('auth')
class SignInStub {
  constructor(private readonly sessions: SessionService) {}

  @Post('test-sign-in') @PublicAuth()
  async signIn(@Res({ passthrough: true }) res: Response) {
    const created = await this.sessions.create(ALICE);
    this.sessions.setCookie(res, created);
    return { csrf_token: created.csrfToken };
  }
}

let testDb: TestDb;
let app: INestApplication;
const redis = memoryRedis();
const http = () => request(app.getHttpServer());

interface Signed {
  cookie: string;
  csrf: string;
  token: string;
}
const signIn = async (userId: string, secondFactor = false): Promise<Signed> => {
  const created = await app.get(SessionService).create(userId, secondFactor);
  return { cookie: `${SESSION_COOKIE}=${created.token}`, csrf: created.csrfToken, token: created.token };
};
const get = (s: Signed | null, path: string, org?: string) => {
  const req = http().get(`/api/v1/${path}`);
  if (s !== null) req.set('Cookie', s.cookie);
  if (org !== undefined) req.set('X-Organisation-Id', org);
  return req;
};
const post = (s: Signed, path: string, csrf: string | null = s.csrf, body?: object) => {
  const req = http().post(`/api/v1/${path}`).set('Cookie', s.cookie);
  if (csrf !== null) req.set(CSRF_HEADER, csrf);
  return body === undefined ? req : req.send(body);
};
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.db.exec(`
    INSERT INTO identity.users (id, full_name, email) VALUES
      ('${ALICE}', 'Alice Uwase', 'alice@example.test'), ('${BEN}', 'Ben Habimana', 'ben@example.test'),
      ('${SAM}', 'Sam Staff', 'sam@example.test');
    INSERT INTO identity.organisations (id, kind, is_seller, seller_tier, legal_name, verification_status)
      VALUES ('${ORG}', 'business', true, 'starter', 'Kigali Hardware Ltd', 'verified');
    INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES
      ('${ORG}', '${ALICE}', 'owner'), ('${ORG}', '${BEN}', 'buyer'), ('${ORG}', '${BEN}', 'finance');
    INSERT INTO identity.staff_roles (user_id, role) VALUES ('${SAM}', 'admin');
  `);
  app = await createTestApp({ pool: testDb.pool(), redis, sessions: 'cookie', controllers: [ProbeController, SignInStub] });
});

afterAll(async () => {
  await app?.close();
  await testDb?.stop();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('session cookie', () => {
  it('is HttpOnly, Secure, SameSite=Lax and host-only', async () => {
    const res = await http().post('/api/v1/auth/test-sign-in').expect(201);
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(new RegExp(`^${SESSION_COOKIE}=[A-Za-z0-9_-]{43};`));
    expect(cookie).toMatch(/; HttpOnly/);
    expect(cookie).toMatch(/; Secure/);
    expect(cookie).toMatch(/; SameSite=Lax/);
    expect(cookie).toMatch(/; Path=\//);
    expect(cookie).not.toMatch(/Domain=/);
    expect(res.body.csrf_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('signs the caller in as app_user', async () => {
    const alice = await signIn(ALICE);
    expect((await get(alice, 'test/me').expect(200)).body).toEqual({ role: 'app_user', user_id: ALICE, org_id: '' });
  });

  it('treats a missing, unknown or malformed cookie as no session', async () => {
    expect((await get(null, 'test/me').expect(401)).body.code).toBe('unauthenticated');
    await http().get('/api/v1/test/me').set('Cookie', `${SESSION_COOKIE}=nope`).expect(401);
    await http().get('/api/v1/test/me').set('Cookie', `${SESSION_COOKIE}=${'x'.repeat(500)}`).expect(401);
    await http().get('/api/v1/test/me').set('Cookie', 'other=1').expect(401);
  });

  it('keeps only a hash of the token in Redis', async () => {
    const alice = await signIn(ALICE);
    expect(redis.keys().some((k) => k.includes(alice.token))).toBe(false);
    expect(redis.keys().filter((k) => k.startsWith('session:')).length).toBeGreaterThan(0);
  });
});

describe('CSRF token', () => {
  it('is needed on every change, and must be the session\'s own', async () => {
    const alice = await signIn(ALICE);
    const other = await signIn(ALICE);
    expect((await post(alice, 'test/change', null).expect(403)).body.code).toBe('forbidden');
    await post(alice, 'test/change', 'wrong').expect(403);
    await post(alice, 'test/change', other.csrf).expect(403);
    await post(alice, 'test/change').expect(201);
  });

  it('is not needed to read', async () => {
    await get(await signIn(ALICE), 'test/me').expect(200);
  });
});

describe('roles from the database (FR-PLT-04)', () => {
  it('lets a user with two roles in one organisation use either', async () => {
    const ben = await signIn(BEN);
    expect((await get(ben, 'test/finance', ORG).expect(200)).body).toEqual({ role: 'app_user', user_id: BEN, org_id: ORG });
    expect((await get(ben, 'test/owners', ORG).expect(403)).body.code).toBe('forbidden');
    await get(await signIn(ALICE), 'test/owners', ORG).expect(200);
  });

  it('applies a removed membership on the next request', async () => {
    const ben = await signIn(BEN);
    await get(ben, 'test/finance', ORG).expect(200);
    await testDb.db.query(`UPDATE identity.memberships SET status = 'removed' WHERE user_id = $1 AND role = 'finance'`, [BEN]);
    await get(ben, 'test/finance', ORG).expect(403);
    await testDb.db.query(`UPDATE identity.memberships SET status = 'active' WHERE user_id = $1 AND role = 'finance'`, [BEN]);
  });

  it('ends every session of a suspended user', async () => {
    const one = await signIn(BEN);
    const two = await signIn(BEN);
    await testDb.db.query(`UPDATE identity.users SET status = 'suspended', suspended_at = now(), suspended_by = $1, suspension_reason = 'test' WHERE id = $1`, [BEN]);
    await get(one, 'test/me').expect(401);
    await testDb.db.query(`UPDATE identity.users SET status = 'active', suspended_at = NULL, suspended_by = NULL, suspension_reason = NULL WHERE id = $1`, [BEN]);
    await get(two, 'test/me').expect(401);
  });

  it('runs staff routes as app_service for staff only', async () => {
    expect((await get(await signIn(SAM, true), 'test/staff').expect(200)).body.role).toBe('app_service');
    await get(await signIn(ALICE, true), 'test/staff').expect(403);
  });

  it('refuses an admin whose session did not pass a second factor (NFR-SEC-03)', async () => {
    const res = await get(await signIn(SAM), 'test/staff').expect(403);
    expect(res.body.detail).toMatch(/authenticator/);
  });
});

describe('sign out (FR-PLT-05)', () => {
  it('ends this session only and clears the cookie', async () => {
    const phone = await signIn(ALICE);
    const laptop = await signIn(ALICE);
    const res = await post(phone, 'auth/logout').expect(204);
    expect(String(res.headers['set-cookie'])).toMatch(new RegExp(`^${SESSION_COOKIE}=;.*Expires=Thu, 01 Jan 1970`));
    await get(phone, 'test/me').expect(401);
    await get(laptop, 'test/me').expect(200);
  });

  it('ends every session with everywhere: true', async () => {
    const phone = await signIn(ALICE);
    const laptop = await signIn(ALICE);
    const ben = await signIn(BEN);
    await post(phone, 'auth/logout', phone.csrf, { everywhere: true }).expect(204);
    await get(phone, 'test/me').expect(401);
    await get(laptop, 'test/me').expect(401);
    await get(ben, 'test/me').expect(200);
  });

  it('needs a session and its CSRF token', async () => {
    await http().post('/api/v1/auth/logout').expect(401);
    const alice = await signIn(ALICE);
    await post(alice, 'auth/logout', null).expect(403);
    await get(alice, 'test/me').expect(200);
    await post(alice, 'auth/logout', alice.csrf, { everywhere: 'yes' }).expect(422);
  });
});

describe('expiry (FR-PLT-05, ADR 0007)', () => {
  it('ends a console session after 30 idle minutes, on any route', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const alice = await signIn(ALICE);
    await get(alice, 'test/owners', ORG).expect(200);
    later(29 * MINUTE);
    await get(alice, 'test/me').expect(200);
    later(29 * MINUTE);
    await get(alice, 'test/owners', ORG).expect(200);
    later(31 * MINUTE);
    await get(alice, 'test/me').expect(401);
    await get(alice, 'test/owners', ORG).expect(401);
  });

  it('counts staff routes as console use', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const sam = await signIn(SAM, true);
    await get(sam, 'test/staff').expect(200);
    later(31 * MINUTE);
    await get(sam, 'test/staff').expect(401);
  });

  it('leaves a shopping session alone when idle, until its 30-day lifetime', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const alice = await signIn(ALICE);
    later(6 * 60 * MINUTE);
    await get(alice, 'test/me').expect(200);
    later(30 * 24 * 60 * MINUTE);
    await get(alice, 'test/me').expect(401);
  });

  it('does not count a refused request as activity', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const alice = await signIn(ALICE);
    await get(alice, 'test/owners', ORG).expect(200);
    later(20 * MINUTE);
    await get(alice, 'test/staff').expect(403);
    later(11 * MINUTE);
    await get(alice, 'test/me').expect(401);
  });
});
