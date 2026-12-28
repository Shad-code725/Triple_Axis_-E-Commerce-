import { Injectable } from '@nestjs/common';
import { currentDb } from '../db/database.service';

export type OrderChannel = 'b2c' | 'b2b' | 'b2e';
export type OrderStatus = 'placed' | 'paid' | 'accepted' | 'packed' | 'shipped' | 'delivered' | 'completed' | 'cancelled' | 'refunded' | 'disputed';

// A window of Kigali calendar days, from and to inclusive (FR-DAT-03).
export interface DayWindow {
  from: string;
  to: string;
}

export interface DayRevenue {
  date: string;
  revenue: number;
  orders: number;
}

export interface ChannelRevenue {
  channel: OrderChannel;
  revenue: number;
  orders: number;
}

export interface VariantSales {
  variant_id: string;
  qty: number;
  revenue: number;
}

export interface QueuedOrder {
  id: string;
  reference: string;
  channel: OrderChannel;
  status: OrderStatus;
  payment_terms: string;
  total: number;
  placed_at: string;
  accept_by: string | null;
}

// Revenue counts an order that was paid and was not cancelled or refunded afterwards (ADR 0009, decided
// 21 December 2026); a disputed order counts until it is refunded. It is the order total in whole RWF, on the
// Kigali day it was paid.
const EARNING = `o.paid_at IS NOT NULL AND o.status NOT IN ('cancelled', 'refunded')`;
const PAID_DAY = `(o.paid_at AT TIME ZONE 'Africa/Kigali')::date`;
const PLACED_DAY = `(o.placed_at AT TIME ZONE 'Africa/Kigali')::date`;
// What waits on the seller: paid orders to accept, accepted to pack, packed to ship, and credit-term orders,
// which may be accepted before payment (DB spec 5.3).
const QUEUED = `(o.status IN ('paid', 'accepted', 'packed') OR (o.status = 'placed' AND o.payment_terms <> 'prepaid'))`;
const ISO = (c: string) => `to_char(${c} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

// The Orders module's read interface for one seller's orders (Architecture 3: other modules read orders
// through this, never the tables). Every query is limited to the seller organisation it is given.
@Injectable()
export class SellerOrdersReader {
  async revenueByDay(sellerOrgId: string, w: DayWindow): Promise<DayRevenue[]> {
    const rows = (
      await currentDb().query<{ date: string; revenue: string; orders: number }>(
        `SELECT d::date::text AS date, coalesce(sum(o.total), 0)::text AS revenue, count(o.id)::int AS orders
           FROM generate_series($2::date, $3::date, interval '1 day') AS d
           LEFT JOIN orders.orders o ON o.seller_org_id = $1 AND ${EARNING} AND ${PAID_DAY} = d::date
          GROUP BY d ORDER BY d`,
        [sellerOrgId, w.from, w.to],
      )
    ).rows;
    return rows.map((r) => ({ date: r.date, revenue: Number(r.revenue), orders: r.orders }));
  }

  // Orders placed in the window, by their status now.
  async ordersByStatus(sellerOrgId: string, w: DayWindow): Promise<Partial<Record<OrderStatus, number>>> {
    const rows = (
      await currentDb().query<{ status: OrderStatus; n: number }>(
        `SELECT o.status, count(*)::int AS n FROM orders.orders o
          WHERE o.seller_org_id = $1 AND ${PLACED_DAY} BETWEEN $2::date AND $3::date GROUP BY o.status ORDER BY o.status`,
        [sellerOrgId, w.from, w.to],
      )
    ).rows;
    return Object.fromEntries(rows.map((r) => [r.status, r.n]));
  }

  async revenueByChannel(sellerOrgId: string, w: DayWindow): Promise<ChannelRevenue[]> {
    const rows = (
      await currentDb().query<{ channel: OrderChannel; revenue: string; orders: number }>(
        `SELECT c.channel, coalesce(sum(o.total), 0)::text AS revenue, count(o.id)::int AS orders
           FROM unnest(ARRAY['b2c', 'b2b', 'b2e']) AS c(channel)
           LEFT JOIN orders.orders o ON o.channel = c.channel AND o.seller_org_id = $1 AND ${EARNING} AND ${PAID_DAY} BETWEEN $2::date AND $3::date
          GROUP BY c.channel ORDER BY array_position(ARRAY['b2c', 'b2b', 'b2e'], c.channel)`,
        [sellerOrgId, w.from, w.to],
      )
    ).rows;
    return rows.map((r) => ({ channel: r.channel, revenue: Number(r.revenue), orders: r.orders }));
  }

  // What each variant earned in the window, from the lines of the orders that count as revenue.
  async salesByVariant(sellerOrgId: string, w: DayWindow): Promise<VariantSales[]> {
    const rows = (
      await currentDb().query<{ variant_id: string; qty: number; revenue: string }>(
        `SELECT l.variant_id, sum(l.qty)::int AS qty, sum(l.line_total)::text AS revenue
           FROM orders.order_lines l JOIN orders.orders o ON o.id = l.order_id
          WHERE o.seller_org_id = $1 AND ${EARNING} AND ${PAID_DAY} BETWEEN $2::date AND $3::date
          GROUP BY l.variant_id`,
        [sellerOrgId, w.from, w.to],
      )
    ).rows;
    return rows.map((r) => ({ variant_id: r.variant_id, qty: r.qty, revenue: Number(r.revenue) }));
  }

  // The orders waiting on the seller, oldest first, and how many there are in all. accept_by is the deadline
  // while the order still waits to be accepted; once accepted it no longer applies.
  async queue(sellerOrgId: string, limit: number): Promise<{ total: number; orders: QueuedOrder[] }> {
    const db = currentDb();
    const total = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM orders.orders o WHERE o.seller_org_id = $1 AND ${QUEUED}`, [sellerOrgId])).rows[0]?.n ?? 0;
    const rows = (
      await db.query<Omit<QueuedOrder, 'total'> & { total: string }>(
        `SELECT o.id, o.reference, o.channel, o.status, o.payment_terms, o.total::text AS total, ${ISO('o.placed_at')} AS placed_at,
                CASE WHEN o.status IN ('placed', 'paid') AND o.accept_by IS NOT NULL THEN ${ISO('o.accept_by')} END AS accept_by
           FROM orders.orders o WHERE o.seller_org_id = $1 AND ${QUEUED}
          ORDER BY o.placed_at, o.id LIMIT $2`,
        [sellerOrgId, limit],
      )
    ).rows;
    return { total, orders: rows.map((r) => ({ ...r, total: Number(r.total) })) };
  }
}
