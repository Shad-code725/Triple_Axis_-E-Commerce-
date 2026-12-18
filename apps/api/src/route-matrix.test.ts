import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type INestApplication, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACCESS_RULE, type AccessRule } from './common/access';
import type { MemberRole, Principal, StaffRole } from './common/session';
import { createTestApp, TEST_USER_HEADER } from './testing/test-app';
import { startTestDb, type TestDb } from './testing/test-db';

// TC-PLT-04 (FR-PLT-04): a route matrix generated from the endpoint catalogue calls every route as each
// membership and staff role. Only the roles in the Caller column succeed; all others get 403. Two users in
// one organisation hold different roles. The catalogue is docs/api/endpoints.json (the spec's section 11)
// plus docs/api/additions.json (routes a decision added).
const DOCS = join(__dirname, '..', '..', '..', 'docs', 'api');
interface CatalogueRow { method: string; path: string; caller: string }
const catalogue: CatalogueRow[] = ['endpoints.json', 'additions.json'].flatMap((f) => {
  const rows = (JSON.parse(readFileSync(join(DOCS, f), 'utf8')) as { routes: CatalogueRow[] }).routes;
  // The spec lists the two probes in one row: "/healthz and /readyz".
  return rows.flatMap((r) => r.path.split(' and ').map((path) => ({ ...r, path })));
});

const MEMBER_ROLES: readonly MemberRole[] = ['owner', 'manager', 'stock_clerk', 'finance', 'buyer', 'accountant', 'requester', 'approver', 'procurement_officer', 'finance_viewer'];
const STAFF_ROLES: readonly StaffRole[] = ['verification_officer', 'support_agent', 'admin'];
const SELLER_ROLES: readonly MemberRole[] = ['owner', 'manager', 'stock_clerk', 'finance', 'buyer', 'accountant'];

// Path parameters compared by position only: /a/{id} and /a/:id are the same route.
const shape = (path: string) => path.replace(/\{[^}]+\}|:[A-Za-z_]+/g, '{}');

// The Caller column, as an access rule. A caller the API does not serve yet has no mapping; the test asks
// for one when a route with that caller is built.
// A verified-only member route (DB spec 10.1, FR-PLT-09) answers verification_required to anyone whose organisation
// is not verified, whatever their role.
type Expected =
  | { kind: 'public' }
  | { kind: 'signed_in' }
  | { kind: 'member'; roles: readonly MemberRole[]; verified: boolean }
  | { kind: 'staff'; roles: readonly StaffRole[] };
function fromCaller(caller: string): Expected {
  if (caller === 'Public' || caller === 'Infrastructure') return { kind: 'public' };
  if (caller === 'Signed in') return { kind: 'signed_in' };
  if (caller === 'Member') return { kind: 'member', roles: MEMBER_ROLES, verified: false };
  if (caller === 'Seller: verified') return { kind: 'member', roles: SELLER_ROLES, verified: true };
  const staff = /^Staff: (.+)$/.exec(caller);
  if (staff?.[1] !== undefined) return { kind: 'staff', roles: staff[1].split(', ').map((r) => r.replace(/ /g, '_') as StaffRole) };
  const roles = caller.toLowerCase().split(', ').map((r) => r.replace(/ /g, '_'));
  if (roles.every((r) => (MEMBER_ROLES as readonly string[]).includes(r))) return { kind: 'member', roles: roles as MemberRole[], verified: false };
  throw new Error(`No mapping for the Caller "${caller}": extend fromCaller in route-matrix.test.ts`);
}

interface AppRoute { method: string; path: string; name: string; rule: AccessRule | undefined }

// Every route the app serves, read from the controllers' metadata.
function appRoutes(app: INestApplication): AppRoute[] {
  const routes: AppRoute[] = [];
  for (const module of app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      const cls = wrapper.metatype as (new (...args: never[]) => object) | null;
      if (cls === null || typeof cls !== 'function') continue;
      const base = String(Reflect.getMetadata(PATH_METADATA, cls) ?? '');
      for (const name of Object.getOwnPropertyNames(cls.prototype)) {
        const handler = (cls.prototype as Record<string, unknown>)[name];
        if (name === 'constructor' || typeof handler !== 'function') continue;
        const sub = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
        if (sub === undefined) continue;
        const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod];
        const path = '/' + [base, sub].filter((p) => p !== '' && p !== '/').join('/');
        const rule = (Reflect.getMetadata(ACCESS_RULE, handler) ?? Reflect.getMetadata(ACCESS_RULE, cls)) as AccessRule | undefined;
        routes.push({ method, path, name: `${cls.name}.${name}`, rule });
      }
    }
  }
  return routes;
}

