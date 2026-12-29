import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { CatalogModule } from './catalog/catalog.module';
import { OpenApiModule } from './openapi/openapi.module';
import { OrdersModule } from './orders/orders.module';
import { ReportingModule } from './reporting/reporting.module';
import { DocumentsModule } from './documents/documents.module';
import { AccessGuard } from './common/access';
import { IdempotencyInterceptor } from './common/idempotency';
import { ProblemFilter } from './common/problem.filter';
import { DatabaseModule } from './db/database.module';
import { TransactionInterceptor } from './db/transaction.interceptor';
import { HealthController } from './health/health.controller';
import { MeModule } from './me/me.module';
import { MessagesModule } from './messages/messages.module';
import { OrganisationsModule } from './organisations/organisations.module';
import { RATE_LIMIT_CONFIG, RateLimitGuard, rateLimitConfigFromEnv } from './rate-limit/rate-limit';
import { RedisModule } from './redis/redis.module';
import { SessionModule } from './sessions/session.module';
import { VerificationModule } from './verification/verification.module';
import { SuspensionModule } from './suspension/suspension.module';

// Domain modules (identity, catalog, orders, payments, rfq, notifications, ai gateway, admin, reporting)
// are added here as they are built (Architecture section 3).
@Module({
  imports: [DatabaseModule, RedisModule, SessionModule, MessagesModule, AuditModule, AuthModule, MeModule, OrganisationsModule, DocumentsModule, VerificationModule, SuspensionModule, CatalogModule, OrdersModule, ReportingModule, OpenApiModule],
  controllers: [HealthController],
  providers: [
    { provide: RATE_LIMIT_CONFIG, useFactory: () => rateLimitConfigFromEnv() },
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: APP_GUARD, useClass: AccessGuard },
    { provide: APP_INTERCEPTOR, useClass: TransactionInterceptor },
    { provide: APP_FILTER, useClass: ProblemFilter },
    IdempotencyInterceptor,
  ],
})
export class AppModule {}
