import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../common/errors';
import { memoryRedis } from '../testing/memory-redis';
import { authConfigFromEnv } from './auth.config';
import { PasswordAttempts } from './password-attempts.service';

// Wrong-password lockout (NFR-SEC-03; ADR 0007: five failures, then fifteen minutes).
const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MINUTE = 60_000;
let attempts: PasswordAttempts;
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const locked = async () => attempts.assertOpen(USER).then(() => null, (e: unknown) => e as ApiError);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  attempts = new PasswordAttempts(memoryRedis(), authConfigFromEnv({}));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('password attempts', () => {
  it('locks the account for fifteen minutes after five failures', async () => {
    for (let i = 0; i < 4; i += 1) await attempts.failed(USER);
    expect(await locked()).toBeNull();
    await attempts.failed(USER);
    const e = await locked();
    expect(e?.code).toBe('rate_limited');
    expect(e?.retryAfterSeconds).toBe(15 * 60);
    later(14 * MINUTE);
    expect(await locked()).not.toBeNull();
    later(MINUTE + 1);
    expect(await locked()).toBeNull();
    await attempts.failed(USER);
    expect(await locked()).toBeNull();
  });

  it('forgets failures after a successful sign-in', async () => {
    for (let i = 0; i < 4; i += 1) await attempts.failed(USER);
    await attempts.succeeded(USER);
    for (let i = 0; i < 4; i += 1) await attempts.failed(USER);
    expect(await locked()).toBeNull();
  });

  it('forgets failures older than the window', async () => {
    for (let i = 0; i < 4; i += 1) await attempts.failed(USER);
    later(15 * MINUTE + 1);
    await attempts.failed(USER);
    expect(await locked()).toBeNull();
  });

  it('unlocks at once after a password reset', async () => {
    for (let i = 0; i < 5; i += 1) await attempts.failed(USER);
    expect(await locked()).not.toBeNull();
    await attempts.clear(USER);
    expect(await locked()).toBeNull();
  });
});
