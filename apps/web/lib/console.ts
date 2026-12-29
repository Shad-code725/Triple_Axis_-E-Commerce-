import { DISPLAY_TIME_ZONE } from '@mercado-atlas/shared';
import { api, type ApiResult } from './api';
import type { Attribute } from './categories';
import type { Membership } from './me';

// The Business Console's view of the API (Sprint 4; FR-PLT-14, FR-SEL-01, FR-SEL-02; ADR 0009).

export type Channel = 'b2c' | 'b2b' | 'b2e';
export const CHANNELS: Array<{ value: Channel; label: string; hint: string }> = [
  { value: 'b2c', label: 'Shoppers (B2C)', hint: 'People buying for themselves.' },
  { value: 'b2b', label: 'Businesses (B2B)', hint: 'Shops, cafes and offices buying to restock.' },
  { value: 'b2e', label: 'Enterprises (B2E)', hint: 'Organisations buying through requests for quotation.' },
];
export const channelLabel = (c: Channel) => CHANNELS.find((x) => x.value === c)?.label ?? c;

export type ProductStatus = 'draft' | 'pending_review' | 'active' | 'paused' | 'rejected';
export const STATUS_LABEL: Record<ProductStatus, string> = {
  draft: 'Draft',
  pending_review: 'Waiting for review',
  active: 'Listed',
  paused: 'Paused',
  rejected: 'Sent back',
};
export const EDITABLE: readonly ProductStatus[] = ['draft', 'rejected'];

export interface Variant {
  id: string;
  sku: string;
  option_values: Record<string, string>;
  unit: string;
  pack_size: number;
  min_order_qty: number;
  active: boolean;
  price: number | null;
  on_hand: number;
  reserved: number;
  reorder_point: number;
  unit_cost: number | null;
  etag: string;
}

export interface ProductImage {
  id: string;
  content_type: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  alt_text: string;
  sort_order: number;
  url: string;
  etag: string;
}

export interface Product {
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
  variants: Variant[];
  images: ProductImage[];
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

export interface Page<T> {
  data: T[];
  page: { next_cursor: string | null; has_more: boolean };
}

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
  available: number;
  reorder_point: number;
  low_stock: boolean;
  unit_cost: number | null;
  value: number | null;
}

export interface StockPage extends Page<StockRow> {
  seller_owned_stock: { value: number; counted_variants: number; not_counted_variants: number };
}

export interface Dashboard {
  days: number;
  from: string;
  to: string;
  revenue: { total: number; orders: number; by_day: Array<{ date: string; revenue: number; orders: number }> };
  orders_by_status: Partial<Record<OrderStatus, number>>;
  channel_mix: Array<{ channel: Channel; revenue: number; orders: number }>;
  top_products: Array<{ product_id: string; title: string; qty: number; revenue: number }>;
  low_stock: { items: Array<{ variant_id: string; product_id: string; product_title: string; sku: string; available: number; reorder_point: number }>; has_more: boolean };
  order_queue: {
    total: number;
    orders: Array<{ id: string; reference: string; channel: Channel; status: OrderStatus; payment_terms: string; total: number; placed_at: string; accept_by: string | null }>;
  };
}

export type OrderStatus = 'placed' | 'paid' | 'accepted' | 'packed' | 'shipped' | 'delivered' | 'completed' | 'cancelled' | 'refunded' | 'disputed';
export const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  placed: 'Placed',
  paid: 'Paid',
  accepted: 'Accepted',
  packed: 'Packed',
  shipped: 'Shipped',
  delivered: 'Delivered',
  completed: 'Completed',
  cancelled: 'Cancelled',
  refunded: 'Refunded',
  disputed: 'Disputed',
};

export interface CategoryNode {
  id: string;
  slug: string;
  name: string;
  required_attributes: Attribute[];
  children: CategoryNode[];
}

// The public tree in reading order, each with the names above it, for a category picker.
export function categoryOptions(nodes: CategoryNode[], trail: string[] = []): Array<{ node: CategoryNode; path: string }> {
  return nodes.flatMap((n) => [{ node: n, path: [...trail, n.name].join(' › ') }, ...categoryOptions(n.children, [...trail, n.name])]);
}

// A product as the admin reviews it (GET /staff/products; Sprint 5 task 1). No unit costs: only the seller
// sees those (TC-SEL-02).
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
  submitted_at: string;
  reviewed_at: string | null;
  variants: Array<{ id: string; sku: string; option_values: Record<string, string>; unit: string; pack_size: number; min_order_qty: number; active: boolean; price: number | null; on_hand: number }>;
  images: Array<{ id: string; content_type: string; alt_text: string; sort_order: number; url: string }>;
}

// Whole Rwandan francs, as people in Kigali write them (FR-DAT-03): "68,000 RWF".
export function rwf(amount: number): string {
  return `${new Intl.NumberFormat('en-RW', { maximumFractionDigits: 0 }).format(amount)} RWF`;
}

export function kigaliDateTime(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: DISPLAY_TIME_ZONE, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
}

export function shortDate(date: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(new Date(`${date}T00:00:00Z`));
}

// Who in a seller organisation may do what (DB spec 11; ADR 0009): the four seller roles work on products
// and stock; every member sees the dashboard.
export const SELLER_ROLES = ['owner', 'manager', 'stock_clerk', 'finance'];
export const canEditCatalogue = (m: Membership) => SELLER_ROLES.includes(m.role);

// Photos (ADR 0009): JPEG, PNG or WebP up to 5 MB, at most 8 a product.
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
export const PHOTOS_PER_PRODUCT = 8;

async function sha256(file: File): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const failed = (detail: string): ApiResult<never> => ({ ok: false, problem: { status: 0, code: 'upload_failed', detail, errors: [], retryAfterSeconds: null } });

// One photo: a signed URL from POST /uploads, the file straight to quarantine storage, then attached, which
// runs the checks (type, size, malware scan, re-encoding that drops location data).
export async function sendPhoto(file: File, productId: string, altText: string, org: string, csrf: string | undefined): Promise<ApiResult<Product>> {
  const type = PHOTO_TYPES.find((t) => t === file.type);
  if (type === undefined) return failed('Choose a JPEG, PNG or WebP photo.');
  if (file.size > PHOTO_MAX_BYTES) return failed('The photo is larger than 5 MB. Choose a smaller one.');
  const ticket = await api<{ storage_key: string; upload_url: string; headers: Record<string, string> }>(
    'POST',
    'uploads',
    { purpose: 'product_image', content_type: type, size_bytes: file.size },
    csrf,
  );
  if (!ticket.ok) return ticket;
  const stored = await fetch(ticket.data.upload_url, { method: 'PUT', headers: ticket.data.headers, body: file }).then(
    (res) => res.ok,
    () => false,
  );
  if (!stored) return failed('The photo did not reach us. Check your connection and send it again.');
  return api<Product>('POST', `seller/products/${productId}/images`, { storage_key: ticket.data.storage_key, sha256: await sha256(file), alt_text: altText }, csrf, org);
}

// A photo of the seller's own product, drafts included: read with the organisation header, shown from memory.
export async function photoUrl(productId: string, imageId: string, org: string): Promise<string | null> {
  try {
    const res = await fetch(`/api/v1/seller/products/${productId}/images/${imageId}`, { headers: { 'X-Organisation-Id': org }, credentials: 'same-origin', cache: 'no-store' });
    return res.ok ? URL.createObjectURL(await res.blob()) : null;
  } catch {
    return null;
  }
}
