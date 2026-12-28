import { Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors';
import { currentDb } from '../db/database.service';
import { hashPassword, needsRehash, verifyPassword } from './password';
import { PasswordAttempts } from './password-attempts.service';

// Sign-in and password reset (FR-PLT-03, NFR-SEC-03; ADR 0007). Runs in the request transaction as
// app_service (@PublicAuth). A user is found by phone or by email; either way the answer to a wrong
// password, an unknown account and a suspended one is the same 401.
export type Identifier = { phone: string } | { email: string };

export interface Account {
  id: string;
  phone: string | null;
  email: string | null;
  locale: 'en' | 'rw' | 'fr';
}

const WRONG = () => new ApiError('unauthenticated', 'The phone, email or password is wrong.');

@Injectable()
export class SignInService {
  constructor(private readonly attempts: PasswordAttempts) {}

  async find(id: Identifier): Promise<(Account & { passwordHash: string | null }) | null> {
    const byPhone = 'phone' in id;
    const rows = await currentDb().query<{ id: string; phone_e164: string | null; email: string | null; locale: Account['locale']; password_hash: string | null }>(
      `SELECT id, phone_e164, email, locale, password_hash FROM identity.users
        WHERE ${byPhone ? 'phone_e164 = $1' : 'lower(email) = $1'} AND status = 'active'`,
      [byPhone ? id.phone : id.email],
    );
    const u = rows.rows[0];
    return u === undefined ? null : { id: u.id, phone: u.phone_e164, email: u.email, locale: u.locale, passwordHash: u.password_hash };
  }

  // The account for a right password, or 401. Wrong passwords count towards the lockout; a locked
  // account answers 429 with Retry-After before the password is looked at.
  async check(id: Identifier, password: string): Promise<Account> {
    const account = await this.find(id);
    if (account === null) {
      await verifyPassword(password, null);
      throw WRONG();
    }
    await this.attempts.assertOpen(account.id);
    if (!(await verifyPassword(password, account.passwordHash))) {
      await this.attempts.failed(account.id);
      throw WRONG();
    }
    await this.attempts.succeeded(account.id);
    // A hash made at an older cost is replaced while the password is at hand (G2). updated_at stays, so
    // the profile's ETag does not change under the user.
    if (account.passwordHash !== null && needsRehash(account.passwordHash)) {
      await currentDb().query(`UPDATE identity.users SET password_hash = $2 WHERE id = $1`, [account.id, await hashPassword(password)]);
    }
    const { passwordHash: _hash, ...rest } = account;
    return rest;
  }

  async setPassword(userId: string, password: string): Promise<void> {
    await currentDb().query(`UPDATE identity.users SET password_hash = $2, updated_at = now() WHERE id = $1`, [userId, await hashPassword(password)]);
    await this.attempts.clear(userId);
  }
}
