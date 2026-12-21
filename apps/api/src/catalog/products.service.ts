import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { ApiError, type FieldError } from '../common/errors';
import { etagOf } from '../common/etag';
import { encodeCursor, type Cursor, type Page } from '../common/pagination';
import { currentDb } from '../db/database.service';
import type { RequiredAttribute } from './categories.service';

export type Channel = 'b2c' | 'b2b' | 'b2e';
export const CHANNELS: readonly Channel[] = ['b2c', 'b2b', 'b2e'];
export type ProductStatus = 'draft' | 'pending_review' | 'active' | 'paused' | 'rejected';
// Only these may be edited or sent for review until the moderation hold (Sprint 6) says otherwise (ADR 0009).
const EDITABLE: readonly ProductStatus[] = ['draft', 'rejected'];

export interface VariantView {
  id: string;
  sku: string;
  option_values: Record<string, string>;
  unit: string;
  pack_size: number;
  min_order_qty: number;
  active: boolean;
  // The list price in integer RWF (ADR 0009: one price, the same in every channel the product is shown in).
  price: number | null;
  on_hand: number;
  reserved: number;
  reorder_point: number;
  // Seen by the seller's own organisation only (TC-SEL-02).
  unit_cost: number | null;
  // What PATCH /seller/variants/{id} needs in If-Match (ADR 0004: an item read inside another resource).
  etag: string;
}

// A product photo (ADR 0009). url is the public address, which answers only while the product is listed;
// the seller's own console reads the file through GET /seller/products/{id}/images/{imageId}.
export interface ImageView {
  id: string;
  content_type: 'image/jpeg' | 'image/png' | 'image/webp';
  size_bytes: number;
  width: number | null;
  height: number | null;
  alt_text: string;
  sort_order: number;
  url: string;
  // What PATCH /seller/products/{id}/images/{imageId} needs in If-Match.
  etag: string;
}

export interface ProductView {
  id: string;
  category_id: string;
  title: string;
  description: string;
  status: ProductStatus;
  channels: Channel[];
  attributes: Record<string, string>;
  moderation_note: string | null;
  created_at: string;
  updated_at: string;
  variants: VariantView[];
  images: ImageView[];
  // What still stands between this product and review: the empty lists mean it can be sent.
  missing_attributes: string[];
  unpriced_channels: Channel[];
}

export interface ProductSummary {
  id: string;
  title: string;
  status: ProductStatus;
  channels: Channel[];
  category_id: string;
  variant_count: number;
  on_hand: number;
  updated_at: string;
}

export interface ProductInput {
  category_id: string;
  title: string;
  description?: string | undefined;
  channels: Channel[];
  attributes?: Record<string, string> | undefined;
}

export interface VariantInput {
  sku: string;
  option_values?: Record<string, string> | undefined;
  unit: string;
  pack_size?: number | undefined;
  min_order_qty?: number | undefined;
  price: number;
  opening_stock?: number | undefined;
  reorder_point?: number | undefined;
  unit_cost?: number | undefined;
}

export interface VariantChange {
  sku?: string | undefined;
  option_values?: Record<string, string> | undefined;
  unit?: string | undefined;
  pack_size?: number | undefined;
  min_order_qty?: number | undefined;
  active?: boolean | undefined;
  price?: number | undefined;
  reorder_point?: number | undefined;
  unit_cost?: number | undefined;
}

const ISO = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const PRODUCT_COLUMNS = `p.id, p.category_id, p.title, p.description, p.status, p.channels, p.attributes, p.moderation_note,
  ${ISO('p.created_at')} AS created_at, ${ISO('p.updated_at')} AS updated_at`;
// The list price: minimum quantity 1, no buyer, valid now; b2c first when there is one.
const LIST_PRICE = `(SELECT r.unit_price FROM catalog.price_rules r
   WHERE r.variant_id = v.id AND r.buyer_org_id IS NULL AND r.min_qty = 1 AND r.valid_from <= now() AND (r.valid_to IS NULL OR r.valid_to > now())
   ORDER BY array_position(ARRAY['b2c','b2b','b2e'], r.channel) LIMIT 1)`;

