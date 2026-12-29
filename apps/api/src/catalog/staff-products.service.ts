import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { ApiError } from '../common/errors';
import { type Cursor, type Page, toPage } from '../common/pagination';
import { currentDb } from '../db/database.service';
import type { Channel, ProductStatus } from './products.service';

// A product as the admin reviews it (Sprint 5 task 1; DB spec 11: GET /staff/products). Everything a buyer
// would see, plus the seller and where it stands. The seller's unit costs are left out: only the seller's
// own organisation sees them (TC-SEL-02).
export interface ReviewProduct {
  id: string;
  title: string;
  description: string;
  status: ProductStatus;
  channels: Channel[];
  attributes: Record<string, string>;
  category: { id: string; name: string };
  seller: { id: string; legal_name: string; verification_status: string };
  moderation_note: string | null;
  // When the product was last sent for review: it cannot change while it waits.
  submitted_at: string;
  reviewed_at: string | null;
  variants: Array<{
    id: string;
    sku: string;
    option_values: Record<string, string>;
    unit: string;
    pack_size: number;
    min_order_qty: number;
    active: boolean;
    price: number | null;
    on_hand: number;
  }>;
  images: Array<{ id: string; content_type: string; alt_text: string; sort_order: number; url: string }>;
}

export type ProductDecision = 'approved' | 'rejected';

const ISO = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const COLUMNS = `p.id, p.title, p.description, p.status, p.channels, p.attributes,
  jsonb_build_object('id', c.id, 'name', c.name) AS category,
  jsonb_build_object('id', o.id, 'legal_name', o.legal_name, 'verification_status', o.verification_status) AS seller,
  p.moderation_note, ${ISO('p.updated_at')} AS submitted_at, ${ISO('p.reviewed_at')} AS reviewed_at`;
const FROM = `catalog.products p JOIN catalog.categories c ON c.id = p.category_id JOIN identity.organisations o ON o.id = p.seller_org_id`;
const LIST_PRICE = `(SELECT r.unit_price FROM catalog.price_rules r
   WHERE r.variant_id = v.id AND r.buyer_org_id IS NULL AND r.min_qty = 1 AND r.valid_from <= now() AND (r.valid_to IS NULL OR r.valid_to > now())
   ORDER BY array_position(ARRAY['b2c','b2b','b2e'], r.channel) LIMIT 1)`;

type Row = Omit<ReviewProduct, 'variants' | 'images'>;

// Staff review of products (DB spec 11: GET /staff/products and POST /staff/products/{id}/decision; admins
// decide, product owner 28 December 2026). Staff routes run as app_service; migration 18 still checks that
// the decider is an admin outside the seller's organisation, that a send-back has a note and that only a
// product waiting for review is decided, and migration 14 that the seller is verified and not suspended.
@Injectable()
export class StaffProductsService {
  constructor(private readonly audit: AuditService) {}

  // Products waiting for review, the one waiting longest first.
  async queue(limit: number, after: { submitted_at: string; id: string } | null): Promise<Page<ReviewProduct>> {
    const params: unknown[] = [limit + 1];
    let where = `p.status = 'pending_review'`;
    if (after !== null) {
      params.push(after.submitted_at, after.id);
      where += ` AND (p.updated_at, p.id) > ($2::timestamptz, $3::uuid)`;
    }
    const rows = await currentDb().query<Row>(`SELECT ${COLUMNS} FROM ${FROM} WHERE ${where} ORDER BY p.updated_at, p.id LIMIT $1`, params);
    const products = await this.complete(rows.rows);
    return toPage(products, limit, (last): Cursor => ({ submitted_at: last.submitted_at, id: last.id }));
  }

  async get(id: string): Promise<ReviewProduct> {
    const rows = await currentDb().query<Row>(`SELECT ${COLUMNS} FROM ${FROM} WHERE p.id = $1`, [id]);
    const [one] = await this.complete(rows.rows);
    if (one === undefined) throw new ApiError('not_found');
    return one;
  }

