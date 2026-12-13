import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { as, signUpAndIn, type TestAccount } from '../testing/accounts';
import { createTestApp } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';

// DB spec 11.1 organisations and members, FR-PLT-04 (several users with distinct roles), ADR 0007
// "Organisations and members" (invite, then accept). TC-PLT-04's route matrix is in route-matrix.test.ts.
let testDb: TestDb;
let app: INestApplication;
const fields = (res: request.Response) => (res.body.errors as Array<{ field: string; code: string }>).map((e) => `${e.field}:${e.code}`);
const audit = async (action: string, subject: string) =>
  (await testDb.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM platform.audit_log WHERE action = $1 AND subject_id = $2`, [action, subject])).rows[0]?.n;

beforeAll(async () => {
  testDb = await startTestDb();
  app = await createTestApp({ pool: testDb.pool(), sessions: 'cookie', rateLimits: { auth: 10_000, default: 10_000 } });
});

afterAll(async () => {
  await app?.close();
  await testDb?.stop();
});

const orgOf = (a: TestAccount) => a.organisationId ?? '';

// Invites by phone and has the invitee accept; returns the membership.
async function join(owner: TestAccount, invitee: TestAccount, role: string, spend_limit?: number) {
  const org = orgOf(owner);
  const invited = await as(app, owner, 'post', `organisations/${org}/members`, org).send({ phone: invitee.phone, role, spend_limit }).expect(201);
  await as(app, invitee, 'post', `me/invitations/${invited.body.membership_id}/accept`).expect(200);
  return invited.body as { membership_id: string };
}

describe('POST /organisations', () => {
  it('needs a session and a valid body', async () => {
    await request(app.getHttpServer()).post('/api/v1/organisations').send({ kind: 'business', legal_name: 'X' }).expect(401);
    const a = await signUpAndIn(app);
    expect(fields(await as(app, a, 'post', 'organisations').send({ kind: 'seller', legal_name: 'X' }).expect(422))).toContain('kind:invalid_value');
    expect(fields(await as(app, a, 'post', 'organisations').send({ kind: 'business', legal_name: 'X', verification_status: 'verified' }).expect(422)).length).toBeGreaterThan(0);
  });

  it('creates an unverified organisation with the caller as its owner', async () => {
    const a = await signUpAndIn(app);
    const res = await as(app, a, 'post', 'organisations').send({ kind: 'enterprise', legal_name: ' Kigali Health Group ', district: 'Gasabo' }).expect(201);
    expect(res.headers.etag).toMatch(/^"[\w-]{27}"$/);
    expect(res.body).toMatchObject({ kind: 'enterprise', is_seller: false, seller_tier: null, legal_name: 'Kigali Health Group', district: 'Gasabo', verification_status: 'unverified', verified_at: null });
    const me = await as(app, a, 'get', 'me').expect(200);
    expect(me.body.memberships).toEqual([expect.objectContaining({ organisation_id: res.body.id, role: 'owner', kind: 'enterprise' })]);
    expect(await audit('organisation.created', res.body.id)).toBe(1);
  });
});

describe('GET and PATCH /organisations/{id}', () => {
  it('needs the organisation in X-Organisation-Id, and the path must name it', async () => {
    const seller = await signUpAndIn(app, 'seller');
    const other = await signUpAndIn(app, 'business_buyer');
    expect((await as(app, seller, 'get', `organisations/${orgOf(seller)}`).expect(400)).body.code).toBe('organisation_required');
    await as(app, seller, 'get', `organisations/${orgOf(other)}`, orgOf(seller)).expect(403);
    await as(app, seller, 'get', `organisations/${orgOf(other)}`, orgOf(other)).expect(403);
    await as(app, seller, 'get', 'organisations/not-a-uuid', orgOf(seller)).expect(403);
    const res = await as(app, seller, 'get', `organisations/${orgOf(seller)}`, orgOf(seller)).expect(200);
    expect(res.body).toMatchObject({ id: orgOf(seller), kind: 'business', is_seller: true, seller_tier: 'starter' });
    expect(res.body).not.toHaveProperty('tin_enc');
  });

  it('changes profile fields with a current If-Match, never the verification status', async () => {
    const seller = await signUpAndIn(app, 'seller');
    const org = orgOf(seller);
    const path = `organisations/${org}`;
    const tag = String((await as(app, seller, 'get', path, org).expect(200)).headers.etag);
    await as(app, seller, 'patch', path, org).send({ trade_name: 'Duka' }).expect(412);
    await as(app, seller, 'patch', path, org).set('If-Match', '"stale"').send({ trade_name: 'Duka' }).expect(412);
    await as(app, seller, 'patch', path, org).set('If-Match', tag).send({ verification_status: 'verified' }).expect(422);
    const res = await as(app, seller, 'patch', path, org).set('If-Match', tag).send({ trade_name: 'Duka', sector: 'Remera' }).expect(200);
    expect(res.body).toMatchObject({ trade_name: 'Duka', sector: 'Remera', verification_status: 'unverified' });
    expect(res.headers.etag).not.toBe(tag);
    await as(app, seller, 'patch', path, org).set('If-Match', tag).send({ trade_name: 'Again' }).expect(412);
    const cleared = await as(app, seller, 'patch', path, org).set('If-Match', String(res.headers.etag)).send({ trade_name: null }).expect(200);
    expect(cleared.body.trade_name).toBeNull();
    expect(await audit('organisation.profile_changed', org)).toBe(2);
  });
});

describe('members: invite, then accept (FR-PLT-04)', () => {
  it('invites an existing account; the invitation gives no access until it is accepted', async () => {
    const owner = await signUpAndIn(app, 'seller');
    const clerk = await signUpAndIn(app);
    const org = orgOf(owner);
    const invited = await as(app, owner, 'post', `organisations/${org}/members`, org).send({ phone: clerk.phone, role: 'stock_clerk' }).expect(201);
    expect(invited.body).toMatchObject({ user_id: clerk.userId, role: 'stock_clerk', status: 'invited', spend_limit: null });
    expect(invited.body.etag).toBe(invited.headers.etag);
    expect(await audit('membership.invited', invited.body.membership_id)).toBe(1);

    await as(app, clerk, 'get', `organisations/${org}`, org).expect(403);
    const list = await as(app, clerk, 'get', 'me/invitations').expect(200);
    expect(list.body.data).toEqual([
      expect.objectContaining({ membership_id: invited.body.membership_id, organisation_id: org, kind: 'business', is_seller: true, role: 'stock_clerk' }),
    ]);
    expect(list.body.page).toEqual({ next_cursor: null, has_more: false });

    const stranger = await signUpAndIn(app);
    await as(app, stranger, 'post', `me/invitations/${invited.body.membership_id}/accept`).expect(404);
    expect((await as(app, stranger, 'get', 'me/invitations').expect(200)).body.data).toEqual([]);

    const accepted = await as(app, clerk, 'post', `me/invitations/${invited.body.membership_id}/accept`).expect(200);
    expect(accepted.body).toEqual({ membership_id: invited.body.membership_id, organisation_id: org, status: 'active' });
    await as(app, clerk, 'post', `me/invitations/${invited.body.membership_id}/accept`).expect(404);
    await as(app, clerk, 'get', `organisations/${org}`, org).expect(200);
    expect(await audit('membership.accepted', invited.body.membership_id)).toBe(1);
  });

  it('a declined invitation gives no access', async () => {
    const owner = await signUpAndIn(app, 'business_buyer');
    const person = await signUpAndIn(app);
    const org = orgOf(owner);
    const invited = await as(app, owner, 'post', `organisations/${org}/members`, org).send({ email: person.email.toUpperCase(), role: 'buyer', spend_limit: 250_000 }).expect(201);
    expect(invited.body.spend_limit).toBe(250_000);
    expect((await as(app, person, 'post', `me/invitations/${invited.body.membership_id}/decline`).expect(200)).body.status).toBe('removed');
    await as(app, person, 'get', `organisations/${org}`, org).expect(403);
    expect((await as(app, owner, 'get', `organisations/${org}/members`, org).expect(200)).body.data).toHaveLength(1);
  });

  it('refuses an unknown contact, a role that does not fit, and a second invitation for the same role', async () => {
    const owner = await signUpAndIn(app, 'business_buyer');
    const person = await signUpAndIn(app);
    const org = orgOf(owner);
    const path = `organisations/${org}/members`;
    expect(fields(await as(app, owner, 'post', path, org).send({ phone: '0788000001', role: 'buyer' }).expect(422))).toEqual(['phone:no_account']);
    expect(fields(await as(app, owner, 'post', path, org).send({ phone: person.phone, role: 'stock_clerk' }).expect(422))).toEqual(['role:role_not_allowed']);
    expect(fields(await as(app, owner, 'post', path, org).send({ phone: person.phone, email: person.email, role: 'buyer' }).expect(422))).toContain('phone:custom');
    await as(app, owner, 'post', path, org).send({ phone: person.phone, role: 'buyer' }).expect(201);
    expect(fields(await as(app, owner, 'post', path, org).send({ email: person.email, role: 'buyer' }).expect(422))).toEqual(['role:already_member']);
    expect(fields(await as(app, owner, 'post', path, org).send({ phone: owner.phone, role: 'owner' }).expect(422))).toEqual(['role:already_member']);
    // A second, different role for the same person is a second membership.
    await as(app, owner, 'post', path, org).send({ phone: person.phone, role: 'accountant' }).expect(201);
  });

  it('two users in one organisation hold different roles; only the owner manages members', async () => {
    const owner = await signUpAndIn(app, 'seller');
    const manager = await signUpAndIn(app);
    const org = orgOf(owner);
    await join(owner, manager, 'manager');
    const list = await as(app, manager, 'get', `organisations/${org}/members`, org).expect(200);
    expect(list.body.data.map((m: { role: string; status: string }) => `${m.role}:${m.status}`)).toEqual(['owner:active', 'manager:active']);
    const someone = await signUpAndIn(app);
    await as(app, manager, 'post', `organisations/${org}/members`, org).send({ phone: someone.phone, role: 'buyer' }).expect(403);
    const own = list.body.data[1] as { membership_id: string; etag: string };
    await as(app, manager, 'patch', `organisations/${org}/members/${own.membership_id}`, org).set('If-Match', own.etag).send({ role: 'owner' }).expect(403);
    await as(app, manager, 'delete', `organisations/${org}/members/${list.body.data[0].membership_id}`, org).expect(403);
  });

  it('pages the member list', async () => {
    const owner = await signUpAndIn(app, 'seller');
    const org = orgOf(owner);
    for (const role of ['buyer', 'accountant']) await as(app, owner, 'post', `organisations/${org}/members`, org).send({ phone: (await signUpAndIn(app)).phone, role }).expect(201);
    const first = await as(app, owner, 'get', `organisations/${org}/members?limit=2`, org).expect(200);
    expect(first.body.data).toHaveLength(2);
    expect(first.body.page.has_more).toBe(true);
    const second = await as(app, owner, 'get', `organisations/${org}/members?limit=2&cursor=${first.body.page.next_cursor}`, org).expect(200);
    expect(second.body.data.map((m: { role: string }) => m.role)).toEqual(['accountant']);
    await as(app, owner, 'get', `organisations/${org}/members?cursor=eyJ4IjoxfQ`, org).expect(400);
  });

  it('changes a role or spend limit with If-Match, and keeps at least one owner', async () => {
    const owner = await signUpAndIn(app, 'business_buyer');
    const buyer = await signUpAndIn(app);
    const org = orgOf(owner);
    const m = await join(owner, buyer, 'buyer', 100_000);
    const members = (await as(app, owner, 'get', `organisations/${org}/members`, org).expect(200)).body.data as Array<{ membership_id: string; etag: string; role: string }>;
    const ownRow = members.find((x) => x.role === 'owner');
    const buyerRow = members.find((x) => x.membership_id === m.membership_id);
    if (ownRow === undefined || buyerRow === undefined) throw new Error('rows missing');
    const path = `organisations/${org}/members/${m.membership_id}`;

    await as(app, owner, 'patch', path, org).send({ spend_limit: 5 }).expect(412);
    expect(fields(await as(app, owner, 'patch', path, org).set('If-Match', buyerRow.etag).send({ role: 'manager' }).expect(422))).toEqual(['role:role_not_allowed']);
    expect(fields(await as(app, owner, 'patch', path, org).set('If-Match', buyerRow.etag).send({ spend_limit: -1 }).expect(422))).toContain('spend_limit:too_small');
    expect(fields(await as(app, owner, 'patch', path, org).set('If-Match', buyerRow.etag).send({ spend_limit: 1.5 }).expect(422))).toContain('spend_limit:invalid_type');
    const changed = await as(app, owner, 'patch', path, org).set('If-Match', buyerRow.etag).send({ spend_limit: 300_000 }).expect(200);
    expect(changed.body).toMatchObject({ role: 'buyer', spend_limit: 300_000 });
    await as(app, owner, 'patch', path, org).set('If-Match', buyerRow.etag).send({ spend_limit: 1 }).expect(412);
    expect(await audit('membership.changed', m.membership_id)).toBe(1);

    // The only owner can neither step down nor leave.
    const ownPath = `organisations/${org}/members/${ownRow.membership_id}`;
    expect((await as(app, owner, 'patch', ownPath, org).set('If-Match', ownRow.etag).send({ role: 'buyer' }).expect(403)).body.detail).toMatch(/at least one owner/);
    await as(app, owner, 'delete', ownPath, org).expect(403);
    // With a second owner, the first may step down.
    const promoted = await as(app, owner, 'patch', path, org).set('If-Match', String(changed.headers.etag)).send({ role: 'owner' }).expect(200);
    expect(promoted.body.role).toBe('owner');
    await as(app, owner, 'patch', ownPath, org).set('If-Match', ownRow.etag).send({ role: 'accountant' }).expect(200);
    await as(app, owner, 'post', `organisations/${org}/members`, org).send({ phone: buyer.phone, role: 'buyer' }).expect(403);
    // The former owner is now an accountant, and the promoted buyer runs the members.
    await as(app, owner, 'get', `organisations/${org}/members`, org).expect(403);
    await as(app, buyer, 'get', `organisations/${org}/members`, org).expect(200);
  });

  it('removes a member, who loses access at once and can be invited again', async () => {
    const owner = await signUpAndIn(app, 'enterprise');
    const approver = await signUpAndIn(app);
    const org = orgOf(owner);
    const m = await join(owner, approver, 'approver');
    await as(app, approver, 'get', `organisations/${org}`, org).expect(200);
    await as(app, owner, 'delete', `organisations/${org}/members/${m.membership_id}`, org).expect(204);
    await as(app, approver, 'get', `organisations/${org}`, org).expect(403);
    await as(app, owner, 'delete', `organisations/${org}/members/${m.membership_id}`, org).expect(404);
    await as(app, owner, 'delete', `organisations/${org}/members/not-a-uuid`, org).expect(404);
    expect(await audit('membership.removed', m.membership_id)).toBe(1);
    const again = await as(app, owner, 'post', `organisations/${org}/members`, org).send({ phone: approver.phone, role: 'approver' }).expect(201);
    expect(again.body).toMatchObject({ membership_id: m.membership_id, status: 'invited' });
  });

  it("cannot reach another organisation's member through its own organisation", async () => {
    const a = await signUpAndIn(app, 'seller');
    const b = await signUpAndIn(app, 'seller');
    const bMembers = (await as(app, b, 'get', `organisations/${orgOf(b)}/members`, orgOf(b)).expect(200)).body.data as Array<{ membership_id: string; etag: string }>;
    const target = bMembers[0];
    if (target === undefined) throw new Error('no member');
    await as(app, a, 'delete', `organisations/${orgOf(a)}/members/${target.membership_id}`, orgOf(a)).expect(404);
    await as(app, a, 'patch', `organisations/${orgOf(a)}/members/${target.membership_id}`, orgOf(a)).set('If-Match', target.etag).send({ spend_limit: 1 }).expect(404);
    await as(app, b, 'get', `organisations/${orgOf(b)}`, orgOf(b)).expect(200);
  });
});
