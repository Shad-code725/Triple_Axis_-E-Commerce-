import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import { PASSWORD_LENGTH } from '@mercado-atlas/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { PublicAuth, SignedIn } from '../common/access';
import { email, oneContact, phone } from '../common/contact-fields';
import { ApiError } from '../common/errors';
import type { ApiRequest } from '../common/request-context';
import { ZodBodyPipe } from '../common/validation';
import { RateLimit } from '../rate-limit/rate-limit';
import { SessionService } from '../sessions/session.service';
import { MfaService } from '../mfa/mfa.service';
import { MfaTickets } from '../mfa/mfa-tickets';
import { OtpService } from './otp.service';
import { PasswordAttempts } from './password-attempts.service';
import { RegistrationService } from './registration.service';
import { type Identifier, SignInService } from './sign-in.service';

// FR-PLT-01. Only what sign-up needs (NFR-CMP-04): a name, a phone or email, a password and, for a
// business account, the organisation's name. No birth date: the 18+ declaration stands in (NFR-CMP-10).
const RegisterBody = z
  .object({
    account_type: z.enum(['shopper', 'business_buyer', 'enterprise', 'seller']),
    full_name: z.string().trim().min(1).max(100),
    phone: phone.optional(),
    email: email.optional(),
    password: z.string().min(PASSWORD_LENGTH.min).max(PASSWORD_LENGTH.max),
    locale: z.enum(['en', 'rw', 'fr']).default('en'),
    organisation_name: z.string().trim().min(2).max(200).optional(),
    terms_version: z.string().min(1).max(40),
    privacy_version: z.string().min(1).max(40),
    age_18: z.literal(true, { message: 'Accounts are for people aged 18 and over.' }),
    marketing_sms: z.boolean().optional(),
    marketing_email: z.boolean().optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.phone === undefined && b.email === undefined) ctx.addIssue({ code: 'custom', path: ['phone'], message: 'Give a mobile number or an email address.' });
    if (b.account_type === 'shopper' && b.organisation_name !== undefined) ctx.addIssue({ code: 'custom', path: ['organisation_name'], message: 'A shopper account has no organisation.' });
    if (b.account_type !== 'shopper' && b.organisation_name === undefined) ctx.addIssue({ code: 'custom', path: ['organisation_name'], message: 'Name the business or enterprise.' });
  });

// Sign-in and reset take exactly one of phone or email (oneContact).
const identifier = (b: { phone?: string | undefined; email?: string | undefined }): Identifier =>
  b.phone !== undefined ? { phone: b.phone } : { email: b.email ?? '' };

const LoginBody = z.object({ phone: phone.optional(), email: email.optional(), password: z.string().min(1).max(PASSWORD_LENGTH.max) }).strict().superRefine(oneContact);
const ResetRequestBody = z.object({ phone: phone.optional(), email: email.optional() }).strict().superRefine(oneContact);
const ResetBody = z
  .object({ phone: phone.optional(), email: email.optional(), code: z.string().max(12), new_password: z.string().min(PASSWORD_LENGTH.min).max(PASSWORD_LENGTH.max) })
  .strict()
  .superRefine(oneContact);

const OtpRequestBody = z.object({ phone }).strict();
const OtpVerifyBody = z.object({ phone, code: z.string().max(12) }).strict();
// The second step of sign-in: a code from the authenticator app, or one recovery code.
const SecondFactorBody = z
  .object({ ticket: z.string().max(100), code: z.string().trim().max(12).optional(), recovery_code: z.string().max(40).optional() })
  .strict()
  .superRefine((b, ctx) => {
    if ((b.code === undefined) === (b.recovery_code === undefined)) ctx.addIssue({ code: 'custom', path: ['code'], message: 'Give either the code from your app or a recovery code.' });
  });
const SetupBody = z.object({ ticket: z.string().max(100) }).strict();
const SetupConfirmBody = z.object({ ticket: z.string().max(100), code: z.string().trim().max(12) }).strict();

const TICKET_GONE = () => new ApiError('unauthenticated', 'This sign-in has expired or had too many wrong codes. Sign in again.');
const WRONG_CODE = () => new ApiError('unauthenticated', 'The code is wrong.');

