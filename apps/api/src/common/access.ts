import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  Logger,
  SetMetadata,
} from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { isUuid } from '@mercado-atlas/shared';
import { ApiError } from './errors';
import type { ApiRequest } from './request-context';
import { type MemberRole, type Membership, type Principal, SESSION_RESOLVER, type SessionResolver, type StaffRole } from './session';

// ADR 0004 "Fail closed": every route names exactly one rule; a route without one answers 403.
export type AccessRule =
  | { kind: 'public' }
  | { kind: 'public_auth' }
  | { kind: 'signed_in' }
  | { kind: 'member'; roles: readonly MemberRole[]; verified: boolean; seller: boolean }
  | { kind: 'staff'; roles: readonly StaffRole[] };

export const ACCESS_RULE = 'mercado-atlas:access';
export const ORGANISATION_HEADER = 'X-Organisation-Id';

export const Public = () => SetMetadata(ACCESS_RULE, { kind: 'public' } satisfies AccessRule);
// Registration, one-time codes, sign-in and password reset: no session needed, and the transaction runs as
// app_service because app_public reads no user rows (ADR 0003, ADR 0007). Only routes of the 'auth'
// controller may use it; anywhere else the guard treats it as a defect and answers 403.
export const PublicAuth = () => SetMetadata(ACCESS_RULE, { kind: 'public_auth' } satisfies AccessRule);
export const PUBLIC_AUTH_CONTROLLER = 'auth';
export const SignedIn = () => SetMetadata(ACCESS_RULE, { kind: 'signed_in' } satisfies AccessRule);
export const Member = (roles: readonly MemberRole[], options: { verified?: boolean; seller?: boolean } = {}) =>
  SetMetadata(ACCESS_RULE, {
    kind: 'member',
    roles,
    verified: options.verified ?? false,
    seller: options.seller ?? false,
  } satisfies AccessRule);
export const Staff = (roles: readonly StaffRole[]) => SetMetadata(ACCESS_RULE, { kind: 'staff', roles } satisfies AccessRule);

@Injectable()
export class AccessGuard implements CanActivate {
  private readonly logger = new Logger('Access');

  constructor(
    private readonly reflector: Reflector,
    @Inject(SESSION_RESOLVER) private readonly sessions: SessionResolver,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<ApiRequest>();
    const rule = this.reflector.getAllAndOverride<AccessRule | undefined>(ACCESS_RULE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (rule === undefined) {
      this.logger.error(`defect: ${context.getClass().name}.${context.getHandler().name} declares no access rule`);
      throw new ApiError('forbidden');
    }

    if (rule.kind === 'public_auth' && Reflect.getMetadata(PATH_METADATA, context.getClass()) !== PUBLIC_AUTH_CONTROLLER) {
      this.logger.error(`defect: ${context.getClass().name}.${context.getHandler().name} uses @PublicAuth outside the auth controller`);
      throw new ApiError('forbidden');
    }

    const principal = (await this.sessions.resolve(req)) ?? undefined;
    if (principal !== undefined) req.principal = principal;

    // Wherever the header is sent it must name one of the caller's active memberships. A user may hold
    // several roles in one organisation (one membership row each); a member rule passes if any of them fits.
    const orgHeader = req.get(ORGANISATION_HEADER);
    const inOrg =
      orgHeader === undefined || !isUuid(orgHeader)
        ? []
        : (principal?.memberships.filter((m) => m.orgId === orgHeader.toLowerCase()) ?? []);
    const membership = rule.kind === 'member' ? (inOrg.find((m) => rule.roles.includes(m.role)) ?? inOrg[0]) : inOrg[0];
    if (orgHeader !== undefined && rule.kind !== 'public' && rule.kind !== 'public_auth' && principal === undefined) throw new ApiError('unauthenticated');
    if (orgHeader !== undefined && membership === undefined) throw new ApiError('forbidden', `${ORGANISATION_HEADER} does not name one of your organisations.`);
    if (membership !== undefined) req.orgId = membership.orgId;

    this.check(rule, req, principal, membership);
    // Activity for the idle limit: acting for an organisation or as staff is console use (FR-PLT-05).
    if (principal !== undefined) await this.sessions.touch?.(req, membership !== undefined || rule.kind === 'staff');
    return true;
  }

  private check(rule: AccessRule, req: ApiRequest, principal: Principal | undefined, membership: Membership | undefined): void {
    switch (rule.kind) {
      case 'public':
        req.dbRole = principal === undefined ? 'app_public' : 'app_user';
        return;
      case 'public_auth':
        req.dbRole = 'app_service';
        return;
      case 'signed_in':
        if (principal === undefined) throw new ApiError('unauthenticated');
        req.dbRole = 'app_user';
        return;
      case 'member':
        if (principal === undefined) throw new ApiError('unauthenticated');
        if (membership === undefined) throw new ApiError('organisation_required');
        if (!rule.roles.includes(membership.role)) throw new ApiError('forbidden');
        if (rule.seller && !membership.orgIsSeller) throw new ApiError('forbidden', 'This needs a seller organisation.');
        if (rule.verified && !membership.orgVerified) throw new ApiError('verification_required');
        req.dbRole = 'app_user';
        return;
      case 'staff':
        if (principal === undefined) throw new ApiError('unauthenticated');
        if (!principal.staffRoles.some((r) => rule.roles.includes(r))) throw new ApiError('forbidden');
        // NFR-SEC-03: an admin acts only from a session that passed a second factor (ADR 0007).
        if (principal.staffRoles.includes('admin') && principal.secondFactor !== true) {
          throw new ApiError('forbidden', 'Sign in again with your authenticator app to use staff tools.');
        }
        req.dbRole = 'app_service';
        return;
    }
  }
}
