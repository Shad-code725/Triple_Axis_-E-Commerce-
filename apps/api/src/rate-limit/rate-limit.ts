import { createHash } from 'node:crypto';
import { type CanActivate, type ExecutionContext, Inject, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { rateLimited } from '../common/errors';
import type { ApiRequest } from '../common/request-context';
import { REDIS_CLIENT, type RedisClient } from '../redis/redis.service';
import { sessionToken } from '../sessions/session.service';

// Per-IP and per-session request buckets (DB spec 10.1 "Rate limits"). Every route is in the default
// policy unless it names a tighter one; health probes opt out. Each bucket is a one-minute fixed window.
// The numbers are configuration until load testing sets them (DB spec 10.1).
export type RateLimitPolicy = 'default' | 'auth';

export const RATE_LIMIT = 'mercado-atlas:rate-limit';
export const RateLimit = (policy: RateLimitPolicy) => SetMetadata(RATE_LIMIT, policy);
export const NoRateLimit = () => SetMetadata(RATE_LIMIT, 'none');

export type RateLimitConfig = Record<RateLimitPolicy, number>;
export const RATE_LIMIT_CONFIG = Symbol('RATE_LIMIT_CONFIG');

export function rateLimitConfigFromEnv(env: NodeJS.ProcessEnv = process.env): RateLimitConfig {
  const perMinute = (name: string, fallback: number) => {
    const value = env[name] === undefined || env[name] === '' ? fallback : Number(env[name]);
    if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive whole number`);
    return value;
  };
  return {
    default: perMinute('RATE_LIMIT_DEFAULT_PER_MINUTE', 300),
    auth: perMinute('RATE_LIMIT_AUTH_PER_MINUTE', 20),
  };
}

const WINDOW_MS = 60_000;

// Runs before the access guard, so a flood is refused before any session or database work.
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(REDIS_CLIENT) private readonly redis: RedisClient,
    @Inject(RATE_LIMIT_CONFIG) private readonly config: RateLimitConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const policy =
      this.reflector.getAllAndOverride<RateLimitPolicy | 'none' | undefined>(RATE_LIMIT, [context.getHandler(), context.getClass()]) ??
      'default';
    if (policy === 'none') return true;
    const req = context.switchToHttp().getRequest<ApiRequest>();
    const res = context.switchToHttp().getResponse<Response>();
    const limit = this.config[policy];

    const keys = [`rate:${policy}:ip:${req.ip ?? 'unknown'}`];
    const token = sessionToken(req.get('cookie'));
    if (token !== undefined) keys.push(`rate:${policy}:session:${createHash('sha256').update(token).digest('base64url')}`);
    const buckets = await Promise.all(keys.map((k) => this.redis.incr(k, WINDOW_MS)));

    // Report the bucket closest to its limit.
    const tightest = buckets.reduce((a, b) => (b.count > a.count || (b.count === a.count && b.ttlMs > a.ttlMs) ? b : a));
    const resetSeconds = Math.max(1, Math.ceil(tightest.ttlMs / 1000));
    res.setHeader('RateLimit-Limit', String(limit));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, limit - tightest.count)));
    res.setHeader('RateLimit-Reset', String(resetSeconds));
    if (tightest.count > limit) throw rateLimited(tightest.ttlMs);
    return true;
  }
}
