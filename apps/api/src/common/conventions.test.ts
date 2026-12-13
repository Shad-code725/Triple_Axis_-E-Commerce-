import 'reflect-metadata';
import { Body, Controller, Get, type INestApplication, Post, Query } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { currentDb } from '../db/database.service';
import { createTestApp, TEST_USER_HEADER } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';
import { Member, Public, PublicAuth, SignedIn, Staff } from './access';
import { ApiError } from './errors';
import { Idempotent } from './idempotency';
import { parseListQuery } from './pagination';
import type { Principal } from './session';
import { ZodBodyPipe } from './validation';

// ADR 0004 end to end: request IDs, problem bodies, access rules, the per-request transaction and
// idempotency, against the real migrations (DB spec 10.1, 10.2; Architecture 5.1).
const SELLER_ORG = '11111111-1111-4111-8111-111111111111';
const BUYER_ORG = '22222222-2222-4222-8222-222222222222';
const ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SAM = '55555555-5555-4555-8555-555555555555';

const principals: Record<string, Principal> = {
  alice: {
    userId: ALICE,
    memberships: [
      { orgId: SELLER_ORG, role: 'owner', orgVerified: true, orgIsSeller: true },
      { orgId: BUYER_ORG, role: 'buyer', orgVerified: false, orgIsSeller: false },
    ],
    staffRoles: [],
  },
  sam: { userId: SAM, memberships: [], staffRoles: ['admin'], secondFactor: true },
};

const settings = async () =>
  (
    await currentDb().query(
      `SELECT current_user AS role, current_setting('app.org_id', true) AS org_id,
              current_setting('app.user_id', true) AS user_id, current_setting('app.request_id', true) AS request_id`,
    )
  ).rows[0];

let orders = 0;
let failuresLeft = 0;

@Controller('test')
class ConventionsController {
  @Get('public') @Public() publicRoute() { return settings(); }
  @Get('auth-elsewhere') @PublicAuth() authElsewhere() { return settings(); }
  @Get('unruled') unruled() { return { leaked: true }; }
  @Get('signed-in') @SignedIn() signedIn() { return settings(); }
  @Get('owners') @Member(['owner']) owners() { return settings(); }
  @Get('sellers') @Member(['buyer', 'owner'], { seller: true }) sellers() { return settings(); }
  @Get('verified-buyers') @Member(['buyer'], { verified: true }) verifiedBuyers() { return settings(); }
  @Get('staff') @Staff(['admin', 'support_agent']) staff() { return settings(); }

  @Get('list') @Public()
  list(@Query() query: Record<string, unknown>) {
    return parseListQuery(query, { filters: ['status'], sorts: ['created_at'] });
  }

  @Post('echo') @Public()
  echo(@Body(new ZodBodyPipe(z.object({ quantity: z.number().int().positive(), lines: z.array(z.object({ sku: z.string() })) }))) body: unknown) {
    return body;
  }

  @Post('guard') @Public()
  async guard() {
    await currentDb().query(`DO $$ BEGIN RAISE EXCEPTION 'insufficient stock for variant 42'; END $$`);
  }

  @Post('boom') @Public() boom() { throw new Error('connection string postgres://secret'); }

  @Post('rls') @Public()
  async rls() {
    await currentDb().query(`INSERT INTO identity.users (full_name, email) VALUES ('x', 'x@example.test')`);
  }

  @Post('rename-then-fail') @SignedIn()
  async renameThenFail() {
    await currentDb().query(`UPDATE identity.users SET full_name = 'Changed' WHERE id = $1`, [ALICE]);
    throw new ApiError('illegal_transition');
  }

  @Post('orders') @SignedIn() @Idempotent()
  placeOrder(@Body() body: unknown) {
    orders += 1;
    return { order: orders, body };
  }

  @Post('flaky') @SignedIn() @Idempotent()
  flaky() {
    if (failuresLeft > 0) {
      failuresLeft -= 1;
      throw new ApiError('payment_in_progress');
    }
    orders += 1;
    return { order: orders };
  }
}

@Controller('auth')
class AuthLikeController {
  @Get('probe') @PublicAuth() probe() { return settings(); }
}

let testDb: TestDb;
let app: INestApplication;
const http = () => request(app.getHttpServer());
const uuid = () => crypto.randomUUID();

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.db.exec(`
    INSERT INTO identity.users (id, full_name, email) VALUES
      ('${ALICE}', 'Alice Uwase', 'alice@example.test'), ('${SAM}', 'Sam Staff', 'sam@example.test');
    INSERT INTO identity.organisations (id, kind, is_seller, seller_tier, legal_name, verification_status) VALUES
      ('${SELLER_ORG}', 'business', true, 'starter', 'Kigali Hardware Ltd', 'verified'),
      ('${BUYER_ORG}', 'business', false, NULL, 'Nyamirambo Shop', 'unverified');
  `);
  app = await createTestApp({ pool: testDb.pool(), principals, controllers: [ConventionsController, AuthLikeController] });
});

