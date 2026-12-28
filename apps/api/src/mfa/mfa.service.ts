import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { hashPassword, verifyPassword } from '../auth/password';
import { Inject, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { ApiError } from '../common/errors';
import { currentDb } from '../db/database.service';
import { MFA_CONFIG, type MfaConfig, open, seal } from './mfa.config';
import { base32, newSecret, otpauthUri, verify } from './totp';

// Authenticator-app factors and recovery codes (NFR-SEC-03, ADR 0007; tables from migration 10). Runs in the
// request transaction: as app_service on the sign-in routes, as app_user (own rows only) on /me/mfa.
export interface MfaStatus {
  enabled: boolean;
  confirmed_at: string | null;
  recovery_codes_left: number;
  // Admins must sign in with a second factor; owners of seller and enterprise organisations are offered one.
  required: boolean;
  offered: boolean;
}

interface FactorRow {
  secret_cipher: Buffer;
  key_version: number;
  confirmed_at: Date | null;
  last_step: string | null;
}

// Recovery codes: 10 characters without look-alikes (no 0/O, 1/I/L), shown as XXXXX-XXXXX. About 50 bits each.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const normaliseRecovery = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');
// Stored with scrypt and a random salt, as a password is (ASVS V6.5.2: about 50 bits is too few for a plain
// hash; docs/security/ASVS-L2.md, gap G2). Codes made before that are SHA-256 of the user id and the code,
// and still work until used or replaced.
const legacyRecoveryHash = (userId: string, code: string) => createHash('sha256').update(`${userId}:${normaliseRecovery(code)}`).digest('hex');
const recoveryMatches = async (userId: string, code: string, stored: string): Promise<boolean> =>
  stored.startsWith('scrypt$')
    ? verifyPassword(normaliseRecovery(code), stored)
    : stored.length === 64 && timingSafeEqual(Buffer.from(stored), Buffer.from(legacyRecoveryHash(userId, code)));

@Injectable()
export class MfaService {
  constructor(
    @Inject(MFA_CONFIG) private readonly config: MfaConfig,
    private readonly audit: AuditService,
  ) {}

  async status(userId: string): Promise<MfaStatus> {
    const rows = await currentDb().query<{ confirmed_at: string | null; left: number; admin: boolean; offered: boolean }>(
      `SELECT to_char(f.confirmed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS confirmed_at,
              (SELECT count(*)::int FROM identity.mfa_recovery_codes c WHERE c.user_id = $1 AND c.used_at IS NULL) AS left,
              EXISTS (SELECT 1 FROM identity.staff_roles s WHERE s.user_id = $1 AND s.role = 'admin') AS admin,
              EXISTS (SELECT 1 FROM identity.memberships m JOIN identity.organisations o ON o.id = m.organisation_id
                       WHERE m.user_id = $1 AND m.status = 'active' AND m.role = 'owner' AND (o.is_seller OR o.kind = 'enterprise')) AS offered
         FROM (SELECT 1) one LEFT JOIN identity.mfa_factors f ON f.user_id = $1 AND f.confirmed_at IS NOT NULL`,
      [userId],
    );
    const r = rows.rows[0] ?? { confirmed_at: null, left: 0, admin: false, offered: false };
    return { enabled: r.confirmed_at !== null, confirmed_at: r.confirmed_at, recovery_codes_left: r.confirmed_at === null ? 0 : r.left, required: r.admin, offered: r.admin || r.offered };
  }

  // Starts, or starts again, setting up an authenticator: a new secret, not yet confirmed. Refused while a
  // confirmed one exists; turn that off first.
  async begin(userId: string): Promise<{ secret: string; otpauth_uri: string }> {
    const existing = await this.factor(userId, true);
    if (existing !== null && existing.confirmed_at !== null) {
      throw new ApiError('validation_failed', undefined, [{ field: 'factor', code: 'already_enabled', message: 'An authenticator is already set up. Turn it off first to set up another.' }]);
    }
    const secret = newSecret();
    await currentDb().query(
      `INSERT INTO identity.mfa_factors (user_id, secret_cipher, key_version) VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET secret_cipher = EXCLUDED.secret_cipher, key_version = EXCLUDED.key_version,
                                           confirmed_at = NULL, last_step = NULL, created_at = now()`,
      [userId, seal(this.config.key, secret, userId), this.config.keyVersion],
    );
    const contact = await currentDb().query<{ label: string }>(`SELECT coalesce(email, phone_e164, id::text) AS label FROM identity.users WHERE id = $1`, [userId]);
    return { secret: base32(secret), otpauth_uri: otpauthUri(secret, this.config.issuer, contact.rows[0]?.label ?? userId) };
  }

  // The first code from the app confirms the authenticator. Returns the recovery codes, shown once, or
  // null for a wrong code or when no setup is waiting.
  async confirm(userId: string, code: string): Promise<string[] | null> {
    const f = await this.factor(userId, true);
    if (f === null || f.confirmed_at !== null) return null;
    const step = verify(this.secretOf(userId, f), code, Date.now(), null);
    if (step === null) return null;
    await currentDb().query(`UPDATE identity.mfa_factors SET confirmed_at = now(), last_step = $2 WHERE user_id = $1`, [userId, step]);
    const codes = await this.writeRecoveryCodes(userId);
    await this.audit.record({ action: 'mfa.enabled', subjectType: 'user', subjectId: userId });
    return codes;
  }

  // A code from a confirmed authenticator. The step is recorded, so the same code is refused next time.
  async check(userId: string, code: string): Promise<boolean> {
    const f = await this.factor(userId, true);
    if (f === null || f.confirmed_at === null) return false;
    const step = verify(this.secretOf(userId, f), code, Date.now(), f.last_step === null ? null : Number(f.last_step));
    if (step === null) return false;
    await currentDb().query(`UPDATE identity.mfa_factors SET last_step = $2 WHERE user_id = $1`, [userId, step]);
    return true;
  }

  // Uses up one recovery code.
  // The unused codes are locked while the code is compared with each, so the same code cannot be used
  // twice at once. Each salt is different, so every unused code has to be tried.
  async useRecoveryCode(userId: string, code: string): Promise<boolean> {
    if (normaliseRecovery(code).length !== 10) return false;
    const unused = await currentDb().query<{ id: string; code_hash: string }>(
      `SELECT c.id, c.code_hash FROM identity.mfa_recovery_codes c
        WHERE c.user_id = $1 AND c.used_at IS NULL
          AND EXISTS (SELECT 1 FROM identity.mfa_factors f WHERE f.user_id = $1 AND f.confirmed_at IS NOT NULL)
        FOR UPDATE OF c`,
      [userId],
    );
    let match: string | undefined;
    for (const row of unused.rows) {
      if (await recoveryMatches(userId, code, row.code_hash)) match = row.id;
    }
    if (match === undefined) return false;
    await currentDb().query(`UPDATE identity.mfa_recovery_codes SET used_at = now() WHERE id = $1`, [match]);
    await this.audit.record({ action: 'mfa.recovery_code_used', subjectType: 'user', subjectId: userId });
    return true;
  }

  // A code from the app or a recovery code, whichever was sent.
  async proves(userId: string, proof: { code?: string | undefined; recovery_code?: string | undefined }): Promise<boolean> {
    if (proof.code !== undefined) return this.check(userId, proof.code);
    if (proof.recovery_code !== undefined) return this.useRecoveryCode(userId, proof.recovery_code);
    return false;
  }

  async replaceRecoveryCodes(userId: string): Promise<string[]> {
    const codes = await this.writeRecoveryCodes(userId);
    await this.audit.record({ action: 'mfa.recovery_codes_replaced', subjectType: 'user', subjectId: userId });
    return codes;
  }

  async disable(userId: string): Promise<void> {
    await currentDb().query(`DELETE FROM identity.mfa_recovery_codes WHERE user_id = $1`, [userId]);
    await currentDb().query(`DELETE FROM identity.mfa_factors WHERE user_id = $1`, [userId]);
    await this.audit.record({ action: 'mfa.disabled', subjectType: 'user', subjectId: userId });
  }

  private async factor(userId: string, lock: boolean): Promise<FactorRow | null> {
    const rows = await currentDb().query<FactorRow>(
      `SELECT secret_cipher, key_version, confirmed_at, last_step::text AS last_step FROM identity.mfa_factors WHERE user_id = $1${lock ? ' FOR UPDATE' : ''}`,
      [userId],
    );
    return rows.rows[0] ?? null;
  }

  private secretOf(userId: string, f: FactorRow): Buffer {
    if (f.key_version !== this.config.keyVersion) throw new Error(`authenticator secret uses key version ${f.key_version}, this API holds ${this.config.keyVersion}`);
    return open(this.config.key, f.secret_cipher, userId);
  }

  private async writeRecoveryCodes(userId: string): Promise<string[]> {
    const codes = Array.from({ length: this.config.recoveryCodes }, () => {
      const raw = Array.from({ length: 10 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
      return `${raw.slice(0, 5)}-${raw.slice(5)}`;
    });
    await currentDb().query(`DELETE FROM identity.mfa_recovery_codes WHERE user_id = $1`, [userId]);
    await currentDb().query(
      `INSERT INTO identity.mfa_recovery_codes (user_id, code_hash) SELECT $1, unnest($2::text[])`,
      [userId, await Promise.all(codes.map((c) => hashPassword(normaliseRecovery(c))))],
    );
    return codes;
  }
}
