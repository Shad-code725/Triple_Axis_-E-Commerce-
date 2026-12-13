import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../common/errors';
import { DevMessageSender } from '../messages/message-sender';
import { memoryRedis } from '../testing/memory-redis';
import { authConfigFromEnv } from './auth.config';
import { OtpService, type OtpTarget } from './otp.service';

// One-time codes: FR-PLT-02 / TC-PLT-02 (right code verifies; wrong, expired and reused are refused),
// FR-PLT-03 (reset codes), NFR-SEC-03 (send and attempt limits). ADR 0007 values.
const PHONE: OtpTarget = { channel: 'sms', phone: '+250788123456' };
const MINUTE = 60_000;

let redis: ReturnType<typeof memoryRedis>;
let sender: DevMessageSender;
let otp: OtpService;
const lastCode = () => sender.sent.at(-1)?.params.code ?? '';
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  redis = memoryRedis();
  sender = new DevMessageSender();
  otp = new OtpService(redis, sender, authConfigFromEnv({}));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a code', () => {
  it('is six digits, sent to the target with the purpose template, and not kept in the clear', async () => {
    await otp.issue('verify_phone', PHONE, 'rw');
    expect(sender.sent.at(-1)).toMatchObject({ channel: 'sms', to: PHONE.phone, template: 'otp_verify_phone', locale: 'rw' });
    expect(lastCode()).toMatch(/^\d{6}$/);
    for (const key of redis.keys()) expect(String(await redis.get(key))).not.toContain(lastCode());
  });

  it('verifies once and is refused when reused (TC-PLT-02)', async () => {
    await otp.issue('verify_phone', PHONE);
    const code = lastCode();
    expect(await otp.verify('verify_phone', PHONE, code)).toBe(true);
    expect(await otp.verify('verify_phone', PHONE, code)).toBe(false);
  });

  it('is refused when wrong, and still works after a wrong guess (TC-PLT-02)', async () => {
    await otp.issue('verify_phone', PHONE);
    const code = lastCode();
    expect(await otp.verify('verify_phone', PHONE, wrong(code))).toBe(false);
    expect(await otp.verify('verify_phone', PHONE, 'abcdef')).toBe(false);
    expect(await otp.verify('verify_phone', PHONE, code)).toBe(true);
  });

  it('is void after five wrong guesses, even for the right code', async () => {
    await otp.issue('verify_phone', PHONE);
    const code = lastCode();
    for (let i = 0; i < 5; i += 1) expect(await otp.verify('verify_phone', PHONE, wrong(code))).toBe(false);
    expect(await otp.verify('verify_phone', PHONE, code)).toBe(false);
  });

  it('is refused after ten minutes (TC-PLT-02)', async () => {
    await otp.issue('verify_phone', PHONE);
    const code = lastCode();
    later(10 * MINUTE + 1);
    expect(await otp.verify('verify_phone', PHONE, code)).toBe(false);
  });

  it('works for its own purpose only', async () => {
    await otp.issue('reset_password', PHONE);
    const code = lastCode();
    expect(sender.sent.at(-1)?.template).toBe('otp_reset_password');
    expect(await otp.verify('verify_phone', PHONE, code)).toBe(false);
    expect(await otp.verify('reset_password', PHONE, code)).toBe(true);
  });

  it('is replaced by a newer one', async () => {
    await otp.issue('verify_phone', PHONE);
    const first = lastCode();
    later(MINUTE + 1);
    await otp.issue('verify_phone', PHONE);
    const second = lastCode();
    if (first !== second) expect(await otp.verify('verify_phone', PHONE, first)).toBe(false);
    expect(await otp.verify('verify_phone', PHONE, second)).toBe(true);
  });

  it('can be sent by email, ignoring the address case', async () => {
    await otp.issue('reset_password', { channel: 'email', email: 'Alice@Example.test' });
    expect(sender.sent.at(-1)).toMatchObject({ channel: 'email', to: 'alice@example.test' });
    expect(await otp.verify('reset_password', { channel: 'email', email: 'alice@example.TEST' }, lastCode())).toBe(true);
  });
});

describe('sending limits (NFR-SEC-03)', () => {
  const refused = async (work: Promise<void>) => {
    const e = await work.then(() => undefined, (x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    return e as ApiError;
  };

  it('allows one code a minute per address', async () => {
    await otp.issue('verify_phone', PHONE);
    const e = await refused(otp.issue('verify_phone', PHONE));
    expect(e.code).toBe('rate_limited');
    expect(e.retryAfterSeconds).toBeGreaterThan(0);
    expect(e.retryAfterSeconds).toBeLessThanOrEqual(60);
    await refused(otp.issue('reset_password', PHONE));
    await otp.issue('verify_phone', { channel: 'sms', phone: '+250788000000' });
    later(MINUTE + 1);
    await otp.issue('verify_phone', PHONE);
  });

  it('allows five codes an hour per address', async () => {
    for (let i = 0; i < 5; i += 1) {
      await otp.issue('verify_phone', PHONE);
      later(MINUTE + 1);
    }
    const e = await refused(otp.issue('verify_phone', PHONE));
    expect(e.retryAfterSeconds).toBeGreaterThan(50 * 60);
    expect(sender.sent).toHaveLength(5);
    later(60 * MINUTE);
    await otp.issue('verify_phone', PHONE);
  });
});
