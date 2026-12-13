import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DevMessageSender, MESSAGE_SENDER } from '../messages/message-sender';
import { createTestApp } from '../testing/test-app';
import { startTestDb, type TestDb } from '../testing/test-db';

// TC-PLT-01 (FR-PLT-01, NFR-CMP-01, NFR-CMP-04, NFR-CMP-10) and TC-PLT-02 (FR-PLT-02) through the API, on
// the real migrations. ADR 0007.
let testDb: TestDb;
let app: INestApplication;
let sender: DevMessageSender;
const http = () => request(app.getHttpServer());
const q = async <T>(sql: string, params: unknown[] = []) => (await testDb.db.query<T>(sql, params)).rows;

let n = 0;
const nextPhone = () => `+25078${String(1_000_000 + (n += 1)).slice(1)}0`.slice(0, 13);
const base = (over: Record<string, unknown> = {}) => ({
  account_type: 'shopper',
  full_name: 'Aline Mukamana',
  password: 'a long enough password',
  terms_version: 'draft',
  privacy_version: 'draft',
  age_18: true,
  ...over,
});
const register = (body: Record<string, unknown>) => http().post('/api/v1/auth/register').send(body);
const fields = (res: request.Response) => (res.body.errors as Array<{ field: string; code: string }>).map((e) => `${e.field}:${e.code}`);

beforeAll(async () => {
  testDb = await startTestDb();
  app = await createTestApp({ pool: testDb.pool(), sessions: 'cookie', rateLimits: { auth: 10_000 } });
  sender = app.get<DevMessageSender>(MESSAGE_SENDER);
});

