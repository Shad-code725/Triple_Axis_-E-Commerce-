import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ApiError } from '../common/errors';
import type { ApiRequest } from '../common/request-context';
import type { MemberRole, Principal, SessionResolver, StaffRole } from '../common/session';
import { DatabaseService } from '../db/database.service';
import { CSRF_HEADER, SessionService, sessionToken } from './session.service';

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// The caller behind the session cookie (ADR 0007). Memberships and staff roles are read fresh on every
// request, so a removed membership or a suspension takes effect at once (Architecture 9: instant revocation).
@Injectable()
export class RedisSessionResolver implements SessionResolver {
  constructor(
    private readonly sessions: SessionService,
    private readonly db: DatabaseService,
  ) {}

  async resolve(request: Request): Promise<Principal | null> {
    const req = request as ApiRequest;
    const token = sessionToken(req.get('cookie'));
    if (token === undefined) return null;
    const session = await this.sessions.find(token);
    if (session === null) return null;
    // DB spec 10.1: every POST, PUT, PATCH and DELETE carries the session's CSRF token.
    if (UNSAFE.has(req.method) && !SessionService.csrfMatches(session, req.get(CSRF_HEADER))) {
      throw new ApiError('forbidden', `Send the ${CSRF_HEADER} header you received at sign-in.`);
    }
    const principal = await this.load(session.userId, req.requestId);
    if (principal === null) {
      await this.sessions.endAll(session.userId);
      return null;
    }
    req.authSession = session;
    return { ...principal, secondFactor: session.secondFactor === true };
  }

  async touch(request: Request, console: boolean): Promise<void> {
    const session = (request as ApiRequest).authSession;
    if (session !== undefined) await this.sessions.touch(session, console);
  }

  // Runs before the request's own transaction, as app_service: the caller's rows are not yet known.
  private load(userId: string, requestId: string): Promise<Principal | null> {
    return this.db.transaction({ role: 'app_service', userId, requestId }, async (client) => {
      const user = await client.query<{ id: string }>(`SELECT id FROM identity.users WHERE id = $1 AND status = 'active'`, [userId]);
      if (user.rowCount === 0) return null;
      const memberships = await client.query<{ org_id: string; role: MemberRole; verified: boolean; seller: boolean }>(
        `SELECT m.organisation_id AS org_id, m.role, o.verification_status = 'verified' AS verified, o.is_seller AS seller
           FROM identity.memberships m JOIN identity.organisations o ON o.id = m.organisation_id
          WHERE m.user_id = $1 AND m.status = 'active'
          ORDER BY m.created_at, m.role`,
        [userId],
      );
      const staff = await client.query<{ role: StaffRole }>(`SELECT role FROM identity.staff_roles WHERE user_id = $1 ORDER BY role`, [userId]);
      return {
        userId,
        memberships: memberships.rows.map((m) => ({ orgId: m.org_id, role: m.role, orgVerified: m.verified, orgIsSeller: m.seller })),
        staffRoles: staff.rows.map((s) => s.role),
      };
    });
  }
}