const LogoutBody = z.object({ everywhere: z.boolean().optional() }).strict();

// The auth routes of DB spec 11.1.
@Controller('auth')
@RateLimit('auth')
export class AuthController {
  constructor(
    private readonly sessions: SessionService,
    private readonly registration: RegistrationService,
    private readonly otp: OtpService,
    private readonly signIn: SignInService,
    private readonly mfa: MfaService,
    private readonly tickets: MfaTickets,
    private readonly attempts: PasswordAttempts,
  ) {}

  private async startSession(res: Response, userId: string, secondFactor: boolean) {
    const session = await this.sessions.create(userId, secondFactor);
    this.sessions.setCookie(res, session);
    return { user_id: userId, csrf_token: session.csrfToken, expires_at: session.expiresAt.toISOString() };
  }

  // Starts a session (DB spec 11.1). Returns the CSRF token the client sends with every change. A
  // session already on the request is ended first, so a planted cookie cannot be carried into an account.
  @Post('login') @PublicAuth() @HttpCode(200)
  async login(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response, @Body(new ZodBodyPipe(LoginBody)) b: z.infer<typeof LoginBody>) {
    const account = await this.signIn.check(identifier(b), b.password);
    if (req.authSession !== undefined) await this.sessions.end(req.authSession.id, req.authSession.userId);
    // NFR-SEC-03 (ADR 0007): with an authenticator, the password only earns a ticket for the second step.
    // An admin without one gets no session at all, only a ticket that can set one up.
    const factor = await this.mfa.status(account.id);
    if (factor.enabled || factor.required) {
      const purpose = factor.enabled ? 'verify' : 'setup';
      const t = await this.tickets.issue(account.id, purpose);
      return { second_factor: factor.enabled ? 'required' : 'setup_required', ticket: t.ticket, ticket_expires_at: t.expiresAt.toISOString() };
    }
    return this.startSession(res, account.id, false);
  }

  // Second step of sign-in: a code from the authenticator app or one recovery code. Wrong codes count
  // towards the account's lockout and void the ticket after the last allowed one.
  @Post('mfa/verify') @PublicAuth() @HttpCode(200)
  async verifySecondFactor(@Res({ passthrough: true }) res: Response, @Body(new ZodBodyPipe(SecondFactorBody)) b: z.infer<typeof SecondFactorBody>) {
    const t = await this.tickets.find(b.ticket, 'verify');
    if (t === null) throw TICKET_GONE();
    await this.attempts.assertOpen(t.userId);
    if (!(await this.mfa.proves(t.userId, b))) {
      await this.tickets.failed(t);
      await this.attempts.failed(t.userId);
      throw WRONG_CODE();
    }
    if (!(await this.tickets.consume(t))) throw TICKET_GONE();
    await this.attempts.succeeded(t.userId);
    return this.startSession(res, t.userId, true);
  }

  // An admin with no authenticator: a new secret to add to the app. Can be asked again for a new one.
  @Post('mfa/setup') @PublicAuth() @HttpCode(200)
  async setupSecondFactor(@Body(new ZodBodyPipe(SetupBody)) b: z.infer<typeof SetupBody>) {
    const t = await this.tickets.find(b.ticket, 'setup');
    if (t === null) throw TICKET_GONE();
    return this.mfa.begin(t.userId);
  }

  // The first code from the app confirms the authenticator and finishes the sign-in. The recovery codes
  // are in the answer, once.
  @Post('mfa/setup/confirm') @PublicAuth() @HttpCode(200)
  async confirmSecondFactor(@Res({ passthrough: true }) res: Response, @Body(new ZodBodyPipe(SetupConfirmBody)) b: z.infer<typeof SetupConfirmBody>) {
    const t = await this.tickets.find(b.ticket, 'setup');
    if (t === null) throw TICKET_GONE();
    await this.attempts.assertOpen(t.userId);
    const codes = await this.mfa.confirm(t.userId, b.code);
    if (codes === null) {
      await this.tickets.failed(t);
      await this.attempts.failed(t.userId);
      throw WRONG_CODE();
    }
    if (!(await this.tickets.consume(t))) throw TICKET_GONE();
    await this.attempts.succeeded(t.userId);
    return { ...(await this.startSession(res, t.userId, true)), recovery_codes: codes };
  }

