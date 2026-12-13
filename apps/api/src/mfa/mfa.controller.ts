import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import { z } from 'zod';
import { PasswordAttempts } from '../auth/password-attempts.service';
import { SignedIn } from '../common/access';
import { ApiError } from '../common/errors';
import type { ApiRequest } from '../common/request-context';
import { ZodBodyPipe } from '../common/validation';
import { SessionService } from '../sessions/session.service';
import { MfaService } from './mfa.service';

const CodeBody = z.object({ code: z.string().trim().max(12) }).strict();
const ProofBody = z
  .object({ code: z.string().trim().max(12).optional(), recovery_code: z.string().max(40).optional() })
  .strict()
  .superRefine((b, ctx) => {
    if ((b.code === undefined) === (b.recovery_code === undefined)) ctx.addIssue({ code: 'custom', path: ['code'], message: 'Give either the code from your app or a recovery code.' });
  });

const userOf = (req: ApiRequest) => req.principal?.userId ?? '';
const wrongCode = () => new ApiError('validation_failed', undefined, [{ field: 'code', code: 'invalid_code', message: 'The code is wrong.' }]);

// The signed-in user's own authenticator (NFR-SEC-03, ADR 0007; not in the DB spec's catalogue, listed in
// docs/api/additions.json). Wrong codes count towards the same lockout as wrong passwords.
@Controller('me/mfa')
export class MfaController {
  constructor(
    private readonly mfa: MfaService,
    private readonly attempts: PasswordAttempts,
    private readonly sessions: SessionService,
  ) {}

  private async proven(userId: string, ok: Promise<boolean>): Promise<void> {
    if (await ok) {
      await this.attempts.succeeded(userId);
      return;
    }
    await this.attempts.failed(userId);
    throw wrongCode();
  }

  @Get() @SignedIn()
  async status(@Req() req: ApiRequest) {
    return this.mfa.status(userOf(req));
  }

  // A new secret to add to the app, as text and as an otpauth link for a QR code.
  @Post('setup') @SignedIn() @HttpCode(200)
  async setup(@Req() req: ApiRequest) {
    return this.mfa.begin(userOf(req));
  }

  // The first code confirms it. The recovery codes are in the answer, once. This session has now passed
  // a second factor.
  @Post('confirm') @SignedIn() @HttpCode(200)
  async confirm(@Req() req: ApiRequest, @Body(new ZodBodyPipe(CodeBody)) b: z.infer<typeof CodeBody>) {
    const userId = userOf(req);
    await this.attempts.assertOpen(userId);
    const codes = await this.mfa.confirm(userId, b.code);
    await this.proven(userId, Promise.resolve(codes !== null));
    if (req.authSession !== undefined) await this.sessions.markSecondFactor(req.authSession);
    return { recovery_codes: codes };
  }

  // New recovery codes replace all the old ones; needs a code from the app.
  @Post('recovery-codes') @SignedIn() @HttpCode(200)
  async recoveryCodes(@Req() req: ApiRequest, @Body(new ZodBodyPipe(CodeBody)) b: z.infer<typeof CodeBody>) {
    const userId = userOf(req);
    await this.attempts.assertOpen(userId);
    await this.proven(userId, this.mfa.check(userId, b.code));
    return { recovery_codes: await this.mfa.replaceRecoveryCodes(userId) };
  }

  // Turns the authenticator off, with a code from the app or a recovery code. Admins must keep one.
  @Post('disable') @SignedIn() @HttpCode(204)
  async disable(@Req() req: ApiRequest, @Body(new ZodBodyPipe(ProofBody)) b: z.infer<typeof ProofBody>): Promise<void> {
    const userId = userOf(req);
    if ((await this.mfa.status(userId)).required) throw new ApiError('forbidden', 'Admins must keep an authenticator.');
    await this.attempts.assertOpen(userId);
    await this.proven(userId, this.mfa.proves(userId, b));
    await this.mfa.disable(userId);
  }
}
