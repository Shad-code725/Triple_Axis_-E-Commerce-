import { INestApplication, RequestMethod } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { requestIdMiddleware } from './common/request-id.middleware';

// Every route sits under /api/v1; liveness and readiness stay outside the version prefix (DB spec 10.1, 11.6).
export const API_PREFIX = 'api/v1';

export function configureApp(app: INestApplication): INestApplication {
  // First in the chain, so every response (404s and body-parser failures included) carries X-Request-Id.
  app.use(requestIdMiddleware);
  app.setGlobalPrefix(API_PREFIX, {
    exclude: [
      { path: 'healthz', method: RequestMethod.GET },
      { path: 'readyz', method: RequestMethod.GET },
    ],
  });
  app.enableShutdownHooks();
  return app;
}

export async function createApp(): Promise<INestApplication> {
  return configureApp(await NestFactory.create(AppModule, { logger: ['error', 'warn', 'log'] }));
}
