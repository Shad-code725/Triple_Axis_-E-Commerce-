import { Inject, Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors';
import { currentDb } from '../db/database.service';
import { AUTH_CONFIG, type AuthConfig } from './auth.config';
import { hashPassword } from './password';

// Sign-up (FR-PLT-01, NFR-CMP-01, NFR-CMP-04, NFR-CMP-10; ADR 0007). Runs inside the request transaction
// as app_service (@PublicAuth): the user, the consent rows and, for a business type, the organisation and
// the owner membership are written together or not at all.
export type AccountType = 'shopper' | 'business_buyer' | 'enterprise' | 'seller';

export interface Registration {
  accountType: AccountType;
  fullName: string;
  phone?: string | undefined;
  email?: string | undefined;
  password: string;
  locale: 'en' | 'rw' | 'fr';
  organisationName?: string | undefined;
  termsVersion: string;
  privacyVersion: string;
  marketingSms?: boolean | undefined;
  marketingEmail?: boolean | undefined;
}

export interface Registered {
  userId: string;
  organisationId: string | null;
}

// Which organisation each account type opens. A new seller starts on the lowest tier, because the schema
// needs one and the commission tiers are still an open question (SRS open questions).
const ORGANISATION: Record<Exclude<AccountType, 'shopper'>, { kind: 'business' | 'enterprise'; seller: boolean }> = {
  business_buyer: { kind: 'business', seller: false },
  seller: { kind: 'business', seller: true },
  enterprise: { kind: 'enterprise', seller: false },
};

@Injectable()
export class RegistrationService {
  constructor(@Inject(AUTH_CONFIG) private readonly config: AuthConfig) {}

  async register(r: Registration): Promise<Registered> {
    const stale = [];
    if (r.termsVersion !== this.config.termsVersion) stale.push({ field: 'terms_version', code: 'stale_version', message: `The current terms are version ${this.config.termsVersion}.` });
    if (r.privacyVersion !== this.config.privacyVersion) stale.push({ field: 'privacy_version', code: 'stale_version', message: `The current privacy notice is version ${this.config.privacyVersion}.` });
    if (stale.length > 0) throw new ApiError('validation_failed', 'Show the current terms and privacy notice, then try again.', stale);

    const db = currentDb();
    const taken = await db.query<{ phone: boolean; email: boolean }>(
      `SELECT bool_or(phone_e164 = $1) AS phone, bool_or(lower(email) = $2) AS email
         FROM identity.users WHERE phone_e164 = $1 OR lower(email) = $2`,
      [r.phone ?? null, r.email ?? null],
    );
    const clash = taken.rows[0];
    const errors = [];
    if (clash?.phone === true) errors.push({ field: 'phone', code: 'already_registered', message: 'An account already uses this phone number.' });
    if (clash?.email === true) errors.push({ field: 'email', code: 'already_registered', message: 'An account already uses this email address.' });
    if (errors.length > 0) throw new ApiError('validation_failed', undefined, errors);

    const passwordHash = await hashPassword(r.password);
    // A sign-up racing this one for the same phone or email loses on the unique index, with the same answer.
    const user = await db
      .query<{ id: string }>(
        `INSERT INTO identity.users (phone_e164, email, full_name, password_hash, locale)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [r.phone ?? null, r.email ?? null, r.fullName, passwordHash, r.locale],
      )
      .catch((e: unknown) => {
        const constraint = (e as { code?: string; constraint?: string }).code === '23505' ? (e as { constraint?: string }).constraint : undefined;
        if (constraint === 'users_phone_key') throw new ApiError('validation_failed', undefined, [{ field: 'phone', code: 'already_registered', message: 'An account already uses this phone number.' }]);
        if (constraint === 'users_email_key') throw new ApiError('validation_failed', undefined, [{ field: 'email', code: 'already_registered', message: 'An account already uses this email address.' }]);
        throw e;
      });
    const userId = (user.rows[0] as { id: string }).id;

    // NFR-CMP-01: versioned, timed, append-only. The 18+ declaration (NFR-CMP-10) is part of the terms step.
    const consents: Array<[string, string, boolean]> = [
      ['terms', this.config.termsVersion, true],
      ['privacy', this.config.privacyVersion, true],
      ['age_18', this.config.termsVersion, true],
    ];
    if (r.marketingSms !== undefined) consents.push(['marketing_sms', this.config.privacyVersion, r.marketingSms]);
    if (r.marketingEmail !== undefined) consents.push(['marketing_email', this.config.privacyVersion, r.marketingEmail]);
    for (const [purpose, version, granted] of consents) {
      await db.query(`INSERT INTO identity.consents (user_id, purpose, policy_version, granted) VALUES ($1, $2, $3, $4)`, [userId, purpose, version, granted]);
    }

    if (r.accountType === 'shopper') return { userId, organisationId: null };
    const shape = ORGANISATION[r.accountType];
    const org = await db.query<{ id: string }>(
      `INSERT INTO identity.organisations (kind, is_seller, seller_tier, legal_name) VALUES ($1, $2, $3, $4) RETURNING id`,
      [shape.kind, shape.seller, shape.seller ? 'starter' : null, r.organisationName],
    );
    const organisationId = (org.rows[0] as { id: string }).id;
    await db.query(`INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ($1, $2, 'owner')`, [organisationId, userId]);
    return { userId, organisationId };
  }

  // Whether a code should go to this phone: an active account whose phone is not yet verified.
  async needsPhoneVerification(phone: string): Promise<{ locale: 'en' | 'rw' | 'fr' } | null> {
    const found = await currentDb().query<{ locale: 'en' | 'rw' | 'fr' }>(
      `SELECT locale FROM identity.users WHERE phone_e164 = $1 AND status = 'active' AND phone_verified_at IS NULL`,
      [phone],
    );
    return found.rows[0] ?? null;
  }

  async markPhoneVerified(phone: string): Promise<boolean> {
    const done = await currentDb().query(
      `UPDATE identity.users SET phone_verified_at = now(), updated_at = now()
        WHERE phone_e164 = $1 AND status = 'active' AND phone_verified_at IS NULL`,
      [phone],
    );
    return done.rowCount === 1;
  }
}
