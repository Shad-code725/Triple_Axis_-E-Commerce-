import 'reflect-metadata';
import type { INestApplication, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import type { Pool } from 'pg';
import { configureApp } from '../app';
import { AppModule } from '../app.module';
import { type Principal, SESSION_RESOLVER, type SessionResolver } from '../common/session';
import { DB_POOL } from '../db/database.service';
import { DOCUMENT_CHECK_INTERVAL } from '../documents/checker';
import { RATE_LIMIT_CONFIG, type RateLimitConfig, rateLimitConfigFromEnv } from '../rate-limit/rate-limit';
import { REDIS_CLIENT, type RedisClient } from '../redis/redis.service';
import { memoryRedis } from './memory-redis';

export const TEST_USER_HEADER = 'X-Test-User';

// Stands in for session cookies in tests about other things: the caller is whoever X-Test-User names.
export class HeaderSessionResolver implements SessionResolver {
  constructor(private readonly principals: Record<string, Principal>) {}

  resolve(req: Request): Promise<Principal | null> {
    const name = req.get(TEST_USER_HEADER);
    return Promise.resolve(name === undefined ? null : (this.principals[name] ?? null));
  }
}

// A Redis that always answers. Pass another to createTestApp to test Redis being down.
export const upRedis = (): RedisClient => memoryRedis();

export async function createTestApp(options: {
  pool: Pool;
  principals?: Record<string, Principal>;
  controllers?: Type[];
  redis?: RedisClient;
  // 'cookie' keeps the real session resolver (src/sessions); the default names the caller with X-Test-User.
  sessions?: 'header' | 'cookie';
  rateLimits?: Partial<RateLimitConfig>;
  // Other providers to replace, such as the object store and the scanner (testing/memory-objects.ts).
  overrides?: Array<[token: unknown, value: unknown]>;
}): Promise<INestApplication> {
  let builder = Test.createTestingModule({
    imports: [AppModule],
    controllers: options.controllers ?? [],
  })
    .overrideProvider(DB_POOL)
    .useValue(options.pool)
    .overrideProvider(REDIS_CLIENT)
    .useValue(options.redis ?? upRedis())
    .overrideProvider(RATE_LIMIT_CONFIG)
    .useValue({ ...rateLimitConfigFromEnv({}), ...options.rateLimits });
  if (options.sessions !== 'cookie') {
    builder = builder.overrideProvider(SESSION_RESOLVER).useValue(new HeaderSessionResolver(options.principals ?? {}));
  }
  // The document checker runs only when a test calls it (DocumentChecker.runOnce), never on a timer.
  builder = builder.overrideProvider(DOCUMENT_CHECK_INTERVAL).useValue(0);
  for (const [token, value] of options.overrides ?? []) builder = builder.overrideProvider(token as symbol).useValue(value);
  const moduleRef = await builder.compile();
  const app = configureApp(moduleRef.createNestApplication({ logger: false }));
  await app.init();
  return app;
}
