import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { CSRF_HEADER } from '../sessions/session.service';

// Signs real accounts up and in through the API, for tests that need cookie sessions.
export const TEST_PASSWORD = 'test account password';

export interface TestAccount {
  userId: string;
  organisationId: string | null;
  phone: string;
  email: string;
  cookie: string;
  csrf: string;
}

let counter = 0;

export async function signUpAndIn(
  app: INestApplication,
  accountType: 'shopper' | 'business_buyer' | 'enterprise' | 'seller' = 'shopper',
): Promise<TestAccount> {
  counter += 1;
  const n = String(1_000_000 + ((process.pid * 7919 + counter) % 1_000_000)).slice(1);
  const phone = `+25079${n}${counter % 10}`;
  const email = `account${n}${counter}@example.test`;
  const http = request(app.getHttpServer());
  const registered = await http
    .post('/api/v1/auth/register')
    .send({
      account_type: accountType,
      full_name: `Test ${accountType} ${counter}`,
      phone,
      email,
      password: TEST_PASSWORD,
      terms_version: 'draft',
      privacy_version: 'draft',
      age_18: true,
      ...(accountType === 'shopper' ? {} : { organisation_name: `Test ${accountType} ${counter} Ltd` }),
    })
    .expect(201);
  const signedIn = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ phone, password: TEST_PASSWORD }).expect(200);
  const cookie = String(signedIn.headers['set-cookie']).split(';')[0] ?? '';
  return { userId: registered.body.user_id, organisationId: registered.body.organisation_id, phone, email, cookie, csrf: signedIn.body.csrf_token };
}

// A request as the account, with its cookie, CSRF token and, if given, organisation.
export function as(app: INestApplication, account: TestAccount, method: 'get' | 'post' | 'patch' | 'delete', path: string, org?: string | null) {
  const req = request(app.getHttpServer())[method](`/api/v1/${path}`).set('Cookie', account.cookie).set(CSRF_HEADER, account.csrf);
  if (org !== undefined && org !== null) req.set('X-Organisation-Id', org);
  return req;
}
