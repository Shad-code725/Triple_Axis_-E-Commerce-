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
  // The session passed a second factor (NFR-SEC-03). Admin routes refuse a caller without it.
  secondFactor?: boolean;
}

// Who is calling. The app uses the Redis-backed resolver in src/sessions (ADR 0007); tests may replace it
// through this token.
export interface SessionResolver {
  resolve(req: Request): Promise<Principal | null>;
  // Called by the access guard once a request is allowed. console is true when it acts for an
  // organisation or as staff, which brings the session under the 30-minute idle limit (FR-PLT-05).
  touch?(req: Request, console: boolean): Promise<void>;
}

export const SESSION_RESOLVER = Symbol('SESSION_RESOLVER');
