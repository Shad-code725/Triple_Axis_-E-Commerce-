import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AuditModule } from './audit/audit.module';
import { AccessGuard } from './common/access';
import { IdempotencyInterceptor } from './common/idempotency';
import { ProblemFilter } from './common/problem.filter';
import { AnonymousSessionResolver, SESSION_RESOLVER } from './common/session';
import { DatabaseModule } from './db/database.module';
import { TransactionInterceptor } from './db/transaction.interceptor';
import { HealthController } from './health/health.controller';
import { RedisModule } from './redis/redis.module';

// Domain modules (identity, catalog, orders, payments, rfq, notifications, ai gateway, admin, reporting)
// are added here as they are built (Architecture section 3).
@Module({
  imports: [DatabaseModule, RedisModule, AuditModule],
  controllers: [HealthController],
  providers: [
    { provide: SESSION_RESOLVER, useClass: AnonymousSessionResolver },
    { provide: APP_GUARD, useClass: AccessGuard },
    { provide: APP_INTERCEPTOR, useClass: TransactionInterceptor },
    { provide: APP_FILTER, useClass: ProblemFilter },
    IdempotencyInterceptor,
  ],
})
export class AppModule {}
