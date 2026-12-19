import { Body, Controller, Get, Param, Post, Res, StreamableFile } from '@nestjs/common';
import { Req } from '@nestjs/common';
import { isUuid } from '@mercado-atlas/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { SignedIn, Staff } from '../common/access';
import { ApiError } from '../common/errors';
import type { ApiRequest } from '../common/request-context';
import { ZodBodyPipe } from '../common/validation';
import { currentDb } from '../db/database.service';
import { DOCUMENT_TYPES, IMAGE_TYPES } from './documents.config';
import { EXTENSION } from './file-type';
import { DocumentIntake, type UploadTicket } from './intake.service';

const UploadBody = z.discriminatedUnion('purpose', [
  z.object({ purpose: z.literal('verification_document'), content_type: z.enum(DOCUMENT_TYPES), size_bytes: z.number().int().positive() }).strict(),
  // A product photo (ADR 0009); it joins a product through POST /seller/products/{id}/images.
  z.object({ purpose: z.literal('product_image'), content_type: z.enum(IMAGE_TYPES), size_bytes: z.number().int().positive() }).strict(),
]);

// A signed upload URL into quarantine (DB spec 10.1, File uploads; ADR 0008). Not in the spec's catalogue,
// which has the client upload through a signed URL but names no route that issues one; listed in
// docs/api/additions.json. The file joins a case through POST /verification-cases/{id}/documents (task 4).
@Controller('uploads')
export class UploadsController {
  constructor(private readonly intake: DocumentIntake) {}

  @Post() @SignedIn()
  async create(@Req() req: ApiRequest, @Body(new ZodBodyPipe(UploadBody)) b: z.infer<typeof UploadBody>): Promise<UploadTicket> {
    const photo = b.purpose === 'product_image';
    const max = photo ? this.intake.imageMaxBytes : this.intake.maxBytes;
    if (b.size_bytes > max) {
      throw new ApiError('validation_failed', undefined, [
        { field: 'size_bytes', code: 'too_big', message: `A ${photo ? 'photo' : 'document'} can be at most ${max} bytes.` },
      ]);
    }
    return this.intake.issueUpload(req.principal?.userId ?? '', b.content_type, b.size_bytes, new Date(), max);
  }
}

interface FileRow {
  id: string;
  case_id: string;
  doc_type: string;
  storage_key: string;
  content_type: 'application/pdf' | 'image/jpeg' | 'image/png';
  data_key_enc: Buffer;
  key_version: number;
}

// A verification officer opens a stored document (ADR 0008: officers view documents through the API only,
// never through a link to the store). Each view is audited. Runs as app_service.
@Controller('staff/documents')
@Staff(['verification_officer'])
export class StaffDocumentsController {
  constructor(
    private readonly intake: DocumentIntake,
    private readonly audit: AuditService,
  ) {}

  @Get(':id/file')
  async file(@Param('id') id: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    if (!isUuid(id)) throw new ApiError('not_found');
    const rows = await currentDb().query<FileRow>(
      `SELECT id, case_id, doc_type, storage_key, content_type, data_key_enc, key_version
         FROM identity.documents WHERE id = $1 AND scan_status = 'clean'`,
      [id],
    );
    const doc = rows.rows[0];
    if (doc === undefined) throw new ApiError('not_found');
    const body = await this.intake.read(doc);
    await this.audit.record({ action: 'document.viewed', subjectType: 'document', subjectId: doc.id, details: { case_id: doc.case_id, doc_type: doc.doc_type } });
    res.setHeader('Content-Type', doc.content_type);
    res.setHeader('Content-Disposition', `inline; filename="${doc.doc_type}.${EXTENSION[doc.content_type]}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Shown in the officer's browser, never run: no scripts, forms or plugins from the file.
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
    return new StreamableFile(body);
  }
}
