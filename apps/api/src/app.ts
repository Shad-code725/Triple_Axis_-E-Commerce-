import { INestApplication, RequestMethod } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { requestIdMiddleware } from './common/request-id.middleware';
import { securityHeadersMiddleware } from './common/security-headers.middleware';

// Every route sits under /api/v1; liveness and readiness stay outside the version prefix (DB spec 10.1, 11.6).
export const API_PREFIX = 'api/v1';

export function configureApp(app: INestApplication): INestApplication {
  // First in the chain, so every response (404s and body-parser failures included) carries X-Request-Id.
  app.use(requestIdMiddleware);
  app.use(securityHeadersMiddleware);
  app.setGlobalPrefix(API_PREFIX, {
    exclude: [
      { path: 'healthz', method: RequestMethod.GET },
      { path: 'readyz', method: RequestMethod.GET },
    ],
  });
  // Behind a load balancer the client address is in X-Forwarded-For. TRUST_PROXY_HOPS says how many proxies
  // to trust (1 behind one load balancer); with 0 the socket address is used, so the header cannot be forged.
  const express = app.getHttpAdapter().getInstance() as { set(name: string, value: unknown): void; disable(name: string): void };
  express.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS ?? 0));
  // No framework banner (ASVS V13.4; task 3).
  express.disable('x-powered-by');
  app.enableShutdownHooks();
  return app;
}

export async function createApp(): Promise<INestApplication> {
  return configureApp(await NestFactory.create(AppModule, { logger: ['error', 'warn', 'log'] }));
}
