import 'reflect-metadata';
import type { INestApplication, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import type { Pool } from 'pg';
import { configureApp } from '../app';
import { AppModule } from '../app.module';
import { type Principal, SESSION_RESOLVER, type SessionResolver } from '../common/session';
import { DB_POOL } from '../db/database.service';

export const TEST_USER_HEADER = 'X-Test-User';

// Stands in for Sprint 2's session cookies: the caller is whoever X-Test-User names.
export class HeaderSessionResolver implements SessionResolver {
  constructor(private readonly principals: Record<string, Principal>) {}

  resolve(req: Request): Promise<Principal | null> {
    const name = req.get(TEST_USER_HEADER);
    return Promise.resolve(name === undefined ? null : (this.principals[name] ?? null));
  }
}

export async function createTestApp(options: {
  pool: Pool;
  principals?: Record<string, Principal>;
  controllers?: Type[];
}): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
    controllers: options.controllers ?? [],
  })
    .overrideProvider(DB_POOL)
    .useValue(options.pool)
    .overrideProvider(SESSION_RESOLVER)
    .useValue(new HeaderSessionResolver(options.principals ?? {}))
    .compile();
  const app = configureApp(moduleRef.createNestApplication({ logger: false }));
  await app.init();
  return app;
}