afterAll(async () => {
  await app?.close();
  await testDb?.stop();
});

beforeEach(() => {
  orders = 0;
  failuresLeft = 0;
});

describe('request IDs', () => {
  it('keeps an incoming uuid and returns it in the header and the transaction', async () => {
    const id = uuid();
    const res = await http().get('/api/v1/test/public').set('X-Request-Id', id).expect(200);
    expect(res.headers['x-request-id']).toBe(id);
    expect(res.body.request_id).toBe(id);
  });

  it('replaces anything that is not a uuid', async () => {
    const res = await http().get('/api/v1/test/public').set('X-Request-Id', 'abc; drop table').expect(200);
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.headers['x-request-id']).not.toBe('abc; drop table');
  });
});

describe('problem bodies', () => {
  it('answers an unknown route with not_found as application/problem+json', async () => {
    const res = await http().get('/api/v1/nowhere').expect(404);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body).toMatchObject({ type: '/problems/not_found', status: 404, code: 'not_found', request_id: res.headers['x-request-id'] });
  });

  it('answers malformed JSON with validation_failed and keeps the request ID', async () => {
    const res = await http().post('/api/v1/test/echo').set('Content-Type', 'application/json').send('{"quantity":').expect(422);
    expect(res.body).toMatchObject({ code: 'validation_failed', request_id: res.headers['x-request-id'] });
  });

  it('lists each invalid body field', async () => {
    const res = await http().post('/api/v1/test/echo').send({ quantity: 0, lines: [{ sku: 7 }] }).expect(422);
    expect(res.body.errors.map((e: { field: string }) => e.field)).toEqual(['quantity', 'lines.0.sku']);
  });

  it('answers a bad query string with 400 invalid_query naming each parameter', async () => {
    const res = await http().get('/api/v1/test/list?limit=500&colour=red').expect(400);
    expect(res.body.code).toBe('invalid_query');
    expect(res.body.errors.map((e: { field: string }) => e.field)).toEqual(['limit', 'colour']);
    await http().get('/api/v1/test/list?limit=10&status=paid&sort=-created_at').expect(200);
  });

  it('translates a schema guard message and never shows it', async () => {
    const res = await http().post('/api/v1/test/guard').expect(409);
    expect(res.body.code).toBe('stock_insufficient');
    expect(JSON.stringify(res.body)).not.toContain('variant 42');
  });

  it('hides unexpected errors behind internal_error', async () => {
    const res = await http().post('/api/v1/test/boom').expect(500);
    expect(res.body.code).toBe('internal_error');
    expect(JSON.stringify(res.body)).not.toContain('secret');
  });

  it('maps a write refused by the database to forbidden', async () => {
    const res = await http().post('/api/v1/test/rls').expect(403);
    expect(res.body.code).toBe('forbidden');
  });
});

describe('access rules', () => {
  const as = (who: string | null, path: string, org?: string) => {
    const req = http().get(`/api/v1/test/${path}`);
    if (who !== null) req.set(TEST_USER_HEADER, who);
    if (org !== undefined) req.set('X-Organisation-Id', org);
    return req;
  };

  it('fails closed on a route with no rule', async () => {
    const res = await as('alice', 'unruled').expect(403);
    expect(res.body.code).toBe('forbidden');
    expect(res.body).not.toHaveProperty('leaked');
  });

  it('runs public routes as app_public for anonymous callers and app_user for signed-in ones', async () => {
    expect((await as(null, 'public').expect(200)).body).toMatchObject({ role: 'app_public', org_id: '', user_id: '' });
    expect((await as('alice', 'public').expect(200)).body).toMatchObject({ role: 'app_user', user_id: ALICE });
  });

  it('needs a session on signed-in routes', async () => {
    expect((await as(null, 'signed-in').expect(401)).body.code).toBe('unauthenticated');
    expect((await as('alice', 'signed-in').expect(200)).body).toMatchObject({ role: 'app_user', user_id: ALICE, org_id: '' });
  });

  it('needs X-Organisation-Id naming an active membership on member routes', async () => {
    expect((await as(null, 'owners').expect(401)).body.code).toBe('unauthenticated');
    expect((await as('alice', 'owners').expect(400)).body.code).toBe('organisation_required');
    expect((await as('alice', 'owners', '33333333-3333-4333-8333-333333333333').expect(403)).body.code).toBe('forbidden');
    expect((await as('alice', 'owners', 'not-a-uuid').expect(403)).body.code).toBe('forbidden');
    expect((await as('alice', 'owners', SELLER_ORG).expect(200)).body).toMatchObject({ role: 'app_user', org_id: SELLER_ORG, user_id: ALICE });
  });

  it('checks the role held in the chosen organisation', async () => {
    expect((await as('alice', 'owners', BUYER_ORG).expect(403)).body.code).toBe('forbidden');
  });

  it('checks seller organisations and verification', async () => {
    expect((await as('alice', 'sellers', BUYER_ORG).expect(403)).body.code).toBe('forbidden');
    await as('alice', 'sellers', SELLER_ORG).expect(200);
    expect((await as('alice', 'verified-buyers', BUYER_ORG).expect(403)).body.code).toBe('verification_required');
  });

  it('runs staff routes as app_service and refuses everyone else', async () => {
    expect((await as('alice', 'staff').expect(403)).body.code).toBe('forbidden');
    expect((await as('sam', 'staff').expect(200)).body).toMatchObject({ role: 'app_service', user_id: SAM });
  });

  it('runs auth routes as app_service without a session (ADR 0007)', async () => {
    expect((await http().get('/api/v1/auth/probe').expect(200)).body).toMatchObject({ role: 'app_service', user_id: '', org_id: '' });
  });

  it('refuses @PublicAuth outside the auth controller', async () => {
    expect((await as(null, 'auth-elsewhere').expect(403)).body.code).toBe('forbidden');
    expect((await as('sam', 'auth-elsewhere').expect(403)).body.code).toBe('forbidden');
  });

  it('refuses an organisation header from an anonymous caller', async () => {
    expect((await as(null, 'signed-in', SELLER_ORG).expect(401)).body.code).toBe('unauthenticated');
  });
});

