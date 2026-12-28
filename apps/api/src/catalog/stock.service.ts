import { Injectable } from '@nestjs/common';
import { encodeCursor, type Cursor, type Page } from '../common/pagination';
import { currentDb } from '../db/database.service';
import type { ProductStatus } from './products.service';

export interface StockRow {
  variant_id: string;
  product_id: string;
  product_title: string;
  product_status: ProductStatus;
  sku: string;
  option_values: Record<string, string>;
  unit: string;
  active: boolean;
  on_hand: number;
  reserved: number;
  // on_hand less what is held for buyers who are paying (DB spec 4.2).
  available: number;
  reorder_point: number;
  // Available stock has fallen to the reorder point (DB spec, event stock.low).
  low_stock: boolean;
  unit_cost: number | null;
  // on_hand × unit_cost in RWF; null when the variant has no unit cost, so it is not counted (ADR 0009).
  value: number | null;
}

// The value of the stock the seller owns (FR-SEL-02): the platform never holds goods.
export interface SellerOwnedStock {
  value: number;
  // Variants with a unit cost.
  counted_variants: number;
  // Variants with no unit cost: listed as not counted, never guessed (ADR 0009).
  not_counted_variants: number;
}

export interface StockPage extends Page<StockRow> {
  seller_owned_stock: SellerOwnedStock;
}

const AVAILABLE = 'coalesce(s.on_hand, 0) - coalesce(s.reserved, 0)';

// Stock levels and the value of seller-owned stock (FR-SEL-02, TC-SEL-02; DB spec 11.2, GET /seller/stock).
// Every one of the seller's variants, whatever the product's status: the stock is the seller's either way.
@Injectable()
export class StockService {
  async list(orgId: string, limit: number, cursor: Cursor | null, lowOnly: boolean): Promise<StockPage> {
    const db = currentDb();
    const params: unknown[] = [orgId, limit + 1];
    let where = 'p.seller_org_id = $1';
    if (lowOnly) where += ` AND ${AVAILABLE} <= coalesce(s.reorder_point, 0)`;
    if (cursor !== null && typeof cursor.t === 'string' && typeof cursor.k === 'string' && typeof cursor.id === 'string') {
      params.push(cursor.t, cursor.k, cursor.id);
      where += ` AND (p.title, v.sku, v.id) > ($3, $4, $5::uuid)`;
    }
    const rows = (
      await db.query<Omit<StockRow, 'value'> & { value: string | null }>(
        `SELECT v.id AS variant_id, p.id AS product_id, p.title AS product_title, p.status AS product_status, v.sku, v.option_values, v.unit, v.active,
                coalesce(s.on_hand, 0) AS on_hand, coalesce(s.reserved, 0) AS reserved, ${AVAILABLE} AS available,
                coalesce(s.reorder_point, 0) AS reorder_point, ${AVAILABLE} <= coalesce(s.reorder_point, 0) AS low_stock,
                c.unit_cost::int AS unit_cost, (coalesce(s.on_hand, 0)::bigint * c.unit_cost)::text AS value
           FROM catalog.variants v
           JOIN catalog.products p ON p.id = v.product_id
           LEFT JOIN catalog.stock_items s ON s.variant_id = v.id
           LEFT JOIN catalog.variant_costs c ON c.variant_id = v.id
          WHERE ${where}
          ORDER BY p.title, v.sku, v.id LIMIT $2`,
        params,
      )
    ).rows;
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      data: page.map((r) => ({ ...r, value: r.value === null ? null : Number(r.value) })),
      page: { has_more: more, next_cursor: more && last !== undefined ? encodeCursor({ t: last.product_title, k: last.sku, id: last.variant_id }) : null },
      seller_owned_stock: await this.sellerOwned(orgId),
    };
  }

  // Over all the seller's variants, not one page.
  async sellerOwned(orgId: string): Promise<SellerOwnedStock> {
    const r = (
      await currentDb().query<{ value: string; counted: number; not_counted: number }>(
        `SELECT coalesce(sum(coalesce(s.on_hand, 0)::bigint * c.unit_cost), 0)::text AS value,
                count(c.unit_cost)::int AS counted,
                (count(*) - count(c.unit_cost))::int AS not_counted
           FROM catalog.variants v
           JOIN catalog.products p ON p.id = v.product_id
           LEFT JOIN catalog.stock_items s ON s.variant_id = v.id
           LEFT JOIN catalog.variant_costs c ON c.variant_id = v.id
          WHERE p.seller_org_id = $1`,
        [orgId],
      )
    ).rows[0];
    return { value: Number(r?.value ?? 0), counted_variants: r?.counted ?? 0, not_counted_variants: r?.not_counted ?? 0 };
  }
}
