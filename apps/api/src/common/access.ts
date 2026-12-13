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
import { type MemberRole, SESSION_RESOLVER, type SessionResolver, type StaffRole } from './session';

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

    // Wherever the header is sent it must name one of the caller's active memberships.
    const orgHeader = req.get(ORGANISATION_HEADER);
    const membership =
      orgHeader === undefined
        ? undefined
        : principal?.memberships.find((m) => isUuid(orgHeader) && m.orgId === orgHeader.toLowerCase());
    if (orgHeader !== undefined && rule.kind !== 'public' && rule.kind !== 'public_auth' && principal === undefined) throw new ApiError('unauthenticated');
    if (orgHeader !== undefined && membership === undefined) throw new ApiError('forbidden', `${ORGANISATION_HEADER} does not name one of your organisations.`);
    if (membership !== undefined) req.orgId = membership.orgId;

    switch (rule.kind) {
      case 'public':
        req.dbRole = principal === undefined ? 'app_public' : 'app_user';
        return true;
      case 'public_auth':
        req.dbRole = 'app_service';
        return true;
      case 'signed_in':
        if (principal === undefined) throw new ApiError('unauthenticated');
        req.dbRole = 'app_user';
        return true;
      case 'member':
        if (principal === undefined) throw new ApiError('unauthenticated');
        if (membership === undefined) throw new ApiError('organisation_required');
        if (!rule.roles.includes(membership.role)) throw new ApiError('forbidden');
        if (rule.seller && !membership.orgIsSeller) throw new ApiError('forbidden', 'This needs a seller organisation.');
        if (rule.verified && !membership.orgVerified) throw new ApiError('verification_required');
        req.dbRole = 'app_user';
        return true;
      case 'staff':
        if (principal === undefined) throw new ApiError('unauthenticated');
        if (!principal.staffRoles.some((r) => rule.roles.includes(r))) throw new ApiError('forbidden');
        req.dbRole = 'app_service';
        return true;
    }
  }
}
