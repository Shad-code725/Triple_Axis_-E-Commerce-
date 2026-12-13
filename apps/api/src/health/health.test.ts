import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { memoryRedis } from '../testing/memory-redis';
import { createTestApp } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';

describe('health routes', () => {
  let testDb: TestDb;
  let app: INestApplication;

  beforeAll(async () => {
    testDb = await startTestDb();
    app = await createTestApp({ pool: testDb.pool() });
  });

  afterAll(async () => {
    await app.close();
    await testDb.stop();
  });

  it('serves liveness and readiness outside the version prefix', async () => {
    await request(app.getHttpServer()).get('/healthz').expect(200, { status: 'ok' });
    await request(app.getHttpServer()).get('/readyz').expect(200, { status: 'ok' });
  });

  it('does not serve health under /api/v1', async () => {
    await request(app.getHttpServer()).get('/api/v1/healthz').expect(404);
  });

  it('reports not ready when the database cannot be reached', async () => {
    const down = await createTestApp({ pool: new Pool({ connectionString: 'postgres://postgres@127.0.0.1:1/none', connectionTimeoutMillis: 500 }) });
    try {
      await request(down.getHttpServer()).get('/readyz').expect(503, { status: 'unavailable' });
      await request(down.getHttpServer()).get('/healthz').expect(200);
    } finally {
      await down.close();
    }
  });

  it('reports not ready when Redis cannot be reached', async () => {
    const downRedis = { ...memoryRedis(), ping: () => Promise.reject(new Error('The client is closed')) };
    const down = await createTestApp({ pool: testDb.pool(), redis: downRedis });
    try {
      await request(down.getHttpServer()).get('/readyz').expect(503, { status: 'unavailable' });
      await request(down.getHttpServer()).get('/healthz').expect(200);
    } finally {
      await down.close();
    }
  });
});
