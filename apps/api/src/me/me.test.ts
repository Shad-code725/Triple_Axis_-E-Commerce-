import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DevMessageSender, MESSAGE_SENDER } from '../messages/message-sender';
import { as, signUpAndIn, type TestAccount } from '../testing/accounts';
import { createTestApp } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';

// GET/PATCH /me and GET/POST /me/consents (DB spec 11.1; NFR-CMP-01, FR-PLT-02 for a changed phone;
// DB spec 10.1 ETag and If-Match).
let testDb: TestDb;
let app: INestApplication;
let sender: DevMessageSender;
const fields = (res: request.Response) => (res.body.errors as Array<{ field: string; code: string }>).map((e) => `${e.field}:${e.code}`);

beforeAll(async () => {
  testDb = await startTestDb();
  app = await createTestApp({ pool: testDb.pool(), sessions: 'cookie', rateLimits: { auth: 10_000, default: 10_000 } });
  sender = app.get<DevMessageSender>(MESSAGE_SENDER);
});

afterAll(async () => {
  await app?.close();
  await testDb?.stop();
});

const etag = async (a: TestAccount) => String((await as(app, a, 'get', 'me').expect(200)).headers.etag);

describe('GET /me', () => {
  it('needs a session', async () => {
    expect((await request(app.getHttpServer()).get('/api/v1/me').expect(401)).body.code).toBe('unauthenticated');
  });

  it('returns the profile, memberships, staff roles and the CSRF token, with an ETag', async () => {
    const seller = await signUpAndIn(app, 'seller');
    const res = await as(app, seller, 'get', 'me').expect(200);
    expect(res.headers.etag).toMatch(/^"[\w-]{27}"$/);
    expect(res.body).toMatchObject({ id: seller.userId, phone: seller.phone, phone_verified: false, email: seller.email, locale: 'en', staff_roles: [], csrf_token: seller.csrf });
    expect(res.body.memberships).toEqual([
      expect.objectContaining({ organisation_id: seller.organisationId, kind: 'business', is_seller: true, verification_status: 'unverified', role: 'owner' }),
    ]);
    expect(res.body).not.toHaveProperty('password_hash');
  });
});

describe('PATCH /me', () => {
  it('needs the CSRF token and a current If-Match', async () => {
    const a = await signUpAndIn(app);
    const tag = await etag(a);
    await request(app.getHttpServer()).patch('/api/v1/me').set('Cookie', a.cookie).set('If-Match', tag).send({ full_name: 'X' }).expect(403);
    expect((await as(app, a, 'patch', 'me').send({ full_name: 'X' }).expect(412)).body.code).toBe('precondition_failed');
    await as(app, a, 'patch', 'me').set('If-Match', '"stale"').send({ full_name: 'X' }).expect(412);
    const res = await as(app, a, 'patch', 'me').set('If-Match', `W/${tag}`).send({ full_name: ' Claudine Uwera ', locale: 'rw' }).expect(200);
    expect(res.body).toMatchObject({ full_name: 'Claudine Uwera', locale: 'rw' });
    expect(res.headers.etag).not.toBe(tag);
    await as(app, a, 'patch', 'me').set('If-Match', tag).send({ locale: 'en' }).expect(412);
    expect((await as(app, a, 'get', 'me').expect(200)).headers.etag).toBe(res.headers.etag);
  });

  it('makes a new phone number unverified until a new code proves it (FR-PLT-02)', async () => {
    const a = await signUpAndIn(app);
    await request(app.getHttpServer()).post('/api/v1/auth/otp/request').send({ phone: a.phone }).expect(202);
    const code = sender.sent.filter((m) => m.to === a.phone).at(-1)?.params.code;
    await request(app.getHttpServer()).post('/api/v1/auth/otp/verify').send({ phone: a.phone, code }).expect(200);
    expect((await as(app, a, 'get', 'me').expect(200)).body.phone_verified).toBe(true);

    const res = await as(app, a, 'patch', 'me').set('If-Match', await etag(a)).send({ phone: '0722 000 111' }).expect(200);
    expect(res.body).toMatchObject({ phone: '+250722000111', phone_verified: false });
    await request(app.getHttpServer()).post('/api/v1/auth/otp/request').send({ phone: '+250722000111' }).expect(202);
    expect(sender.sent.at(-1)?.to).toBe('+250722000111');
  });

  it('refuses a phone or email another account uses', async () => {
    const a = await signUpAndIn(app);
    const b = await signUpAndIn(app);
    expect(fields(await as(app, a, 'patch', 'me').set('If-Match', await etag(a)).send({ phone: b.phone }).expect(422))).toEqual(['phone:already_registered']);
    expect(fields(await as(app, a, 'patch', 'me').set('If-Match', await etag(a)).send({ email: b.email.toUpperCase() }).expect(422))).toEqual(['email:already_registered']);
  });

  it('keeps at least one contact', async () => {
    const a = await signUpAndIn(app);
    const res = await as(app, a, 'patch', 'me').set('If-Match', await etag(a)).send({ email: null }).expect(200);
    expect(res.body.email).toBeNull();
    expect(fields(await as(app, a, 'patch', 'me').set('If-Match', await etag(a)).send({ phone: null }).expect(422))).toEqual(['phone:contact_required']);
  });

  it('changes only what the user may change', async () => {
    const a = await signUpAndIn(app);
    const tag = await etag(a);
    expect(fields(await as(app, a, 'patch', 'me').set('If-Match', tag).send({ phone_verified: true }).expect(422))).toContain('(body):unrecognized_keys');
    expect(fields(await as(app, a, 'patch', 'me').set('If-Match', tag).send({ full_name: 'Ok', status: 'active' }).expect(422))).toEqual(['(body):unrecognized_keys']);
    expect(fields(await as(app, a, 'patch', 'me').set('If-Match', tag).send({}).expect(422))).toEqual(['(body):custom']);
    expect(fields(await as(app, a, 'patch', 'me').set('If-Match', tag).send({ phone: '+254712345678' }).expect(422))).toEqual(['phone:custom']);
  });
});

