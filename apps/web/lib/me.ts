import { type AccountType } from './account-types';

// What the web app reads from GET /me (DB spec 11.1).
export interface Membership {
  membership_id: string;
  organisation_id: string;
  organisation_name: string;
  kind: 'business' | 'enterprise';
  is_seller: boolean;
  verification_status: 'unverified' | 'pending' | 'verified' | 'rejected' | 'suspended';
  role: string;
}

export interface Me {
  id: string;
  full_name: string;
  phone: string | null;
  phone_verified: boolean;
  email: string | null;
  memberships: Membership[];
  staff_roles: string[];
  csrf_token: string | null;
}

// The account type an organisation stands for (FR-PLT-01): an enterprise, a seller, or a business buyer.
export function typeOf(m: Pick<Membership, 'kind' | 'is_seller'>): AccountType {
  if (m.kind === 'enterprise') return 'enterprise';
  return m.is_seller ? 'seller' : 'business_buyer';
}

export const SIDE_HOME: Record<AccountType, string> = {
  shopper: '/shop',
  business_buyer: '/business',
  seller: '/console',
  enterprise: '/enterprise',
};

// Where a person lands after sign-in when no page asked for them: an owner whose organisation is not yet
// verified goes to the verification page (ADR 0008), everyone else to the home of their side. Staff go to
// the admin console. With several organisations, the first one (by name) decides.
export function homeFor(me: Me): string {
  const first = me.memberships[0];
  if (first === undefined) return me.staff_roles.length > 0 ? '/admin' : SIDE_HOME.shopper;
  const owned = me.memberships.find((m) => m.role === 'owner' && m.verification_status !== 'verified');
  if (owned !== undefined) return '/get-verified';
  return SIDE_HOME[typeOf(first)];
}
