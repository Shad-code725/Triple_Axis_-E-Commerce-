import type { Membership } from './me';

// Organisation roles (FR-PLT-04). Which roles fit which organisation mirrors identity.role_fits in
// migration 12: a business has owner, buyer and accountant (FR-B2B-11), a seller adds its shop roles,
// and an enterprise has the B2E roles (FR-B2E).
export type Role = 'owner' | 'manager' | 'stock_clerk' | 'finance' | 'buyer' | 'accountant' | 'requester' | 'approver' | 'procurement_officer' | 'finance_viewer';

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Owner',
  manager: 'Manager',
  stock_clerk: 'Stock clerk',
  finance: 'Finance',
  buyer: 'Buyer',
  accountant: 'Accountant',
  requester: 'Requester',
  approver: 'Approver',
  procurement_officer: 'Procurement officer',
  finance_viewer: 'Finance viewer',
};

export function roleLabel(role: string): string {
  return ROLE_LABEL[role as Role] ?? role;
}

export function rolesFor(org: Pick<Membership, 'kind' | 'is_seller'>): Role[] {
  if (org.kind === 'enterprise') return ['owner', 'requester', 'approver', 'procurement_officer', 'finance_viewer'];
  if (org.is_seller) return ['owner', 'manager', 'stock_clerk', 'finance', 'buyer', 'accountant'];
  return ['owner', 'buyer', 'accountant'];
}

// Whole RWF with thousands separators, as the landing page writes amounts (money is integer RWF).
export function rwf(amount: number): string {
  return `RWF ${amount.toLocaleString('en-US')}`;
}