describe('consents (NFR-CMP-01)', () => {
  const grant = (a: TestAccount, body: Record<string, unknown>) => as(app, a, 'post', 'me/consents').send({ policy_version: 'draft', ...body });

  it('lists the history newest first, a page at a time', async () => {
    const a = await signUpAndIn(app);
    await grant(a, { purpose: 'marketing_sms', granted: true }).expect(201);
    const first = await as(app, a, 'get', 'me/consents?limit=2').expect(200);
    expect(first.body.data.map((c: { purpose: string }) => c.purpose)[0]).toBe('marketing_sms');
    expect(first.body.page.has_more).toBe(true);
    const second = await as(app, a, 'get', `me/consents?limit=2&cursor=${first.body.page.next_cursor}`).expect(200);
    const all = [...first.body.data, ...second.body.data].map((c: { purpose: string }) => c.purpose).sort();
    expect(all).toEqual(['age_18', 'marketing_sms', 'privacy', 'terms']);
    expect(second.body.page.has_more).toBe(false);
    expect((await as(app, a, 'get', 'me/consents?limit=0').expect(400)).body.code).toBe('invalid_query');
  });

  it('adds a row for every change and never edits one', async () => {
    const a = await signUpAndIn(app);
    const on = await grant(a, { purpose: 'marketing_email', granted: true }).expect(201);
    expect(on.body).toMatchObject({ purpose: 'marketing_email', granted: true, policy_version: 'draft', channel: 'web' });
    expect(on.body.recorded_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
    await grant(a, { purpose: 'marketing_email', granted: false }).expect(201);
    const rows = (await as(app, a, 'get', 'me/consents').expect(200)).body.data.filter((c: { purpose: string }) => c.purpose === 'marketing_email');
    expect(rows.map((c: { granted: boolean }) => c.granted)).toEqual([false, true]);
  });

  it('needs the current policy version', async () => {
    const a = await signUpAndIn(app);
    expect(fields(await grant(a, { purpose: 'ai_assistant', granted: true, policy_version: 'old' }).expect(422))).toEqual(['policy_version:stale_version']);
  });

  it('accepts terms and privacy again but does not withdraw them', async () => {
    const a = await signUpAndIn(app);
    await grant(a, { purpose: 'terms', granted: true }).expect(201);
    expect(fields(await grant(a, { purpose: 'privacy', granted: false }).expect(422))).toEqual(['granted:not_withdrawable']);
    expect(fields(await grant(a, { purpose: 'age_18', granted: true }).expect(422))).toEqual(['purpose:invalid_value']);
  });

  it('shows each user only their own history', async () => {
    const a = await signUpAndIn(app);
    const b = await signUpAndIn(app);
    await grant(a, { purpose: 'marketing_sms', granted: true }).expect(201);
    const ids = new Set((await as(app, a, 'get', 'me/consents').expect(200)).body.data.map((c: { id: string }) => c.id));
    const theirs = (await as(app, b, 'get', 'me/consents').expect(200)).body.data as Array<{ id: string }>;
    expect(theirs).toHaveLength(3);
    expect(theirs.some((c) => ids.has(c.id))).toBe(false);
  });
});
