import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { type APIRequestContext, expect, type Page } from '@playwright/test';
import { Client } from 'pg';

export const PASSWORD = 'end to end password';
let n = 0;

// A fresh MTN number per test, so the one-code-a-minute limit never meets an earlier test's number.
export function newPhone(): string {
  n += 1;
  const tail = String((Date.now() * 10 + n) % 10_000_000).padStart(7, '0');
  return `078${tail}`;
}
export const e164 = (local: string) => `+250${local.slice(1)}`;

// The last code the development sender logged for this address (src/messages, MESSAGE_SENDER=dev).
export async function codeSentTo(to: string, template: 'otp_verify_phone' | 'otp_reset_password'): Promise<string> {
  const log = process.env.API_LOG;
  if (log === undefined) throw new Error('Set API_LOG to the file the API writes its output to');
  let found: string | undefined;
  await expect
    .poll(() => {
      const pattern = new RegExp(`to ${to.replace('+', '\\+')}: ${template} \\{"code":"(\\d{6})"`, 'g');
      const matches = [...readFileSync(log, 'utf8').matchAll(pattern)];
      found = matches.at(-1)?.[1];
      return found;
    })
    .toBeTruthy();
  return found ?? '';
}

// RFC 6238, as the API checks it: SHA-1, 6 digits, 30-second steps.
export function totp(base32Secret: string, offsetSteps = 0): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of base32Secret.replace(/\s/g, '').toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offsetSteps));
  const mac = createHmac('sha1', key).update(counter).digest();
  const offset = (mac[mac.length - 1] ?? 0) & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

// An account made through the API, for tests about sign-in rather than sign-up.
export async function registerByApi(request: APIRequestContext, accountType = 'shopper', organisationName = 'End To End Ltd'): Promise<{ phone: string; userId: string }> {
  const phone = newPhone();
  const res = await request.post('/api/v1/auth/register', {
    data: {
      account_type: accountType,
      full_name: 'End To End',
      phone,
      password: PASSWORD,
      terms_version: 'draft',
      privacy_version: 'draft',
      age_18: true,
      ...(accountType === 'shopper' ? {} : { organisation_name: organisationName }),
    },
  });
  expect(res.status()).toBe(201);
  return { phone, userId: ((await res.json()) as { user_id: string }).user_id };
}

// The local database as its owner, for setting up what no screen does (staff roles, aged cases).
export async function withDb<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL ?? 'postgres://mercado_owner:mercado_owner@127.0.0.1:5432/mercado' });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

export async function grantStaff(userId: string, role: 'admin' | 'verification_officer'): Promise<void> {
  await withDb((db) => db.query(`INSERT INTO identity.staff_roles (user_id, role) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [userId, role]));
}

export const grantAdmin = (userId: string) => grantStaff(userId, 'admin');

export async function signInWithPassword(page: Page, phone: string, next?: string): Promise<void> {
  await page.goto(next === undefined ? '/sign-in' : `/sign-in?next=${encodeURIComponent(next)}`);
  await page.getByLabel('Mobile number or email').fill(phone);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

// A new admin, signed in: password, then the first authenticator and its recovery codes (NFR-SEC-03).
export async function signInAsNewAdmin(page: Page, request: APIRequestContext, next = '/admin'): Promise<{ userId: string }> {
  const { phone, userId } = await registerByApi(request);
  await grantAdmin(userId);
  await signInWithPassword(page, phone, next);
  const key = (await page.getByTestId('setup-key').textContent()) ?? '';
  await page.getByLabel('Code from your app').fill(totp(key));
  await page.getByRole('button', { name: 'Finish setting up' }).click();
  await page.getByRole('button', { name: 'I have saved them, continue' }).click();
  await page.waitForURL((url) => url.pathname + url.search === next);
  return { userId };
}

// A new verification officer, signed in with a password (officers have no required second factor).
export async function signInAsNewOfficer(page: Page, request: APIRequestContext, next = '/admin/verification'): Promise<{ userId: string }> {
  const { phone, userId } = await registerByApi(request);
  await grantStaff(userId, 'verification_officer');
  await signInWithPassword(page, phone, next);
  await page.waitForURL((url) => url.pathname === next);
  return { userId };
}
