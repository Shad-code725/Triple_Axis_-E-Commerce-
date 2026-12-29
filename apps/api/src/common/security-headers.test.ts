import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';
import { SECURITY_HEADERS } from './security-headers.middleware';

// Sprint 5 task 3 (ASVS V3.4.1, V3.4.3 to V3.4.6, V14.2.2, V14.3.2): every answer, errors included,
// carries the headers and no framework banner.
describe('security headers on API responses', () => {
  let testDb: TestDb;
  let app: INestApplication;

  beforeAll(async () => {
    testDb = await startTestDb();
    app = await createTestApp({ pool: testDb.pool() });
  });

  afterAll(async () => {
    await app?.close();
    await testDb?.stop();
  });

  const expectHeaders = (res: request.Response) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) expect(res.headers[name.toLowerCase()], name).toBe(value);
    expect(res.headers['x-powered-by']).toBeUndefined();
  };

  it('on a public read, a missing route, a refusal and a broken body', async () => {
    const http = () => request(app.getHttpServer());
    expectHeaders(await http().get('/api/v1/catalog/categories').expect(200));
    expectHeaders(await http().get('/api/v1/no-such-route').expect(404));
    expectHeaders(await http().get('/api/v1/me').expect(401));
    expectHeaders(await http().post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{bad').expect(422));
    expectHeaders(await http().get('/healthz').expect(200));
  });

  it('keeps the policy strict: nothing runs, nothing frames an answer', () => {
    const csp = SECURITY_HEADERS['Content-Security-Policy'] ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(SECURITY_HEADERS['Strict-Transport-Security']).toMatch(/max-age=(\d+); includeSubDomains/);
    expect(Number(/max-age=(\d+)/.exec(SECURITY_HEADERS['Strict-Transport-Security'] ?? '')?.[1])).toBeGreaterThanOrEqual(31_536_000);
  });
});