describe('one transaction per request', () => {
  it('rolls back the handler\'s writes when it fails', async () => {
    await http().post('/api/v1/test/rename-then-fail').set(TEST_USER_HEADER, 'alice').expect(409);
    const { rows } = await testDb.db.query<{ full_name: string }>(`SELECT full_name FROM identity.users WHERE id = $1`, [ALICE]);
    expect(rows[0]?.full_name).toBe('Alice Uwase');
  });

  it('leaves no setting behind on the pooled connection', async () => {
    await http().get('/api/v1/test/owners').set(TEST_USER_HEADER, 'alice').set('X-Organisation-Id', SELLER_ORG).expect(200);
    expect((await http().get('/api/v1/test/public').expect(200)).body).toMatchObject({ role: 'app_public', org_id: '', user_id: '' });
  });
});

describe('idempotency keys', () => {
  const post = (path: string, key: string | null, body: object, who = 'alice') => {
    const req = http().post(`/api/v1/test/${path}`).set(TEST_USER_HEADER, who);
    if (key !== null) req.set('Idempotency-Key', key);
    return req.send(body);
  };

  it('needs a signed-in caller and a uuid key', async () => {
    expect((await http().post('/api/v1/test/orders').set('Idempotency-Key', uuid()).send({}).expect(401)).body.code).toBe('unauthenticated');
    const missing = await post('orders', null, {}).expect(422);
    expect(missing.body.errors).toEqual([expect.objectContaining({ field: 'Idempotency-Key', code: 'required' })]);
    expect((await post('orders', 'abc', {}).expect(422)).body.errors[0].code).toBe('invalid_uuid');
    expect(orders).toBe(0);
  });

  it('replays the first response without running the handler again', async () => {
    const key = uuid();
    const first = await post('orders', key, { sku: 'A', qty: 2 }).expect(201);
    expect(first.headers['idempotent-replay']).toBeUndefined();
    const again = await post('orders', key, { qty: 2, sku: 'A' }).expect(201);
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(again.body).toEqual(first.body);
    expect(orders).toBe(1);
  });

  it('refuses the same key with a different body or on a different route', async () => {
    const key = uuid();
    await post('orders', key, { qty: 2 }).expect(201);
    expect((await post('orders', key, { qty: 3 }).expect(422)).body.code).toBe('idempotency_conflict');
    expect((await post('flaky', key, { qty: 2 }).expect(422)).body.code).toBe('idempotency_conflict');
    expect(orders).toBe(1);
  });

  it('scopes keys to the caller', async () => {
    const key = uuid();
    await post('orders', key, { qty: 1 }).expect(201);
    const other = await post('orders', key, { qty: 1 }, 'sam').expect(201);
    expect(other.headers['idempotent-replay']).toBeUndefined();
    expect(orders).toBe(2);
  });

  it('forgets a key whose request failed, so the client can retry', async () => {
    failuresLeft = 1;
    const key = uuid();
    expect((await post('flaky', key, {}).expect(409)).body.code).toBe('payment_in_progress');
    await post('flaky', key, {}).expect(201);
    expect((await post('flaky', key, {}).expect(201)).headers['idempotent-replay']).toBe('true');
    expect(orders).toBe(1);
  });

  it('takes over a key once it has expired', async () => {
    const key = uuid();
    await post('orders', key, { qty: 1 }).expect(201);
    await testDb.db.query(
      `UPDATE platform.idempotency_keys SET created_at = now() - interval '25 hours', expires_at = now() - interval '1 hour' WHERE idempotency_key = $1`,
      [key],
    );
    const fresh = await post('orders', key, { qty: 9 }).expect(201);
    expect(fresh.headers['idempotent-replay']).toBeUndefined();
    expect(orders).toBe(2);
  });
});
