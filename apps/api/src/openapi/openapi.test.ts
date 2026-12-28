import 'reflect-metadata';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import SwaggerParser from '@apidevtools/swagger-parser';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type AppRoute, appRoutes } from '../testing/app-routes';
import { createTestApp } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';

// TC-INT-13 (FR-INT-13; DB spec 10: "The build fails if a route is missing from it"). The served document
// validates as OpenAPI 3.1, holds exactly the routes the app serves with the access rule each declares,
// and every one of them is in the endpoint catalogue (docs/api/endpoints.json and additions.json, as for
// the route matrix, TC-PLT-04). docs/api/openapi.json is the committed copy: a route added, removed or
// changed without regenerating it fails here, so the change shows in review.
// Regenerate with: pnpm --filter @mercado-atlas/api openapi
const DOCS = join(__dirname, '..', '..', '..', '..', 'docs', 'api');
const COMMITTED = join(DOCS, 'openapi.json');
const shape = (path: string) => path.replace(/\{[^}]+\}|:[A-Za-z_]+/g, '{}');
const catalogue = ['endpoints.json', 'additions.json'].flatMap((f) =>
  (JSON.parse(readFileSync(join(DOCS, f), 'utf8')) as { routes: Array<{ method: string; path: string }> }).routes.flatMap((r) =>
    r.path.split(' and ').map((path) => `${r.method} ${shape(path.replace(/^\/api\/v1(?=\/)/, ''))}`),
  ),
);

type Operation = { operationId: string; 'x-access': unknown; parameters?: Array<{ name: string; in: string }>; requestBody?: unknown; responses: Record<string, unknown> };
type Doc = { openapi: string; paths: Record<string, Record<string, Operation>> };
const operations = (doc: Doc) =>
  Object.entries(doc.paths).flatMap(([path, item]) =>
    Object.entries(item)
      .filter(([k]) => k !== 'servers')
      .map(([method, op]) => ({ key: `${method.toUpperCase()} ${shape(path)}`, path, method, op })),
  );

let testDb: TestDb;
let app: INestApplication;
let doc: Doc;
let routes: AppRoute[];

beforeAll(async () => {
  testDb = await startTestDb();
  app = await createTestApp({ pool: testDb.pool() });
  routes = appRoutes(app);
  doc = (await request(app.getHttpServer()).get('/api/v1/openapi.json').expect(200).expect('Content-Type', /application\/json/)).body as Doc;
  if (process.env.UPDATE_OPENAPI === '1') writeFileSync(COMMITTED, `${JSON.stringify(doc, null, 2)}\n`);
});

afterAll(async () => {
  await app?.close();
  await testDb?.stop();
});

describe('the OpenAPI document (TC-INT-13)', () => {
  it('is served publicly and validates as OpenAPI 3.1', async () => {
    expect(doc.openapi).toBe('3.1.0');
    await expect(SwaggerParser.validate(structuredClone(doc) as never)).resolves.toBeDefined();
  });

  it('holds exactly the routes the app serves, each with its access rule', () => {
    const served = routes.map((r) => `${r.method} ${shape(r.path)}`).sort();
    expect(operations(doc).map((o) => o.key).sort()).toEqual(served);
    for (const r of routes) {
      const op = operations(doc).find((o) => o.key === `${r.method} ${shape(r.path)}`)?.op;
      expect(op?.operationId, r.name).toBe(r.name);
      expect(op?.['x-access'], r.name).toEqual(r.rule);
    }
  });

  it('lists only routes in the endpoint catalogue', () => {
    expect(operations(doc).map((o) => o.key).filter((k) => !catalogue.includes(k))).toEqual([]);
  });

  it('describes what the conventions require', () => {
    const op = (key: string) => operations(doc).find((o) => o.key === key)?.op;
    const names = (o: Operation | undefined) => (o?.parameters ?? []).map((p) => `${p.in}:${p.name}`);
    // A member route needs the organisation header; a session's unsafe request its CSRF token.
    expect(names(op('POST /seller/products'))).toEqual(expect.arrayContaining(['header:X-Organisation-Id', 'header:X-CSRF-Token']));
    expect(op('POST /seller/products')?.requestBody).toBeDefined();
    // PATCH needs If-Match (ADR 0004) and a path parameter can be not found.
    expect(names(op('PATCH /seller/products/{}'))).toEqual(expect.arrayContaining(['path:id', 'header:If-Match']));
    expect(Object.keys(op('PATCH /seller/products/{}')?.responses ?? {})).toEqual(expect.arrayContaining(['404', '412', '422']));
    // A list has its cursor, limit and filters.
    expect(names(op('GET /seller/products'))).toEqual(expect.arrayContaining(['query:limit', 'query:cursor', 'query:status']));
    // Liveness is outside the version prefix.
    expect(Object.keys(doc.paths)).toEqual(expect.arrayContaining(['/healthz', '/readyz', '/openapi.json']));
  });

  it('matches the committed copy, docs/api/openapi.json', () => {
    const committed = JSON.parse(readFileSync(COMMITTED, 'utf8')) as unknown;
    expect(doc, 'the routes changed: run pnpm --filter @mercado-atlas/api openapi and commit docs/api/openapi.json').toEqual(committed);
  });
});
