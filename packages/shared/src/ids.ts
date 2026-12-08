// Entities use opaque uuid IDs; people see short references for orders, RFQs, invoices and
// purchase orders (FR-DAT-04, DB spec section 1). The database assigns the number, so this
// module only recognises references; it never builds one.

export type Uuid = string & { readonly __brand: 'Uuid' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): value is Uuid {
  return UUID.test(value);
}

export const REFERENCE_PREFIXES = ['ORD', 'RFQ', 'INV', 'PO'] as const;
export type ReferencePrefix = (typeof REFERENCE_PREFIXES)[number];

export interface Reference {
  readonly prefix: ReferencePrefix;
  readonly number: number;
}

const REFERENCE = /^(ORD|RFQ|INV|PO)-(\d+)$/;

export function parseReference(value: string): Reference | null {
  const m = REFERENCE.exec(value);
  if (!m) return null;
  const number = Number(m[2]);
  if (!Number.isSafeInteger(number) || number < 1) return null;
  return { prefix: m[1] as ReferencePrefix, number };
}
