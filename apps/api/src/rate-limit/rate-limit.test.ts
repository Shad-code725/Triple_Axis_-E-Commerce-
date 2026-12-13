import 'reflect-metadata';
import { Controller, Get, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Public } from '../common/access';
import { NoTransaction } from '../db/transaction.interceptor';
import { SESSION_COOKIE } from '../sessions/session.service';
import { createTestApp } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';
import { RateLimit } from './rate-limit';

// Per-IP and per-session buckets with RateLimit-* headers and Retry-After on 429 (DB spec 10.1, NFR-SEC-03).
@Controller('test')
@Public()
@NoTransaction()
class LimitedController {
  @Get('open') open() { return { ok: true }; }
  @Get('login-like') @RateLimit('auth') loginLike() { return { ok: true }; }
}

let testDb: TestDb;
const apps: INestApplication[] = [];
const make = async (env: Record<string, string> = {}) => {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try {
    const app = await createTestApp({ pool: testDb.pool(), controllers: [LimitedController], rateLimits: { default: 5, auth: 2 } });
    apps.push(app);
    return () => request(app.getHttpServer());
  } finally {
    process.env = saved;
  }
};

beforeAll(async () => {
  testDb = await startTestDb();
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
});

afterAll(async () => {
  await testDb?.stop();
});

describe('rate limits', () => {
  it('reports the bucket on every response', async () => {
    const http = await make();
    const res = await http().get('/api/v1/test/open').expect(200);
    expect(res.headers['ratelimit-limit']).toBe('5');
    expect(res.headers['ratelimit-remaining']).toBe('4');
    expect(Number(res.headers['ratelimit-reset'])).toBeGreaterThan(55);
  });

  it('answers 429 rate_limited with Retry-After once the bucket is spent', async () => {
    const http = await make();
    for (let i = 0; i < 5; i += 1) await http().get('/api/v1/test/open').expect(200);
    const res = await http().get('/api/v1/test/open').expect(429);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.body.code).toBe('rate_limited');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(55);
    expect(res.headers['ratelimit-remaining']).toBe('0');
  });

  it('keeps auth routes on a tighter bucket of their own', async () => {
    const http = await make();
    await http().get('/api/v1/test/login-like').expect(200);
    const res = await http().get('/api/v1/test/login-like').expect(200);
    expect(res.headers['ratelimit-limit']).toBe('2');
    await http().get('/api/v1/test/login-like').expect(429);
    await http().get('/api/v1/test/open').expect(200);
  });

  it('ignores X-Forwarded-For unless a proxy is trusted', async () => {
    const http = await make();
    for (let i = 0; i < 2; i += 1) await http().get('/api/v1/test/login-like').set('X-Forwarded-For', `10.0.0.${i}`).expect(200);
    await http().get('/api/v1/test/login-like').set('X-Forwarded-For', '10.0.0.9').expect(429);
  });

  it('buckets by client address behind a trusted proxy, and by session across addresses', async () => {
    const http = await make({ TRUST_PROXY_HOPS: '1' });
    for (let i = 0; i < 2; i += 1) await http().get('/api/v1/test/login-like').set('X-Forwarded-For', '10.0.0.1').expect(200);
    await http().get('/api/v1/test/login-like').set('X-Forwarded-For', '10.0.0.1').expect(429);
    await http().get('/api/v1/test/login-like').set('X-Forwarded-For', '10.0.0.2').expect(200);

    const cookie = `${SESSION_COOKIE}=same-session`;
    await http().get('/api/v1/test/login-like').set('X-Forwarded-For', '10.0.1.1').set('Cookie', cookie).expect(200);
    await http().get('/api/v1/test/login-like').set('X-Forwarded-For', '10.0.1.2').set('Cookie', cookie).expect(200);
    await http().get('/api/v1/test/login-like').set('X-Forwarded-For', '10.0.1.3').set('Cookie', cookie).expect(429);
  });

  it('never limits the health probes', async () => {
    const http = await make();
    for (let i = 0; i < 8; i += 1) await http().get('/healthz').expect(200);
  });
});
