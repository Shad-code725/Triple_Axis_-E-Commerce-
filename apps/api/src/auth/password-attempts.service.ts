import { Inject, Injectable } from '@nestjs/common';
import { rateLimited } from '../common/errors';
import { REDIS_CLIENT, type RedisClient } from '../redis/redis.service';
import { AUTH_CONFIG, type AuthConfig } from './auth.config';

// Wrong-password lockout per account (NFR-SEC-03, Architecture 5.1 "attempt limits and lockout").
// After the configured number of failures within the lockout window, the account refuses sign-in until
// the window ends, whatever password is sent. A successful sign-in clears the count.
@Injectable()
export class PasswordAttempts {
  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: RedisClient,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
  ) {}

  // Throws rate_limited with Retry-After while the account is locked.
  async assertOpen(userId: string): Promise<void> {
    const raw = await this.redis.get(`password-lock:${userId}`);
    if (raw !== null) throw rateLimited(Number(raw) - Date.now(), 'Too many wrong passwords. Try again later or reset your password.');
  }

  async failed(userId: string): Promise<void> {
    const { count } = await this.redis.incr(`password-failures:${userId}`, this.config.passwordLockoutMs);
    if (count >= this.config.passwordMaxFailures) {
      const until = Date.now() + this.config.passwordLockoutMs;
      await this.redis.set(`password-lock:${userId}`, String(until), this.config.passwordLockoutMs);
      await this.redis.del([`password-failures:${userId}`]);
    }
  }

  async succeeded(userId: string): Promise<void> {
    await this.redis.del([`password-failures:${userId}`]);
  }

  // After a password reset the new password works at once (TC-PLT-03).
  async clear(userId: string): Promise<void> {
    await this.redis.del([`password-failures:${userId}`, `password-lock:${userId}`]);
  }
}