afterAll(async () => {
  await app?.close();
  await testDb?.stop();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('registration (TC-PLT-01)', () => {
  const types = [
    ['shopper', null, null],
    ['business_buyer', 'business', false],
    ['seller', 'business', true],
    ['enterprise', 'enterprise', false],
  ] as const;

  for (const [type, kind, seller] of types) {
    for (const via of ['phone', 'email'] as const) {
      it(`registers a ${type} by ${via}`, async () => {
        const contact = via === 'phone' ? { phone: nextPhone() } : { email: `${type}.${(n += 1)}@Example.test` };
        const org = type === 'shopper' ? {} : { organisation_name: `${type} ${n} Ltd` };
        const res = await register(base({ account_type: type, ...contact, ...org })).expect(201);
        expect(res.body.phone_verification_required).toBe(via === 'phone');

        const [user] = await q<{ phone_e164: string | null; email: string | null; password_hash: string; phone_verified_at: Date | null; locale: string }>(
          'SELECT phone_e164, email, password_hash, phone_verified_at, locale FROM identity.users WHERE id = $1', [res.body.user_id]);
        if (via === 'phone') expect(user?.phone_e164).toMatch(/^\+2507\d{8}$/);
        else expect(user?.email).toBe(String(contact.email).toLowerCase());
        expect(user?.password_hash).toMatch(/^scrypt\$/);
        expect(user?.phone_verified_at).toBeNull();
        expect(user?.locale).toBe('en');

        const consents = await q<{ purpose: string; policy_version: string; granted: boolean }>(
          'SELECT purpose, policy_version, granted FROM identity.consents WHERE user_id = $1 ORDER BY purpose', [res.body.user_id]);
        expect(consents).toEqual([
          { purpose: 'age_18', policy_version: 'draft', granted: true },
          { purpose: 'privacy', policy_version: 'draft', granted: true },
          { purpose: 'terms', policy_version: 'draft', granted: true },
        ]);

        const orgs = await q<{ id: string; kind: string; is_seller: boolean; seller_tier: string | null; verification_status: string; role: string; status: string }>(
          `SELECT o.id, o.kind, o.is_seller, o.seller_tier, o.verification_status, m.role, m.status
             FROM identity.memberships m JOIN identity.organisations o ON o.id = m.organisation_id WHERE m.user_id = $1`, [res.body.user_id]);
        if (kind === null) {
          expect(orgs).toEqual([]);
          expect(res.body.organisation_id).toBeNull();
        } else {
          expect(orgs).toEqual([{ id: res.body.organisation_id, kind, is_seller: seller, seller_tier: seller ? 'starter' : null, verification_status: 'unverified', role: 'owner', status: 'active' }]);
        }
      });
    }
  }

  it('accepts the ways people write a Rwandan number and stores one form', async () => {
    const res = await register(base({ phone: '0731 234 567' })).expect(201);
    expect((await q<{ phone_e164: string }>('SELECT phone_e164 FROM identity.users WHERE id = $1', [res.body.user_id]))[0]?.phone_e164).toBe('+250731234567');
  });

  it('refuses a phone or email already registered, however it is written', async () => {
    await register(base({ phone: '+250788765432', email: 'taken@example.test' })).expect(201);
    expect(fields(await register(base({ phone: '0788 765 432' })).expect(422))).toEqual(['phone:already_registered']);
    expect(fields(await register(base({ email: ' TAKEN@example.TEST ' })).expect(422))).toEqual(['email:already_registered']);
    expect(fields(await register(base({ phone: '+250788765432', email: 'taken@example.test' })).expect(422))).toEqual(['phone:already_registered', 'email:already_registered']);
  });

  it('refuses a non-Rwandan or non-mobile number', async () => {
    for (const phone of ['+254712345678', '+256772123456', '+250252123456', '0751234567']) {
      expect(fields(await register(base({ phone })).expect(422))).toEqual(['phone:custom']);
    }
  });

  it('needs the 18+ declaration (NFR-CMP-10)', async () => {
    expect(fields(await register(base({ phone: nextPhone(), age_18: false })).expect(422))).toEqual(['age_18:invalid_value']);
    const { age_18: _omit, ...without } = base({ phone: nextPhone() });
    expect(fields(await register(without).expect(422))).toEqual(['age_18:invalid_value']);
  });

  it('needs the current terms and privacy versions, and records the ones accepted (NFR-CMP-01)', async () => {
    const res = await register(base({ phone: nextPhone(), terms_version: 'old', privacy_version: 'old' })).expect(422);
    expect(fields(res)).toEqual(['terms_version:stale_version', 'privacy_version:stale_version']);
  });

  it('records marketing consent separately, as given (NFR-CMP-01)', async () => {
    const res = await register(base({ phone: nextPhone(), marketing_sms: true, marketing_email: false })).expect(201);
    const rows = await q<{ purpose: string; granted: boolean }>(
      `SELECT purpose, granted FROM identity.consents WHERE user_id = $1 AND purpose LIKE 'marketing%' ORDER BY purpose`, [res.body.user_id]);
    expect(rows).toEqual([{ purpose: 'marketing_email', granted: false }, { purpose: 'marketing_sms', granted: true }]);
  });

  it('collects only what sign-up needs (NFR-CMP-04)', async () => {
    expect(fields(await register(base({ phone: nextPhone(), date_of_birth: '2000-01-01' })).expect(422))).toEqual(['(body):unrecognized_keys']);
    expect(fields(await register(base({ phone: nextPhone(), organisation_name: 'Shop' })).expect(422))).toEqual(['organisation_name:custom']);
    expect(fields(await register(base({ phone: nextPhone(), account_type: 'seller' })).expect(422))).toEqual(['organisation_name:custom']);
  });

  it('needs a contact, a usable password, a name and a known account type', async () => {
    expect(fields(await register(base()).expect(422))).toEqual(['phone:custom']);
    expect(fields(await register(base({ phone: nextPhone(), password: 'short' })).expect(422))).toEqual(['password:too_small']);
    expect(fields(await register(base({ phone: nextPhone(), full_name: '  ' })).expect(422))).toEqual(['full_name:too_small']);
    expect(fields(await register(base({ phone: nextPhone(), account_type: 'admin' })).expect(422))).toEqual(['account_type:invalid_value']);
    expect(fields(await register(base({ email: 'not-an-email' })).expect(422))).toEqual(['email:invalid_format']);
  });

  it('writes nothing when it is refused', async () => {
    const phone = nextPhone();
    await register(base({ phone, terms_version: 'old' })).expect(422);
    expect(await q('SELECT 1 FROM identity.users WHERE phone_e164 = $1', [phone])).toEqual([]);
  });
});

describe('phone verification (TC-PLT-02)', () => {
  const requestCode = (phone: string) => http().post('/api/v1/auth/otp/request').send({ phone });
  const verify = (phone: string, code: string) => http().post('/api/v1/auth/otp/verify').send({ phone, code });
  const verifiedAt = async (phone: string) => (await q<{ v: Date | null }>('SELECT phone_verified_at AS v FROM identity.users WHERE phone_e164 = $1', [phone]))[0]?.v ?? null;
  const signUp = async () => {
    const phone = nextPhone();
    await register(base({ phone })).expect(201);
    return phone;
  };
  const codeFor = (phone: string) => sender.sent.filter((m) => m.to === phone).at(-1)?.params.code ?? '';
  const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

  it('marks the phone verified with the right code, then refuses the code again', async () => {
    const phone = await signUp();
    await requestCode(phone).expect(202);
    expect(sender.sent.at(-1)).toMatchObject({ channel: 'sms', to: phone, template: 'otp_verify_phone' });
    const code = codeFor(phone);
    expect(fields(await verify(phone, wrong(code)).expect(422))).toEqual(['code:invalid_code']);
    expect(await verifiedAt(phone)).toBeNull();
    expect((await verify(phone, code).expect(200)).body).toEqual({ phone_verified: true });
    expect(await verifiedAt(phone)).not.toBeNull();
    expect(fields(await verify(phone, code).expect(422))).toEqual(['code:invalid_code']);
  });

  it('refuses an expired code', async () => {
    const phone = await signUp();
    vi.useFakeTimers({ toFake: ['Date'] });
    await requestCode(phone).expect(202);
    vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
    await verify(phone, codeFor(phone)).expect(422);
    expect(await verifiedAt(phone)).toBeNull();
  });

  it('accepts the number however it is written', async () => {
    const phone = await signUp();
    const local = `0${phone.slice(4)}`;
    await requestCode(local).expect(202);
    await verify(`${local.slice(0, 4)} ${local.slice(4)}`, codeFor(phone)).expect(200);
  });

  it('answers the same for unknown and verified numbers, without sending', async () => {
    const before = sender.sent.length;
    await requestCode('+250799999999').expect(202);
    const phone = await signUp();
    await requestCode(phone).expect(202);
    await verify(phone, codeFor(phone)).expect(200);
    const sent = sender.sent.length;
    await new Promise((r) => setTimeout(r, 0));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 61_000);
    await requestCode(phone).expect(202);
    expect(sender.sent.length).toBe(sent);
    expect(sent).toBe(before + 1);
  });

  it('limits code requests per number, known or not', async () => {
    const phone = await signUp();
    await requestCode(phone).expect(202);
    const refused = await requestCode(phone).expect(429);
    expect(refused.body.code).toBe('rate_limited');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    await requestCode('+250798888888').expect(202);
    await requestCode('+250798888888').expect(429);
  });

  it('refuses a number that is not Rwandan', async () => {
    expect(fields(await requestCode('+254712345678').expect(422))).toEqual(['phone:custom']);
    expect(fields(await verify('+254712345678', '123456').expect(422))).toEqual(['phone:custom']);
  });
});
