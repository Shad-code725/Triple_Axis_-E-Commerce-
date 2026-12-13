import { Inject, Injectable } from '@nestjs/common';
import { AUTH_CONFIG, type AuthConfig } from '../auth/auth.config';
import { ApiError, type FieldError } from '../common/errors';
import { type Cursor, type Page, toPage } from '../common/pagination';
import { currentDb } from '../db/database.service';

// The signed-in user's own profile and consents (DB spec 11.1). Runs as app_user, so row-level security
// limits every query to the caller's own rows (ADR 0003).
export interface Contact {
  id: string;
  full_name: string;
  phone: string | null;
  phone_verified: boolean;
  email: string | null;
  locale: 'en' | 'rw' | 'fr';
}

export interface MembershipView {
  membership_id: string;
  organisation_id: string;
  organisation_name: string;
  kind: 'business' | 'enterprise';
  is_seller: boolean;
  verification_status: string;
  role: string;
}

export interface ContactChange {
  full_name?: string | undefined;
  locale?: 'en' | 'rw' | 'fr' | undefined;
  phone?: string | null | undefined;
  email?: string | null | undefined;
}

export type ConsentPurpose = 'terms' | 'privacy' | 'marketing_sms' | 'marketing_email' | 'ai_assistant';

export interface ConsentRow {
  id: string;
  purpose: string;
  policy_version: string;
  granted: boolean;
  channel: string;
  recorded_at: string;
}

const taken = (field: 'phone' | 'email'): FieldError => ({
  field,
  code: 'already_registered',
  message: field === 'phone' ? 'An account already uses this phone number.' : 'An account already uses this email address.',
});

@Injectable()
export class MeService {
  constructor(@Inject(AUTH_CONFIG) private readonly config: AuthConfig) {}

  async contact(userId: string, lock = false): Promise<Contact> {
    const rows = await currentDb().query<Contact>(
      `SELECT id, full_name, phone_e164 AS phone, phone_verified_at IS NOT NULL AS phone_verified, email, locale
         FROM identity.users WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [userId],
    );
    const row = rows.rows[0];
    if (row === undefined) throw new ApiError('not_found');
    return row;
  }

  async memberships(userId: string): Promise<MembershipView[]> {
    const rows = await currentDb().query<MembershipView>(
      `SELECT m.id AS membership_id, o.id AS organisation_id, o.legal_name AS organisation_name, o.kind, o.is_seller,
              o.verification_status, m.role
         FROM identity.memberships m JOIN identity.organisations o ON o.id = m.organisation_id
        WHERE m.user_id = $1 AND m.status = 'active'
        ORDER BY o.legal_name, m.role`,
      [userId],
    );
    return rows.rows;
  }

  async staffRoles(userId: string): Promise<string[]> {
    const rows = await currentDb().query<{ role: string }>(`SELECT role FROM identity.staff_roles WHERE user_id = $1 ORDER BY role`, [userId]);
    return rows.rows.map((r) => r.role);
  }

  // Applies a change to the caller's own row. A new phone number loses its verification in the database
  // (11_contact_change.sql). At least one of phone and email must remain.
  async change(userId: string, before: Contact, c: ContactChange): Promise<Contact> {
    const phone = c.phone === undefined ? before.phone : c.phone;
    const email = c.email === undefined ? before.email : c.email;
    if (phone === null && email === null) {
      throw new ApiError('validation_failed', undefined, [{ field: c.phone === null ? 'phone' : 'email', code: 'contact_required', message: 'Keep a mobile number or an email address.' }]);
    }
    await currentDb()
      .query(
        `UPDATE identity.users SET full_name = $2, locale = $3, phone_e164 = $4, email = $5, updated_at = now() WHERE id = $1`,
        [userId, c.full_name ?? before.full_name, c.locale ?? before.locale, phone, email],
      )
      .catch((e: unknown) => {
        const err = e as { code?: string; constraint?: string };
        if (err.code === '23505' && err.constraint === 'users_phone_key') throw new ApiError('validation_failed', undefined, [taken('phone')]);
        if (err.code === '23505' && err.constraint === 'users_email_key') throw new ApiError('validation_failed', undefined, [taken('email')]);
        throw e;
      });
    return this.contact(userId);
  }

  async consents(userId: string, limit: number, cursor: Cursor | null): Promise<Page<ConsentRow>> {
    const after = cursor === null ? null : { at: String(cursor.at), id: String(cursor.id) };
    const rows = await currentDb().query<ConsentRow>(
      `SELECT id, purpose, policy_version, granted, channel, to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded_at
         FROM identity.consents
        WHERE user_id = $1 AND ($2::timestamptz IS NULL OR (recorded_at, id) < ($2::timestamptz, $3::uuid))
        ORDER BY recorded_at DESC, id DESC
        LIMIT $4`,
      [userId, after?.at ?? null, after?.id ?? null, limit + 1],
    );
    return toPage(rows.rows, limit, (last) => ({ at: last.recorded_at, id: last.id }));
  }

  // NFR-CMP-01: a new row each time, never an edit. Marketing and assistant consents can be granted and
  // withdrawn freely. Terms and privacy can only be accepted again (a newer version); withdrawing them means
  // closing the account, which is the erasure request of NFR-CMP-03 (R2).
  async record(userId: string, purpose: ConsentPurpose, granted: boolean, policyVersion: string): Promise<ConsentRow> {
    const current = purpose === 'terms' ? this.config.termsVersion : this.config.privacyVersion;
    if (policyVersion !== current) {
      throw new ApiError('validation_failed', undefined, [{ field: 'policy_version', code: 'stale_version', message: `The current version is ${current}.` }]);
    }
    if (!granted && (purpose === 'terms' || purpose === 'privacy')) {
      throw new ApiError('validation_failed', undefined, [{ field: 'granted', code: 'not_withdrawable', message: 'The terms and privacy notice stay accepted while the account exists. Ask to close the account instead.' }]);
    }
    const rows = await currentDb().query<ConsentRow>(
      `INSERT INTO identity.consents (user_id, purpose, policy_version, granted) VALUES ($1, $2, $3, $4)
       RETURNING id, purpose, policy_version, granted, channel, to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded_at`,
      [userId, purpose, policyVersion, granted],
    );
    return rows.rows[0] as ConsentRow;
  }
}
