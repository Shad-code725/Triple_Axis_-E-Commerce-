import { Module } from '@nestjs/common';
import { UploadsController, StaffDocumentsController } from './documents.controller';
import { checkIntervalFromEnv, DOCUMENT_CHECK_INTERVAL, DocumentChecker } from './checker';
import { DOCUMENTS_CONFIG, type DocumentsConfig, documentsConfigFromEnv } from './documents.config';
import { FieldCipher } from './envelope';
import { DocumentIntake } from './intake.service';
import { OBJECT_STORE, S3ObjectStore } from './object-store';
import { ClamdScanner, NoScanner, SCANNER } from './scanner';

// KYB documents: upload, checks, encrypted storage and the officer's view (ADR 0008, NFR-SEC-01).
@Module({
  controllers: [UploadsController, StaffDocumentsController],
  providers: [
    { provide: DOCUMENTS_CONFIG, useFactory: () => documentsConfigFromEnv() },
    { provide: OBJECT_STORE, useFactory: (c: DocumentsConfig) => new S3ObjectStore(c.s3), inject: [DOCUMENTS_CONFIG] },
    { provide: SCANNER, useFactory: (c: DocumentsConfig) => (c.clamav === null ? new NoScanner() : new ClamdScanner(c.clamav)), inject: [DOCUMENTS_CONFIG] },
    { provide: FieldCipher, useFactory: (c: DocumentsConfig) => new FieldCipher(c.key), inject: [DOCUMENTS_CONFIG] },
    { provide: DOCUMENT_CHECK_INTERVAL, useFactory: () => checkIntervalFromEnv() },
    DocumentIntake,
    DocumentChecker,
  ],
  exports: [DocumentIntake, DocumentChecker, FieldCipher],
})
export class DocumentsModule {}