interface PgError {
  code?: string;
  message?: string;
  detail?: string;
  constraint?: string;
}

const fieldError = (field: string, code: string, message: string): ApiError => new ApiError('validation_failed', undefined, [{ field, code, message }]);

// The seller's products (FR-PLT-14, TC-PLT-14; ADR 0009). Every query runs as app_user for the organisation
// in X-Organisation-Id, so row-level security keeps each seller to its own rows (NFR-SEC-02); the checks
// here give clear answers first.
@Injectable()
export class ProductsService {
  constructor(private readonly audit: AuditService) {}

  async list(status: ProductStatus | undefined, limit: number, cursor: Cursor | null, orgId: string): Promise<Page<ProductSummary>> {
    const params: unknown[] = [orgId, limit + 1];
    let where = 'p.seller_org_id = $1';
    if (status !== undefined) {
      params.push(status);
      where += ` AND p.status = $${params.length}`;
    }
    if (cursor !== null && typeof cursor.u === 'string' && typeof cursor.id === 'string') {
      params.push(cursor.u, cursor.id);
      where += ` AND (p.updated_at, p.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
    }
    const rows = (
      await currentDb().query<ProductSummary & { u: string }>(
        `SELECT p.id, p.title, p.status, p.channels, p.category_id, ${ISO('p.updated_at')} AS updated_at, p.updated_at::text AS u,
                (SELECT count(*)::int FROM catalog.variants v WHERE v.product_id = p.id) AS variant_count,
                (SELECT coalesce(sum(s.on_hand), 0)::int FROM catalog.variants v JOIN catalog.stock_items s ON s.variant_id = v.id WHERE v.product_id = p.id) AS on_hand
           FROM catalog.products p WHERE ${where} ORDER BY p.updated_at DESC, p.id DESC LIMIT $2`,
        params,
      )
    ).rows;
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      data: page.map(({ u: _u, ...r }) => r),
      page: { has_more: more, next_cursor: more && last !== undefined ? encodeCursor({ u: last.u, id: last.id }) : null },
    };
  }

  async get(id: string, orgId: string, lock = false): Promise<ProductView> {
    const db = currentDb();
    const p = (
      await db.query<Omit<ProductView, 'variants' | 'images' | 'missing_attributes' | 'unpriced_channels'>>(
        `SELECT ${PRODUCT_COLUMNS} FROM catalog.products p WHERE p.id = $1 AND p.seller_org_id = $2${lock ? ' FOR UPDATE' : ''}`,
        [id, orgId],
      )
    ).rows[0];
    if (p === undefined) throw new ApiError('not_found');
    const variantRows = (
      await db.query<Omit<VariantView, 'etag'>>(
        `SELECT v.id, v.sku, v.option_values, v.unit, v.pack_size, v.min_order_qty, v.active, ${LIST_PRICE}::int AS price,
                coalesce(s.on_hand, 0) AS on_hand, coalesce(s.reserved, 0) AS reserved, coalesce(s.reorder_point, 0) AS reorder_point,
                c.unit_cost::int AS unit_cost
           FROM catalog.variants v
           LEFT JOIN catalog.stock_items s ON s.variant_id = v.id
           LEFT JOIN catalog.variant_costs c ON c.variant_id = v.id
          WHERE v.product_id = $1 ORDER BY v.sku`,
        [id],
      )
    ).rows;
    const variants = variantRows.map((v) => ({ ...v, etag: etagOf(v) }));
    const imageRows = (
      await db.query<Omit<ImageView, 'url' | 'etag'>>(
        `SELECT id, content_type, size_bytes, width, height, alt_text, sort_order FROM catalog.product_images
          WHERE product_id = $1 ORDER BY sort_order, created_at, id`,
        [id],
      )
    ).rows;
    const images = imageRows.map((i) => ({ ...i, url: `/api/v1/catalog/images/${i.id}`, etag: etagOf(i) }));
    const blockers = (
      await db.query<{ missing: string[]; unpriced: Channel[] }>('SELECT catalog.missing_attributes($1, $2::jsonb) AS missing, catalog.unpriced_channels($3, $4::text[]) AS unpriced', [
        p.category_id, JSON.stringify(p.attributes), id, p.channels,
      ])
    ).rows[0];
    return { ...p, variants, images, missing_attributes: blockers?.missing ?? [], unpriced_channels: blockers?.unpriced ?? [] };
  }

  async create(orgId: string, input: ProductInput): Promise<ProductView> {
    const attributes = await this.checkAttributes(input.category_id, input.attributes ?? {});
    const id = await this.guarded(async () =>
      (
        await currentDb().query<{ id: string }>(
          `INSERT INTO catalog.products (seller_org_id, category_id, title, description, channels, attributes)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb) RETURNING id`,
          [orgId, input.category_id, input.title, input.description ?? '', input.channels, JSON.stringify(attributes)],
        )
      ).rows[0]?.id,
    );
    if (id === undefined) throw new ApiError('internal_error');
    return this.get(id, orgId);
  }

  async update(orgId: string, id: string, change: Partial<ProductInput>): Promise<ProductView> {
    const before = await this.get(id, orgId, true);
    this.assertEditable(before);
    const category = change.category_id ?? before.category_id;
    const attributes = await this.checkAttributes(category, change.attributes ?? before.attributes);
    await this.guarded(() =>
      currentDb().query(
        `UPDATE catalog.products SET category_id = $2, title = $3, description = $4, channels = $5, attributes = $6::jsonb, updated_at = now() WHERE id = $1`,
        [id, category, change.title ?? before.title, change.description ?? before.description, change.channels ?? before.channels, JSON.stringify(attributes)],
      ),
    );
    // A channel added later gets each variant's list price, so one price holds in every channel (ADR 0009).
    if (change.channels !== undefined) {
      for (const v of before.variants) if (v.price !== null) await this.setListPrice(v.id, change.channels, v.price);
    }
    return this.get(id, orgId);
  }

  // Sends a draft for review (FR-PLT-14). The route is verified-only (ADR 0008); the database refuses a
  // product that lacks a required attribute or a price in one of its channels (migration 17, TC-PLT-16).
  async submit(orgId: string, id: string): Promise<ProductView> {
    const before = await this.get(id, orgId, true);
    this.assertEditable(before, 'Only a draft or a rejected product can be sent for review.');
    const problems: FieldError[] = [
      ...before.missing_attributes.map((k) => ({ field: `attributes.${k}`, code: 'required', message: 'This category needs a value for this detail.' })),
      ...before.unpriced_channels.map((c) => ({ field: `channels.${c}`, code: 'unpriced', message: 'Give an active variant with a price before sending the product for review.' })),
    ];
    if (problems.length > 0) throw new ApiError('validation_failed', 'The product is not ready for review.', problems);
    await this.guarded(() => currentDb().query(`UPDATE catalog.products SET status = 'pending_review', moderation_note = NULL, updated_at = now() WHERE id = $1`, [id]));
    await this.audit.record({ action: 'product.submitted', subjectType: 'product', subjectId: id, details: { organisation_id: orgId, from: before.status } });
    return this.get(id, orgId);
  }

  async addVariant(orgId: string, productId: string, input: VariantInput, userId: string): Promise<ProductView> {
    const product = await this.get(productId, orgId, true);
    this.assertEditable(product);
    const db = currentDb();
    const id = await this.guarded(async () =>
      (
        await db.query<{ id: string }>(
          `INSERT INTO catalog.variants (product_id, sku, option_values, unit, pack_size, min_order_qty) VALUES ($1, $2, $3::jsonb, $4, $5, $6) RETURNING id`,
          [productId, input.sku, JSON.stringify(input.option_values ?? {}), input.unit, input.pack_size ?? 1, input.min_order_qty ?? 1],
        )
      ).rows[0]?.id,
    );
    if (id === undefined) throw new ApiError('internal_error');
    await this.setListPrice(id, product.channels, input.price);
    const opening = input.opening_stock ?? 0;
    await db.query('INSERT INTO catalog.stock_items (variant_id, on_hand, reorder_point) VALUES ($1, $2, $3)', [id, opening, input.reorder_point ?? 0]);
    // Every change to on_hand is a movement (DB spec 3.2); the opening stock is a receipt.
    if (opening > 0) {
      await db.query(`INSERT INTO catalog.stock_movements (variant_id, delta, reason, note, created_by) VALUES ($1, $2, 'receive', 'Opening stock', $3)`, [id, opening, userId]);
    }
    if (input.unit_cost !== undefined) await this.setUnitCost(id, input.unit_cost, userId);
    await this.touch(productId);
    return this.get(productId, orgId);
  }

  async variantOwner(variantId: string, orgId: string): Promise<string> {
    const row = (
      await currentDb().query<{ product_id: string }>(
        'SELECT v.product_id FROM catalog.variants v JOIN catalog.products p ON p.id = v.product_id WHERE v.id = $1 AND p.seller_org_id = $2',
        [variantId, orgId],
      )
    ).rows[0];
    if (row === undefined) throw new ApiError('not_found');
    return row.product_id;
  }

  async variant(variantId: string, orgId: string): Promise<VariantView> {
    const productId = await this.variantOwner(variantId, orgId);
    const v = (await this.get(productId, orgId)).variants.find((x) => x.id === variantId);
    if (v === undefined) throw new ApiError('not_found');
    return v;
  }

  async updateVariant(orgId: string, variantId: string, change: VariantChange, userId: string): Promise<ProductView> {
    const productId = await this.variantOwner(variantId, orgId);
    const product = await this.get(productId, orgId, true);
    this.assertEditable(product);
    const before = product.variants.find((v) => v.id === variantId);
    if (before === undefined) throw new ApiError('not_found');
    const db = currentDb();
    await this.guarded(() =>
      db.query(`UPDATE catalog.variants SET sku = $2, option_values = $3::jsonb, unit = $4, pack_size = $5, min_order_qty = $6, active = $7 WHERE id = $1`, [
        variantId,
        change.sku ?? before.sku,
        JSON.stringify(change.option_values ?? before.option_values),
        change.unit ?? before.unit,
        change.pack_size ?? before.pack_size,
        change.min_order_qty ?? before.min_order_qty,
        change.active ?? before.active,
      ]),
    );
    if (change.price !== undefined) await this.setListPrice(variantId, product.channels, change.price);
    if (change.reorder_point !== undefined) {
      await db.query('UPDATE catalog.stock_items SET reorder_point = $2, updated_at = now() WHERE variant_id = $1', [variantId, change.reorder_point]);
    }
    // A unit cost can be set or changed, not removed: costs have no delete grant (migration 17).
    if (change.unit_cost !== undefined) await this.setUnitCost(variantId, change.unit_cost, userId);
    await this.touch(productId);
    return this.get(productId, orgId);
  }

  assertEditable(p: ProductView, message = 'Only a draft or a rejected product can be changed for now.'): void {
    if (!EDITABLE.includes(p.status)) throw new ApiError('product_conflict', message);
  }

  // The catalogue's read interface for reports (Architecture 3): the product behind each of the seller's
  // variants. Variants of other sellers are not returned.
  async productsOfVariants(orgId: string, variantIds: string[]): Promise<Map<string, { product_id: string; title: string }>> {
    if (variantIds.length === 0) return new Map();
    const rows = (
      await currentDb().query<{ variant_id: string; product_id: string; title: string }>(
        `SELECT v.id AS variant_id, p.id AS product_id, p.title FROM catalog.variants v JOIN catalog.products p ON p.id = v.product_id
          WHERE v.id = ANY ($1::uuid[]) AND p.seller_org_id = $2`,
        [variantIds, orgId],
      )
    ).rows;
    return new Map(rows.map((r) => [r.variant_id, { product_id: r.product_id, title: r.title }]));
  }

  async touch(productId: string): Promise<void> {
    await currentDb().query('UPDATE catalog.products SET updated_at = now() WHERE id = $1', [productId]);
  }

  // One list price per variant in each channel the product is shown in (ADR 0009). Tier breaks and buyer
  // prices are FR-PLT-15 and FR-SEL-05 (Sprint 6) and are left as they are.
  private async setListPrice(variantId: string, channels: readonly Channel[], price: number): Promise<void> {
    const db = currentDb();
    for (const channel of channels) {
      const updated = await db.query(
        `UPDATE catalog.price_rules SET unit_price = $3
          WHERE variant_id = $1 AND channel = $2 AND buyer_org_id IS NULL AND min_qty = 1 AND valid_from <= now() AND (valid_to IS NULL OR valid_to > now())`,
        [variantId, channel, price],
      );
      if ((updated.rowCount ?? 0) === 0) {
        await db.query('INSERT INTO catalog.price_rules (variant_id, channel, min_qty, unit_price) VALUES ($1, $2, 1, $3)', [variantId, channel, price]);
      }
    }
  }

  private async setUnitCost(variantId: string, cost: number, userId: string): Promise<void> {
    await currentDb().query(
      `INSERT INTO catalog.variant_costs (variant_id, unit_cost, updated_by) VALUES ($1, $2, $3)
       ON CONFLICT (variant_id) DO UPDATE SET unit_cost = EXCLUDED.unit_cost, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [variantId, cost, userId],
    );
  }

  // The values a product gives for its category's details: a number must be a number, a choice one of its
  // options. A key the category does not define is refused, so a typo is not stored silently.
  private async checkAttributes(categoryId: string, attributes: Record<string, string>): Promise<Record<string, string>> {
    const cat = (
      await currentDb().query<{ active: boolean; required_attributes: RequiredAttribute[] }>('SELECT active, required_attributes FROM catalog.categories WHERE id = $1', [categoryId])
    ).rows[0];
    if (cat === undefined) throw fieldError('category_id', 'not_found', 'No category has this ID.');
    const defs = new Map(cat.required_attributes.map((a) => [a.key, a]));
    const errors: FieldError[] = [];
    const clean: Record<string, string> = {};
    for (const [key, raw] of Object.entries(attributes)) {
      const value = raw.trim();
      const def = defs.get(key);
      if (def === undefined) {
        errors.push({ field: `attributes.${key}`, code: 'unknown', message: 'This category does not ask for this detail.' });
        continue;
      }
      if (value === '') continue;
      if (def.type === 'number' && !/^-?\d+(\.\d+)?$/.test(value)) errors.push({ field: `attributes.${key}`, code: 'not_a_number', message: `${def.label} must be a number.` });
      else if (def.type === 'choice' && !def.options.includes(value)) errors.push({ field: `attributes.${key}`, code: 'not_an_option', message: `${def.label} must be one of ${def.options.join(', ')}.` });
      else clean[key] = value;
    }
    if (errors.length > 0) throw new ApiError('validation_failed', undefined, errors);
    return clean;
  }

  private async guarded<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (e) {
      const err = e as PgError;
      if (err.code === '23514' && /is turned off/.test(err.message ?? '')) throw fieldError('category_id', 'turned_off', 'This category is turned off. Choose another.');
      if (err.code === '23503' && (err.constraint ?? '').includes('category')) throw fieldError('category_id', 'not_found', 'No category has this ID.');
      if (err.code === '23505' && err.constraint === 'variants_product_id_sku_key') throw fieldError('sku', 'taken', 'Another variant of this product already uses this SKU.');
      if (err.code === '23514' && /^missing required attributes/.test(err.message ?? '')) {
        const keys = (err.detail ?? '').replace(/^missing_attributes:/, '').split(',').filter((k) => k !== '');
        throw new ApiError('validation_failed', 'The product is not ready for review.', keys.map((k) => ({ field: `attributes.${k}`, code: 'required', message: 'This category needs a value for this detail.' })));
      }
      if (err.code === '23514' && /^no RWF price/.test(err.message ?? '')) {
        const chans = (err.detail ?? '').replace(/^unpriced_channels:/, '').split(',').filter((k) => k !== '');
        throw new ApiError('validation_failed', 'The product is not ready for review.', chans.map((c) => ({ field: `channels.${c}`, code: 'unpriced', message: 'Give an active variant with a price before sending the product for review.' })));
      }
      throw e;
    }
  }
}
