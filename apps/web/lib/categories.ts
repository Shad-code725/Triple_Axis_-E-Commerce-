// The category tree (FR-PLT-16; ADR 0009). A required attribute is a detail a seller must give before a
// product in that category can be sent for review.
export type Attribute =
  | { key: string; label: string; type: 'text' | 'number' }
  | { key: string; label: string; type: 'choice'; options: string[] };

export const ATTRIBUTE_TYPES: Array<{ value: Attribute['type']; label: string }> = [
  { value: 'text', label: 'Text' },
  { value: 'number', label: 'Number' },
  { value: 'choice', label: 'One of a list' },
];

export interface CategoryRow {
  id: string;
  parent_id: string | null;
  slug: string;
  name: string;
  sort_order: number;
  required_attributes: Attribute[];
  active: boolean;
  etag: string;
}

// The tree in reading order, each row with its depth, and hidden when a category above it is turned off.
export function flatten(rows: CategoryRow[]): Array<{ row: CategoryRow; depth: number; hidden: boolean }> {
  const children = new Map<string | null, CategoryRow[]>();
  for (const r of rows) children.set(r.parent_id, [...(children.get(r.parent_id) ?? []), r]);
  const out: Array<{ row: CategoryRow; depth: number; hidden: boolean }> = [];
  const walk = (parent: string | null, depth: number, hidden: boolean) => {
    for (const r of children.get(parent) ?? []) {
      out.push({ row: r, depth, hidden });
      walk(r.id, depth + 1, hidden || !r.active);
    }
  };
  walk(null, 0, false);
  return out;
}

// "Power tools" → "power-tools" (a slug) or "power_tools" (an attribute key).
export function slugify(text: string, joiner: '-' | '_' = '-'): string {
  const words = text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter((w) => w !== '');
  const s = words.join(joiner);
  return joiner === '_' ? s.replace(/^[^a-z]+/, '') : s;
}
