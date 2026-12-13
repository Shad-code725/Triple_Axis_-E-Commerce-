import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { SignedIn } from '../common/access';
import type { ApiRequest } from '../common/request-context';
import { ZodBodyPipe } from '../common/validation';
import { RateLimit } from '../rate-limit/rate-limit';
import { SessionService } from '../sessions/session.service';

const LogoutBody = z.object({ everywhere: z.boolean().optional() }).strict();

// The auth routes of DB spec 11.1. Registration, codes, sign-in and reset arrive in Sprint 2 tasks 3 to 5.
@Controller('auth')
@RateLimit('auth')
export class AuthController {
  constructor(private readonly sessions: SessionService) {}

  // Ends this session, or with { "everywhere": true } every session of the user (FR-PLT-05).
  @Post('logout') @SignedIn() @HttpCode(204)
  async logout(
    @Req() req: ApiRequest,
    @Res({ passthrough: true }) res: Response,
    @Body(new ZodBodyPipe(LogoutBody.optional())) body: z.infer<typeof LogoutBody> | undefined,
  ): Promise<void> {
    const session = req.authSession;
    if (session !== undefined) {
      if (body?.everywhere === true) await this.sessions.endAll(session.userId);
      else await this.sessions.end(session.id, session.userId);
    }
    this.sessions.clearCookie(res);
  }
}
