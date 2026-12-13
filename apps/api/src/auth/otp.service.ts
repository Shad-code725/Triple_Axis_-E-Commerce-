import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { rateLimited } from '../common/errors';
import { MESSAGE_SENDER, type MessageSender, type MessageTemplate } from '../messages/message-sender';
import { REDIS_CLIENT, type RedisClient } from '../redis/redis.service';
import { AUTH_CONFIG, type AuthConfig } from './auth.config';

// One-time codes (FR-PLT-02, FR-PLT-03, NFR-SEC-03; ADR 0007): six digits, kept hashed in Redis for a
// short time, single use, void after too many wrong guesses. Sending is limited per phone or email.
// A new code replaces the previous one for the same purpose and target.
export type OtpPurpose = 'verify_phone' | 'reset_password';

const TEMPLATES: Record<OtpPurpose, MessageTemplate> = {
  verify_phone: 'otp_verify_phone',
  reset_password: 'otp_reset_password',
};

interface StoredCode {
  salt: string;
  hash: string;
  attempts: number;
  expiresAt: number;
}

export type OtpTarget = { channel: 'sms'; phone: string } | { channel: 'email'; email: string };

const address = (t: OtpTarget) => (t.channel === 'sms' ? t.phone : t.email.toLowerCase());
const codeKey = (purpose: OtpPurpose, t: OtpTarget) => `otp:${purpose}:${address(t)}`;
const digest = (salt: string, code: string) => createHash('sha256').update(`${salt}:${code}`).digest('base64url');

@Injectable()
export class OtpService {
  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: RedisClient,
    @Inject(MESSAGE_SENDER) private readonly sender: MessageSender,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
  ) {}

  // Counts a send against the address's limits, or throws rate_limited with Retry-After. The limits count
  // every purpose together, so a phone number cannot be flooded by alternating them. Routes call it on
  // their own when they decide not to send, so a refusal looks the same for known and unknown addresses.
  async throttle(target: OtpTarget): Promise<void> {
    const to = address(target);
    const minute = await this.redis.incr(`otp-sends:minute:${to}`, 60_000);
    if (minute.count > this.config.otpPerMinute) throw rateLimited(minute.ttlMs, 'Wait before asking for another code.');
    const hour = await this.redis.incr(`otp-sends:hour:${to}`, 3_600_000);
    if (hour.count > this.config.otpPerHour) throw rateLimited(hour.ttlMs, 'Too many codes for this address. Try again later.');
  }

  // Sends a fresh code, or throws rate_limited with Retry-After.
  async issue(purpose: OtpPurpose, target: OtpTarget, locale: 'en' | 'rw' | 'fr' = 'en'): Promise<void> {
    await this.throttle(target);
    const to = address(target);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const salt = randomBytes(16).toString('base64url');
    const stored: StoredCode = { salt, hash: digest(salt, code), attempts: 0, expiresAt: Date.now() + this.config.otpTtlMs };
    await this.redis.set(codeKey(purpose, target), JSON.stringify(stored), this.config.otpTtlMs);
    await this.sender.send({ channel: target.channel, to, template: TEMPLATES[purpose], params: { code }, locale });
  }

  // True once for the right code. Wrong, expired, reused and voided codes are all false.
  async verify(purpose: OtpPurpose, target: OtpTarget, code: string): Promise<boolean> {
    const key = codeKey(purpose, target);
    const raw = await this.redis.get(key);
    if (raw === null) return false;
    const stored = JSON.parse(raw) as StoredCode;
    const left = stored.expiresAt - Date.now();
    if (left <= 0) {
      await this.redis.del([key]);
      return false;
    }
    const expected = Buffer.from(stored.hash);
    const sent = Buffer.from(digest(stored.salt, /^\d{6}$/.test(code) ? code : 'invalid'));
    if (expected.length === sent.length && timingSafeEqual(expected, sent)) {
      // Single use: a second verify finds nothing. del answers 0 if a concurrent verify took it first.
      return (await this.redis.del([key])) === 1;
    }
    const attempts = stored.attempts + 1;
    if (attempts >= this.config.otpMaxAttempts) await this.redis.del([key]);
    else await this.redis.set(key, JSON.stringify({ ...stored, attempts }), left);
    return false;
  }
}
