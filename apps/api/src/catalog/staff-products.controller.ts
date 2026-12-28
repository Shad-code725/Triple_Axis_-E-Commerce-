import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import { isUuid, parseUtcIso } from '@mercado-atlas/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { Staff } from '../common/access';
import { ApiError } from '../common/errors';
import { type Page, parseListQuery } from '../common/pagination';
import type { ApiRequest } from '../common/request-context';
import { ZodBodyPipe } from '../common/validation';
import { ImagesService } from './images.service';
import { sendFile } from './products.controller';
import { type ReviewProduct, StaffProductsService } from './staff-products.service';

const DecisionBody = z
  .object({
    decision: z.enum(['approved', 'rejected']),
    note: z.string().trim().min(1).max(2000).optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.decision === 'rejected' && b.note === undefined) {
      ctx.addIssue({ code: 'custom', path: ['note'], message: 'Say what the seller needs to change.' });
    }
  });

const id = (raw: string): string => {
  if (!isUuid(raw)) throw new ApiError('not_found');
  return raw.toLowerCase();
};

function validCursor(c: Record<string, unknown> | null): { submitted_at: string; id: string } | null {
  if (c === null) return null;
  const { submitted_at: at, id: cid } = c;
  if (typeof at === 'string' && typeof cid === 'string' && isUuid(cid)) {
    try {
      if (!Number.isNaN(parseUtcIso(at).getTime())) return { submitted_at: at, id: cid };
    } catch {
      // fall through to the refusal
    }
  }
  throw new ApiError('invalid_query', undefined, [{ field: 'cursor', code: 'malformed', message: 'cursor is not one this API issued.' }]);
}

// DB spec 11: GET /staff/products ("Products awaiting review") and POST /staff/products/{id}/decision
// ("Approve or reject with a note"), Caller "Staff": admins (product owner, 28 December 2026). Sprint 5
// task 1 adds only this; flagging and holding listings (FR-PLT-19) come in Sprint 6.
@Controller('staff/products')
@Staff(['admin'])
export class StaffProductsController {
  constructor(
    private readonly review: StaffProductsService,
    private readonly images: ImagesService,
  ) {}

  @Get()
  queue(@Query() query: Record<string, unknown>): Promise<Page<ReviewProduct>> {
    const list = parseListQuery(query);
    return this.review.queue(list.limit, validCursor(list.cursor));
  }

  @Post(':id/decision') @HttpCode(200)
  decide(@Req() req: ApiRequest, @Param('id') pid: string, @Body(new ZodBodyPipe(DecisionBody)) b: z.infer<typeof DecisionBody>): Promise<ReviewProduct> {
    return this.review.decide(id(pid), req.principal?.userId ?? '', b.decision, b.note ?? null);
  }

  // A photo of a product under review. Not in the spec's catalogue (docs/api/additions.json): the public
  // route answers only for listed products, and the reviewer needs to see the photos first.
  @Get(':id/images/:imageId')
  async file(@Res({ passthrough: true }) res: Response, @Param('id') pid: string, @Param('imageId') iid: string) {
    await this.review.imageOf(id(pid), id(iid));
    return sendFile(res, await this.images.file(id(iid), id(pid)), 'private, no-store');
  }
}
