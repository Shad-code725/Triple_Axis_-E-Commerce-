import { Module } from '@nestjs/common';
import { HealthController } from './health/health.controller';

// Domain modules (identity, catalog, orders, payments, rfq, notifications, ai gateway, admin, reporting)
// are added here as they are built (Architecture section 3).
@Module({
  controllers: [HealthController],
})
export class AppModule {}
