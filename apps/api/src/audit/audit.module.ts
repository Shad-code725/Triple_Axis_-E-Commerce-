import { Global, Module } from '@nestjs/common';
import { AuditLogController } from './audit.controller';
import { AuditService } from './audit.service';

// Admin and audit module (Architecture section 3). Global: any module may call AuditService.record().
@Global()
@Module({
  controllers: [AuditLogController],
  providers: [AuditService],
  exports: [AuditService],
})
export class AuditModule {}
