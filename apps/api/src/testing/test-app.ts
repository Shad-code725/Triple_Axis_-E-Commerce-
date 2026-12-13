import 'reflect-metadata';
import type { INestApplication, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import type { Pool } from 'pg';
import { configureApp } from '../app';
import { AppModule } from '../app.module';
import { type Principal, SESSION_RESOLVER, type SessionResolver } from '../common/session';
import { DB_POOL } from '../db/database.service';
import { REDIS_CLIENT, type RedisClient } from '../redis/redis.service';

export const TEST_USER_HEADER = 'X-Test-User';

// Stands in for Sprint 2's session cookies: the caller is whoever X-Test-User names.
export class HeaderSessionResolver implements SessionResolver {
  constructor(private readonly principals: Record<string, Principal>) {}

  resolve(req: Request): Promise<Principal | null> {
    const name = req.get(TEST_USER_HEADER);
    return Promise.resolve(name === undefined ? null : (this.principals[name] ?? null));
  }
}

// A Redis that always answers. Pass another to createTestApp to test Redis being down.
export const upRedis: RedisClient = { ping: () => Promise.resolve('PONG'), close: () => Promise.resolve() };

export async function createTestApp(options: {
  pool: Pool;
  principals?: Record<string, Principal>;
  controllers?: Type[];
  redis?: RedisClient;
}): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
    controllers: options.controllers ?? [],
  })
    .overrideProvider(DB_POOL)
    .useValue(options.pool)
    .overrideProvider(REDIS_CLIENT)
    .useValue(options.redis ?? upRedis)
    .overrideProvider(SESSION_RESOLVER)
    .useValue(new HeaderSessionResolver(options.principals ?? {}))
    .compile();
  const app = configureApp(moduleRef.createNestApplication({ logger: false }));
  await app.init();
  return app;
}
