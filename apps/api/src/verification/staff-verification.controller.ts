import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { isUuid, parseUtcIso } from '@mercado-atlas/shared';
import { z } from 'zod';
import { Staff } from '../common/access';
import { ApiError } from '../common/errors';
import { type Page, parseListQuery } from '../common/pagination';
import type { ApiRequest } from '../common/request-context';
import { ZodBodyPipe } from '../common/validation';
import { type QueueCase, StaffVerificationService } from './staff-verification.service';

const DecisionBody = z
  .object({
    decision: z.enum(['approved', 'rejected', 'needs_info']),
    reason: z.string().trim().min(1).max(2000).optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.decision !== 'approved' && b.reason === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['reason'],
        message: b.decision === 'rejected' ? 'A rejection needs a written reason.' : 'Say what the owner needs to send.',
      });
    }
  });

function validCursor(c: Record<string, unknown> | null): { due_at: string; id: string } | null {
  if (c === null) return null;
  const { due_at: due, id } = c;
  if (typeof due === 'string' && typeof id === 'string' && isUuid(id)) {
    try {
      if (!Number.isNaN(parseUtcIso(due).getTime())) return { due_at: due, id };
    } catch {
      // fall through to the refusal
    }
  }
  throw new ApiError('invalid_query', undefined, [{ field: 'cursor', code: 'malformed', message: 'cursor is not one this API issued.' }]);
}

// DB spec 11.1: GET /staff/verification-cases and POST /staff/verification-cases/{id}/decision
// (Staff: verification officer).
@Controller('staff/verification-cases')
@Staff(['verification_officer'])
export class StaffVerificationController {
  constructor(private readonly staff: StaffVerificationService) {}

  @Get()
  queue(@Query() query: Record<string, unknown>): Promise<Page<QueueCase>> {
    const list = parseListQuery(query);
    return this.staff.queue(list.limit, validCursor(list.cursor));
  }

  @Post(':id/decision') @HttpCode(200)
  decide(@Req() req: ApiRequest, @Param('id') id: string, @Body(new ZodBodyPipe(DecisionBody)) b: z.infer<typeof DecisionBody>): Promise<QueueCase> {
    if (!isUuid(id)) throw new ApiError('not_found');
    return this.staff.decide(id.toLowerCase(), req.principal?.userId ?? '', b.decision, b.reason ?? null);
  }
}
