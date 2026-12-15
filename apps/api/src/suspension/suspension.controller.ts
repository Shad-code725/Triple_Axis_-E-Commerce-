import { Body, Controller, HttpCode, Param, Post, Req } from '@nestjs/common';
import { isUuid } from '@mercado-atlas/shared';
import { z } from 'zod';
import { Staff } from '../common/access';
import { ApiError } from '../common/errors';
import type { ApiRequest } from '../common/request-context';
import { ZodBodyPipe } from '../common/validation';
import { SuspensionService, type SuspensionView } from './suspension.service';

const SuspensionBody = z
  .object({
    action: z.enum(['suspend', 'restore']),
    reason: z.string().trim().min(1, 'Give a reason.').max(2000),
  })
  .strict();
type SuspensionBody = z.infer<typeof SuspensionBody>;

function subjectId(id: string): string {
  if (!isUuid(id)) throw new ApiError('not_found');
  return id.toLowerCase();
}

// DB spec 11.1: POST /staff/organisations/{id}/suspension, "Suspend or restore an organisation" (Staff: admin).
// A suspended organisation cannot trade; its members still sign in and see the status and the reason.
@Controller('staff/organisations')
@Staff(['admin'])
export class OrganisationSuspensionController {
  constructor(private readonly suspension: SuspensionService) {}

  @Post(':id/suspension') @HttpCode(200)
  change(@Req() req: ApiRequest, @Param('id') id: string, @Body(new ZodBodyPipe(SuspensionBody)) b: SuspensionBody): Promise<SuspensionView> {
    return this.suspension.change('organisation', subjectId(id), req.principal?.userId ?? '', b.action, b.reason);
  }
}

// ADR 0008 (added route, docs/api/additions.json): POST /staff/users/{id}/suspension. A suspended person
// cannot sign in, and their sessions end (TC-PLT-13).
@Controller('staff/users')
@Staff(['admin'])
export class UserSuspensionController {
  constructor(private readonly suspension: SuspensionService) {}

  @Post(':id/suspension') @HttpCode(200)
  change(@Req() req: ApiRequest, @Param('id') id: string, @Body(new ZodBodyPipe(SuspensionBody)) b: SuspensionBody): Promise<SuspensionView> {
    return this.suspension.change('user', subjectId(id), req.principal?.userId ?? '', b.action, b.reason);
  }
}
