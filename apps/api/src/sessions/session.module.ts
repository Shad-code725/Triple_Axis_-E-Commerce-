import { Global, Module } from '@nestjs/common';
import { SESSION_RESOLVER } from '../common/session';
import { SESSION_CONFIG, sessionConfigFromEnv } from './session.config';
import { RedisSessionResolver } from './session.resolver';
import { SessionService } from './session.service';

@Global()
@Module({
  providers: [
    { provide: SESSION_CONFIG, useFactory: sessionConfigFromEnv },
    SessionService,
    { provide: SESSION_RESOLVER, useClass: RedisSessionResolver },
  ],
  exports: [SessionService, SESSION_RESOLVER],
})
export class SessionModule {}