  // FR-PLT-03. Sends a reset code by SMS to a phone, or by email to an email address. Answers 202 whether
  // or not an account matches, and the send limit counts either way, so it reveals nothing.
  @Post('password/reset-request') @PublicAuth() @HttpCode(202)
  async requestReset(@Body(new ZodBodyPipe(ResetRequestBody)) b: z.infer<typeof ResetRequestBody>): Promise<Record<string, never>> {
    const id = identifier(b);
    const target = 'phone' in id ? ({ channel: 'sms', phone: id.phone } as const) : ({ channel: 'email', email: id.email } as const);
    const account = await this.signIn.find(id);
    if (account === null) await this.otp.throttle(target);
    else await this.otp.issue('reset_password', target, account.locale);
    return {};
  }

  // FR-PLT-03, TC-PLT-03: the code sets the new password, the old one stops working, and the code cannot
  // be used again. Every session of the account ends and any lockout is lifted.
  @Post('password/reset') @PublicAuth() @HttpCode(204)
  async reset(@Body(new ZodBodyPipe(ResetBody)) b: z.infer<typeof ResetBody>): Promise<void> {
    const id = identifier(b);
    const target = 'phone' in id ? ({ channel: 'sms', phone: id.phone } as const) : ({ channel: 'email', email: id.email } as const);
    const account = await this.signIn.find(id);
    const ok = (await this.otp.verify('reset_password', target, b.code.trim())) && account !== null;
    if (!ok) throw new ApiError('validation_failed', undefined, [{ field: 'code', code: 'invalid_code', message: 'The code is wrong or has expired. Ask for a new one.' }]);
    await this.signIn.setPassword(account.id, b.new_password);
    await this.sessions.endAll(account.id);
  }

  // Creates the account (and the organisation for business types), records consent. Not signed in yet:
  // the client signs in next, and a phone is verified with /auth/otp/request and /auth/otp/verify.
  @Post('register') @PublicAuth() @HttpCode(201)
  async register(@Body(new ZodBodyPipe(RegisterBody)) b: z.infer<typeof RegisterBody>) {
    const done = await this.registration.register({
      accountType: b.account_type,
      fullName: b.full_name,
      phone: b.phone,
      email: b.email,
      password: b.password,
      locale: b.locale,
      organisationName: b.organisation_name,
      termsVersion: b.terms_version,
      privacyVersion: b.privacy_version,
      marketingSms: b.marketing_sms,
      marketingEmail: b.marketing_email,
    });
    return { user_id: done.userId, organisation_id: done.organisationId, phone_verification_required: b.phone !== undefined };
  }

  // FR-PLT-02. Answers 202 whether or not the number belongs to an account waiting for verification, so
  // the route cannot be used to find out who is registered; the send limit counts either way.
  @Post('otp/request') @PublicAuth() @HttpCode(202)
  async requestOtp(@Body(new ZodBodyPipe(OtpRequestBody)) b: z.infer<typeof OtpRequestBody>): Promise<Record<string, never>> {
    const target = { channel: 'sms', phone: b.phone } as const;
    const waiting = await this.registration.needsPhoneVerification(b.phone);
    if (waiting === null) await this.otp.throttle(target);
    else await this.otp.issue('verify_phone', target, waiting.locale);
    return {};
  }

  // FR-PLT-02, TC-PLT-02: a right code marks the phone verified; wrong, expired and reused codes are refused.
  @Post('otp/verify') @PublicAuth() @HttpCode(200)
  async verifyOtp(@Body(new ZodBodyPipe(OtpVerifyBody)) b: z.infer<typeof OtpVerifyBody>) {
    const ok = (await this.otp.verify('verify_phone', { channel: 'sms', phone: b.phone }, b.code.trim())) && (await this.registration.markPhoneVerified(b.phone));
    if (!ok) throw new ApiError('validation_failed', undefined, [{ field: 'code', code: 'invalid_code', message: 'The code is wrong or has expired. Ask for a new one.' }]);
    return { phone_verified: true };
  }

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
