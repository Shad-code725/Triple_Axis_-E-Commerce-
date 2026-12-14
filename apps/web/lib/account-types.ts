// The four account types of FR-PLT-01, and what each must do to be verified (ADR 0008). The required items
// mirror the `verification.required_documents` setting in migration 13; the API serves them from task 4 on.
export type AccountType = 'shopper' | 'business_buyer' | 'seller' | 'enterprise';

export interface AccountTypeInfo {
  value: AccountType;
  label: string;
  // One line on what the account is for, in the person's words.
  purpose: string;
  // What the account can do (Vision 1, SRS 3 to 6).
  features: string[];
  // How it is verified (ADR 0008). A shopper has no verification lock (FR-PLT-09).
  verification: string;
  documents: string[];
}

export const ACCOUNT_TYPES: AccountTypeInfo[] = [
  {
    value: 'shopper',
    label: 'Shopper',
    purpose: 'I buy for myself and my family.',
    features: ['Buy from verified sellers in Kigali', 'Pay with MTN Mobile Money', 'Track your orders'],
    verification: 'No business checks: confirm your mobile number and start.',
    documents: [],
  },
  {
    value: 'business_buyer',
    label: 'Business buyer',
    purpose: 'I buy stock for a shop, restaurant or other business.',
    features: ['Wholesale prices and minimum order quantities', 'Reorder what you bought before', 'Credit terms from sellers once verified'],
    verification: 'Basic business checks.',
    documents: ['Business registration certificate', 'TIN certificate'],
  },
  {
    value: 'seller',
    label: 'Seller',
    purpose: 'I sell goods to shoppers, businesses or enterprises.',
    features: ['One catalogue and one stock count for every channel', 'Sell to shoppers, businesses and enterprises', 'Publish listings once verified'],
    verification: 'Full business checks before you can publish listings.',
    documents: ['Business registration certificate', 'TIN certificate', "Owner's ID", 'Photo of your premises', "Your shop's district and sector"],
  },
  {
    value: 'enterprise',
    label: 'Enterprise',
    purpose: 'My organisation buys through requests for quotes.',
    features: ['Requests for quotes with reverse auctions', 'Internal approvals and spend limits', 'Purchase orders with a full audit trail'],
    verification: 'Full business checks before you can publish a request for quotes.',
    documents: ['Business registration certificate', 'TIN certificate', "Authorised signatory's ID", 'Authorisation letter'],
  },
];

export function accountType(value: string | undefined | null): AccountTypeInfo | undefined {
  return ACCOUNT_TYPES.find((t) => t.value === value);
}
