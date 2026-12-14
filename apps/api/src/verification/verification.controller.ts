import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { isUuid } from '@mercado-atlas/shared';
import { z } from 'zod';
import { Member, ORGANISATION_HEADER } from '../common/access';
import { ApiError } from '../common/errors';
import type { ApiRequest } from '../common/request-context';
import { ZodBodyPipe } from '../common/validation';
import { type CaseView, type DocumentView, VerificationService } from './verification.service';

const SubmitBody = z.object({ level: z.enum(['basic', 'full']).optional() }).strict();

const AttachBody = z
  .object({
    doc_type: z.enum(['registration', 'tin', 'owner_id', 'premises_photo', 'authorisation_letter']),
    storage_key: z.string().min(1).max(200),
    sha256: z.string().regex(/^[0-9a-fA-F]{64}$/, 'sha256 is the file\'s SHA-256 as 64 hex characters.'),
    // The date a document such as an ID stops being valid (ADR 0008: recorded; expiry acts later).
    expires_on: z.iso.date().optional(),
  })
  .strict();

function orgOf(req: ApiRequest, id: string): string {
  if (!isUuid(id) || id.toLowerCase() !== req.orgId) {
    throw new ApiError('forbidden', `The path names a different organisation from ${ORGANISATION_HEADER}.`);
  }
  return req.orgId;
}

function caseId(id: string): string {
  if (!isUuid(id)) throw new ApiError('not_found');
  return id.toLowerCase();
}

// DB spec 11.1: POST /organisations/{id}/verification-cases (Owner).
@Controller('organisations')
export class OrganisationCasesController {
  constructor(private readonly verification: VerificationService) {}

  @Post(':id/verification-cases') @Member(['owner']) @HttpCode(201)
  submit(@Req() req: ApiRequest, @Param('id') id: string, @Body(new ZodBodyPipe(SubmitBody)) b: z.infer<typeof SubmitBody>): Promise<CaseView> {
    return this.verification.submit(orgOf(req, id), b.level);
  }
}

// DB spec 11.1: GET /verification-cases/{id} and POST /verification-cases/{id}/documents (Owner), plus
// POST /verification-cases/{id}/resubmit (ADR 0008, listed in docs/api/additions.json). The case must belong
// to the organisation X-Organisation-Id names; row-level security hides any other.
@Controller('verification-cases')
export class VerificationCasesController {
  constructor(private readonly verification: VerificationService) {}

  @Get(':id') @Member(['owner'])
  get(@Param('id') id: string): Promise<CaseView> {
    return this.verification.get(caseId(id));
  }

  @Post(':id/documents') @Member(['owner']) @HttpCode(201)
  attach(@Req() req: ApiRequest, @Param('id') id: string, @Body(new ZodBodyPipe(AttachBody)) b: z.infer<typeof AttachBody>): Promise<DocumentView> {
    return this.verification.attach(caseId(id), req.orgId ?? '', req.principal?.userId ?? '', b);
  }

  @Post(':id/resubmit') @Member(['owner']) @HttpCode(200)
  resubmit(@Param('id') id: string): Promise<CaseView> {
    return this.verification.resubmit(caseId(id));
  }
}