let testDb: TestDb;
let app: INestApplication;
let routes: AppRoute[];

// The callers: anonymous, a signed-in user with no organisation, one user per member role (a seller
// organisation holds the seller and buying roles, an enterprise the B2E roles), the owner of another
// organisation, and one user per staff role.
interface Caller { name: string; org: string | null; role?: MemberRole; staff?: StaffRole; verified?: boolean }
const callers: Caller[] = [];
let sellerOrg = '';

beforeAll(async () => {
  testDb = await startTestDb();
  const q = async (sql: string, params: unknown[]) => (await testDb.db.query<{ id: string }>(sql, params)).rows[0]?.id ?? '';
  const org = (kind: string, seller: boolean, name: string, status = 'unverified') =>
    q(`INSERT INTO identity.organisations (kind, is_seller, seller_tier, legal_name, verification_status) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [
      kind,
      seller,
      seller ? 'starter' : null,
      name,
      status,
    ]);
  sellerOrg = await org('business', true, 'Matrix seller');
  const enterprise = await org('enterprise', false, 'Matrix enterprise');
  const otherOrg = await org('business', true, 'Other seller');
  const verifiedOrg = await org('business', true, 'Verified seller', 'verified');
  let n = 0;
  const user = async () => {
    n += 1;
    return q(`INSERT INTO identity.users (phone_e164, full_name) VALUES ($1, $2) RETURNING id`, [`+25078855${String(n).padStart(4, '0')}`, `Matrix user ${n}`]);
  };

  const principals: Record<string, Principal> = {};
  const add = async (caller: Caller, memberships: Array<{ org: string; role: MemberRole; seller: boolean; verified?: boolean }>, staff: StaffRole[]) => {
    const id = await user();
    for (const m of memberships) await testDb.db.query(`INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ($1, $2, $3)`, [m.org, id, m.role]);
    for (const s of staff) await testDb.db.query(`INSERT INTO identity.staff_roles (user_id, role) VALUES ($1, $2)`, [id, s]);
    principals[caller.name] = {
      userId: id,
      memberships: memberships.map((m) => ({ orgId: m.org, role: m.role, orgVerified: m.verified === true, orgIsSeller: m.seller })),
      staffRoles: staff,
      secondFactor: true,
    };
    callers.push(caller);
  };
  await add({ name: 'signed-in', org: null }, [], []);
  for (const role of MEMBER_ROLES) {
    const seller = SELLER_ROLES.includes(role);
    const o = seller ? sellerOrg : enterprise;
    await add({ name: `member:${role}`, org: o, role }, [{ org: o, role, seller }], []);
  }
  // The owner of a verified seller: the only member caller a verified-only route lets through.
  await add({ name: 'verified-owner', org: verifiedOrg, role: 'owner', verified: true }, [{ org: verifiedOrg, role: 'owner', seller: true, verified: true }], []);
  // Acts with the seller organisation's id, which is not one of its own.
  await add({ name: 'other-owner', org: sellerOrg }, [{ org: otherOrg, role: 'owner', seller: true }], []);
  for (const staff of STAFF_ROLES) await add({ name: `staff:${staff}`, org: null, staff }, [], [staff]);

  app = await createTestApp({ pool: testDb.pool(), principals, rateLimits: { auth: 100_000, default: 100_000 } });
  routes = appRoutes(app);
});

afterAll(async () => {
  await app?.close();
  await testDb?.stop();
});

// Routes the verification lock closes (FR-PLT-09), whatever their Caller column says.
const verifiedOnly = (JSON.parse(readFileSync(join(DOCS, 'verified-only.json'), 'utf8')) as { routes: Array<{ method: string; path: string }> }).routes;
const isVerifiedOnly = (method: string, path: string) => verifiedOnly.some((v) => v.method === method && shape(v.path) === shape(path));

const callerOf = (r: AppRoute): Expected => {
  const row = catalogue.find((c) => c.method === r.method && shape(c.path) === shape(r.path));
  if (row === undefined) throw new Error(`${r.method} ${r.path} is not in the catalogue`);
  const want = fromCaller(row.caller);
  return want.kind === 'member' && isVerifiedOnly(r.method, r.path) ? { ...want, verified: true } : want;
};

describe('TC-PLT-04 route matrix', () => {
  it('finds the routes', () => {
    expect(routes.length).toBeGreaterThan(20);
    expect(routes.map((r) => `${r.method} ${r.path}`)).toContain('DELETE /organisations/:id/members/:membershipId');
  });

  it('every route is in the endpoint catalogue', () => {
    const missing = routes.filter((r) => !catalogue.some((c) => c.method === r.method && shape(c.path) === shape(r.path)));
    expect(missing.map((r) => `${r.method} ${r.path}`)).toEqual([]);
  });

  it('every verified-only route is in the catalogue and is a member route', () => {
    expect(verifiedOnly.length).toBeGreaterThan(0);
    for (const v of verifiedOnly) {
      const row = catalogue.find((c) => c.method === v.method && shape(c.path) === shape(v.path));
      expect(row, `${v.method} ${v.path} is not in the catalogue`).toBeDefined();
      expect(row?.caller.startsWith('Staff') || ['Public', 'Signed in', 'Infrastructure', 'Provider'].includes(row?.caller ?? ''), `${v.method} ${v.path}`).toBe(false);
    }
  });

  it("every route's access rule is its Caller column", () => {
    for (const r of routes) {
      const want = callerOf(r);
      const got = r.rule;
      const label = `${r.method} ${r.path} (${r.name})`;
      if (want.kind === 'public') expect(['public', 'public_auth'], label).toContain(got?.kind);
      else if (want.kind === 'member') {
        expect(got?.kind, label).toBe('member');
        if (got?.kind === 'member') {
          expect([...got.roles].sort(), label).toEqual([...want.roles].sort());
          expect(got.verified, `${label} verified-only`).toBe(want.verified);
        }
      } else if (want.kind === 'staff') {
        expect(got?.kind, label).toBe('staff');
        if (got?.kind === 'staff') expect([...got.roles].sort(), label).toEqual([...want.roles].sort());
      } else expect(got?.kind, label).toBe(want.kind);
    }
  });

  it('calls every route as every caller: only the Caller column gets past the access check', async () => {
    const outcomes: string[] = [];
    const wrong: string[] = [];
    for (const r of routes) {
      const want = callerOf(r);
      const isMemberRoute = want.kind === 'member';
      for (const caller of [{ name: 'anonymous', org: null } as Caller, ...callers]) {
        // Path parameters: the organisation the caller acts for, and ids that exist nowhere, so an allowed
        // call ends in a 404 or a validation error and changes nothing.
        const org = caller.org ?? sellerOrg;
        const path = r.path
          .replace(':id', org)
          .replace(/:[A-Za-z]+/g, '00000000-0000-4000-8000-000000000000');
        const url = r.path === '/healthz' || r.path === '/readyz' ? path : `/api/v1${path}`;
        const method = r.method.toLowerCase() as 'get' | 'post' | 'patch' | 'put' | 'delete';
        let req = request(app.getHttpServer())[method](url);
        if (caller.name !== 'anonymous') req = req.set(TEST_USER_HEADER, caller.name);
        // Member routes are called for an organisation; anyone who is not one of its members is refused.
        if (isMemberRoute && caller.name !== 'anonymous' && caller.name !== 'signed-in' && !caller.name.startsWith('staff:')) req = req.set('X-Organisation-Id', org);
        if (isMemberRoute && (caller.name === 'signed-in' || caller.name.startsWith('staff:'))) req = req.set('X-Organisation-Id', sellerOrg);
        const res = method === 'get' || method === 'delete' ? await req : await req.send({});
        const refused = res.status === 401 || res.status === 403;

        let allowed: boolean;
        if (want.kind === 'public') allowed = true;
        else if (caller.name === 'anonymous') allowed = false;
        else if (want.kind === 'signed_in') allowed = true;
        else if (want.kind === 'member') allowed = caller.role !== undefined && want.roles.includes(caller.role) && (!want.verified || caller.verified === true);
        else allowed = caller.staff !== undefined && want.roles.includes(caller.staff);

        const expected = allowed ? 'allowed' : caller.name === 'anonymous' ? '401' : '403';
        const got = refused ? String(res.status) : 'allowed';
        outcomes.push(`${r.method} ${r.path} as ${caller.name}: ${got}`);
        if (got !== expected) wrong.push(`${r.method} ${r.path} as ${caller.name}: expected ${expected}, got ${res.status} ${JSON.stringify(res.body)}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(outcomes.length).toBe(routes.length * (callers.length + 1));
  });
});
