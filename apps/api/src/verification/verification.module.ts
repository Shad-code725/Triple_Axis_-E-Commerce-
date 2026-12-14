import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { StaffVerificationController } from './staff-verification.controller';
import { StaffVerificationService } from './staff-verification.service';
import { OrganisationCasesController, VerificationCasesController } from './verification.controller';
import { VerificationService } from './verification.service';

// Identity module, verification: the owner's cases and documents, and the officer's queue and decisions
// (FR-PLT-07, FR-PLT-08, FR-PLT-43; ADR 0008).
@Module({
  imports: [DocumentsModule],
  controllers: [OrganisationCasesController, VerificationCasesController, StaffVerificationController],
  providers: [VerificationService, StaffVerificationService],
})
export class VerificationModule {}
