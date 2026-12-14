import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { OrganisationCasesController, VerificationCasesController } from './verification.controller';
import { VerificationService } from './verification.service';

// Identity module, verification: the owner's cases and documents (FR-PLT-07, FR-PLT-08; ADR 0008).
@Module({ imports: [DocumentsModule], controllers: [OrganisationCasesController, VerificationCasesController], providers: [VerificationService] })
export class VerificationModule {}
