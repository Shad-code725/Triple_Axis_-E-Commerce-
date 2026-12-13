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

const OtpRequestBody = z.object({ phone }).strict();
const OtpVerifyBody = z.object({ phone, code: z.string().max(12) }).strict();
const LogoutBody = z.object({ everywhere: z.boolean().optional() }).strict();

// The auth routes of DB spec 11.1. Sign-in and password reset arrive in Sprint 2 task 5.
@Controller('auth')
@RateLimit('auth')
export class AuthController {
  constructor(
    private readonly sessions: SessionService,
    private readonly registration: RegistrationService,
    private readonly otp: OtpService,
  ) {}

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