  // The photo a reviewer opens: any status, since review happens before the photo is public.
  async imageOf(productId: string, imageId: string): Promise<void> {
    const found = await currentDb().query('SELECT 1 FROM catalog.product_images WHERE id = $1 AND product_id = $2', [imageId, productId]);
    if ((found.rowCount ?? 0) === 0) throw new ApiError('not_found');
  }

  // Approve (the product is listed) or send back with a note for the seller (FR-PLT-14; the R1 gate).
  // Audited in the request transaction (FR-PLT-45, ADR 0005).
  async decide(id: string, adminId: string, decision: ProductDecision, note: string | null): Promise<ReviewProduct> {
    const db = currentDb();
    const locked = await db.query<{ status: ProductStatus; seller_org_id: string; verification_status: string }>(
      `SELECT p.status, p.seller_org_id, o.verification_status FROM catalog.products p JOIN identity.organisations o ON o.id = p.seller_org_id
        WHERE p.id = $1 FOR UPDATE OF p`,
      [id],
    );
    const p = locked.rows[0];
    if (p === undefined) throw new ApiError('not_found');
    // An admin never decides for an organisation they belong to, as for verification (product owner,
    // 18 December 2026). The refusal is audited even though the request rolls back; migration 18 holds it too.
    const member = await db.query(`SELECT 1 FROM identity.memberships WHERE organisation_id = $1 AND user_id = $2 AND status = 'active'`, [p.seller_org_id, adminId]);
    if ((member.rowCount ?? 0) > 0) {
      const refused = new ApiError('forbidden', 'You cannot decide a product of an organisation you belong to. Another admin must decide it.');
      refused.refusalAudit = {
        action: 'product.decision_refused',
        subjectType: 'product',
        subjectId: id,
        details: { organisation_id: p.seller_org_id, decision, why: 'admin_is_member' },
      };
      throw refused;
    }
    if (p.status !== 'pending_review') throw new ApiError('product_conflict', 'Only a product waiting for review can be decided.');
    if (decision === 'approved' && p.verification_status !== 'verified') {
      throw new ApiError('verification_required', p.verification_status === 'suspended' ? 'The seller is suspended: its products cannot be listed.' : 'The seller is not verified: its products cannot be listed.');
    }
    await db.query(`UPDATE catalog.products SET status = $2, moderation_note = $3, reviewed_by = $4, updated_at = now() WHERE id = $1`, [
      id,
      decision === 'approved' ? 'active' : 'rejected',
      decision === 'approved' ? null : note,
      adminId,
    ]);
    await this.audit.record({
      action: 'product.decided',
      subjectType: 'product',
      subjectId: id,
      details: { organisation_id: p.seller_org_id, decision, note: decision === 'approved' ? null : note },
    });
    return this.get(id);
  }

  private async complete(rows: Row[]): Promise<ReviewProduct[]> {
    if (rows.length === 0) return [];
    const db = currentDb();
    const ids = rows.map((r) => r.id);
    const variants = await db.query<ReviewProduct['variants'][number] & { product_id: string }>(
      `SELECT v.product_id, v.id, v.sku, v.option_values, v.unit, v.pack_size, v.min_order_qty, v.active, ${LIST_PRICE}::int AS price,
              coalesce(s.on_hand, 0) AS on_hand
         FROM catalog.variants v LEFT JOIN catalog.stock_items s ON s.variant_id = v.id
        WHERE v.product_id = ANY($1::uuid[]) ORDER BY v.sku`,
      [ids],
    );
    const images = await db.query<{ product_id: string; id: string; content_type: string; alt_text: string; sort_order: number }>(
      `SELECT product_id, id, content_type, alt_text, sort_order FROM catalog.product_images
        WHERE product_id = ANY($1::uuid[]) ORDER BY sort_order, created_at, id`,
      [ids],
    );
    return rows.map((r) => ({
      ...r,
      variants: variants.rows.filter((v) => v.product_id === r.id).map(({ product_id: _p, ...v }) => v),
      images: images.rows
        .filter((i) => i.product_id === r.id)
        .map(({ product_id: _p, ...i }) => ({ ...i, url: `/api/v1/staff/products/${r.id}/images/${i.id}` })),
    }));
  }
}
