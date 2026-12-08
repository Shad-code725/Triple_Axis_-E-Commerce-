import type { Request } from 'express';

export type MemberRole =
  | 'owner' | 'manager' | 'stock_clerk' | 'finance'
  | 'buyer' | 'accountant'
  | 'requester' | 'approver' | 'procurement_officer' | 'finance_viewer';

export type StaffRole = 'verification_officer' | 'support_agent' | 'admin';

// An active membership only; invited and removed memberships never reach the guard.
export interface Membership {
  orgId: string;
  role: MemberRole;
  orgVerified: boolean;
  orgIsSeller: boolean;
}

export interface Principal {
  userId: string;
  memberships: Membership[];
  staffRoles: StaffRole[];
}

// Sessions arrive in Sprint 2 (ADR 0004, "Not in this ADR"). Until then the resolver below treats every
// caller as anonymous; tests replace it through this token.
export interface SessionResolver {
  resolve(req: Request): Promise<Principal | null>;
}

export const SESSION_RESOLVER = Symbol('SESSION_RESOLVER');

export class AnonymousSessionResolver implements SessionResolver {
  resolve(): Promise<Principal | null> {
    return Promise.resolve(null);
  }
}
