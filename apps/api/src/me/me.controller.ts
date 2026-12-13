import { Body, Controller, Get, HttpCode, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { SignedIn } from '../common/access';
import { email, phone } from '../common/contact-fields';
import { assertIfMatch, etagOf } from '../common/etag';
import { parseListQuery } from '../common/pagination';
import type { ApiRequest } from '../common/request-context';
import { ZodBodyPipe } from '../common/validation';
import { MeService } from './me.service';

const PatchMe = z
  .object({
    full_name: z.string().trim().min(1).max(100).optional(),
    locale: z.enum(['en', 'rw', 'fr']).optional(),
    phone: phone.nullable().optional(),
    email: email.nullable().optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'Send at least one field to change.' });

const PostConsent = z
  .object({
    purpose: z.enum(['terms', 'privacy', 'marketing_sms', 'marketing_email', 'ai_assistant']),
    granted: z.boolean(),
    policy_version: z.string().min(1).max(40),
  })
  .strict();

const principalId = (req: ApiRequest): string => req.principal?.userId ?? '';

// DB spec 11.1: the caller's own profile, memberships and consents.
@Controller('me')
export class MeController {
  constructor(private readonly me: MeService) {}

  // Profile, locale and memberships. Also the session's CSRF token, so a reloaded page can carry on.
  @Get() @SignedIn()
  async get(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    const userId = principalId(req);
    const contact = await this.me.contact(userId);
    res.setHeader('ETag', etagOf(contact));
    return {
      ...contact,
      memberships: await this.me.memberships(userId),
      staff_roles: await this.me.staffRoles(userId),
      csrf_token: req.authSession?.csrfToken ?? null,
    };
  }

  // Name, locale or contact details, with If-Match. A new phone number must be verified again.
  @Patch() @SignedIn()
  async patch(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response, @Body(new ZodBodyPipe(PatchMe)) b: z.infer<typeof PatchMe>) {
    const userId = principalId(req);
    const before = await this.me.contact(userId, true);
    assertIfMatch(req, etagOf(before));
    const after = await this.me.change(userId, before, b);
    res.setHeader('ETag', etagOf(after));
    return after;
  }

  @Get('consents') @SignedIn()
  async consents(@Req() req: ApiRequest, @Query() query: Record<string, unknown>) {
    const list = parseListQuery(query);
    return this.me.consents(principalId(req), list.limit, list.cursor);
  }

  @Post('consents') @SignedIn() @HttpCode(201)
  async record(@Req() req: ApiRequest, @Body(new ZodBodyPipe(PostConsent)) b: z.infer<typeof PostConsent>) {
    return this.me.record(principalId(req), b.purpose, b.granted, b.policy_version);
  }
}
