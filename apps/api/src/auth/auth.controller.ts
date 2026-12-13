import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import { normaliseRwandanMobile, PASSWORD_LENGTH } from '@mercado-atlas/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { PublicAuth, SignedIn } from '../common/access';
import { ApiError } from '../common/errors';
import type { ApiRequest } from '../common/request-context';
import { ZodBodyPipe } from '../common/validation';
import { RateLimit } from '../rate-limit/rate-limit';
import { SessionService } from '../sessions/session.service';
import { OtpService } from './otp.service';
import { RegistrationService } from './registration.service';
import { type Identifier, SignInService } from './sign-in.service';

const phone = z
  .string()
  .max(32)
  .transform((value, ctx) => {
    const normal = normaliseRwandanMobile(value);
    if (normal === null) {
      ctx.addIssue({ code: 'custom', message: 'Enter a Rwandan mobile number (MTN or Airtel).' });
      return z.NEVER;
    }
    return normal;
  });

const email = z
  .string()
  .trim()
  .max(254)
  .toLowerCase()
  .pipe(z.email({ message: 'Enter a valid email address.' }));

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

// Sign-in and reset take exactly one of phone or email.
const oneContact = (b: { phone?: string | undefined; email?: string | undefined }, ctx: z.RefinementCtx) => {
  if ((b.phone === undefined) === (b.email === undefined)) ctx.addIssue({ code: 'custom', path: ['phone'], message: 'Give either your mobile number or your email address.' });
};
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
  ) {}

  // Starts a session (DB spec 11.1). Returns the CSRF token the client sends with every change. A
  // session already on the request is ended first, so a planted cookie cannot be carried into an account.
  @Post('login') @PublicAuth() @HttpCode(200)
  async login(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response, @Body(new ZodBodyPipe(LoginBody)) b: z.infer<typeof LoginBody>) {
    const account = await this.signIn.check(identifier(b), b.password);
    if (req.authSession !== undefined) await this.sessions.end(req.authSession.id, req.authSession.userId);
    const session = await this.sessions.create(account.id);
    this.sessions.setCookie(res, session);
    return { user_id: account.id, csrf_token: session.csrfToken, expires_at: session.expiresAt.toISOString() };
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
