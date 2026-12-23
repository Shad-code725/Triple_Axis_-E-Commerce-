import { Injectable } from '@nestjs/common';
import { kigaliParts } from '@mercado-atlas/shared';
import { ProductsService } from '../catalog/products.service';
import { StockService } from '../catalog/stock.service';
import { type ChannelRevenue, type DayRevenue, type DayWindow, type OrderStatus, type QueuedOrder, SellerOrdersReader } from '../orders/orders.reader';

export interface TopProduct {
  product_id: string;
  title: string;
  qty: number;
  revenue: number;
}

export interface LowStockAlert {
  variant_id: string;
  product_id: string;
  product_title: string;
  sku: string;
  available: number;
  reorder_point: number;
}

export interface Dashboard {
  days: number;
  from: string;
  to: string;
  revenue: { total: number; orders: number; by_day: DayRevenue[] };
  orders_by_status: Partial<Record<OrderStatus, number>>;
  channel_mix: ChannelRevenue[];
  top_products: TopProduct[];
  low_stock: { items: LowStockAlert[]; has_more: boolean };
  order_queue: { total: number; orders: QueuedOrder[] };
}

export const TOP_PRODUCTS = 5;
export const LOW_STOCK_SHOWN = 10;
export const QUEUE_SHOWN = 10;

// The last `days` Kigali calendar days, today included (FR-DAT-03).
export function kigaliWindow(days: number, now = new Date()): DayWindow {
  const p = kigaliParts(now);
  const today = Date.UTC(p.year, p.month - 1, p.day);
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return { from: day(today - (days - 1) * 86_400_000), to: day(today) };
}

// The seller dashboard (FR-SEL-01, TC-SEL-01; ADR 0009). The Reporting module owns the figures; it reads
// orders through the Orders module and products and stock through the Catalog module, never their tables.
@Injectable()
export class DashboardService {
  constructor(
    private readonly orders: SellerOrdersReader,
    private readonly products: ProductsService,
    private readonly stock: StockService,
  ) {}

  async forSeller(orgId: string, days: number, now = new Date()): Promise<Dashboard> {
    const w = kigaliWindow(days, now);
    const byDay = await this.orders.revenueByDay(orgId, w);
    const sales = await this.orders.salesByVariant(orgId, w);
    const owners = await this.products.productsOfVariants(orgId, sales.map((s) => s.variant_id));
    const perProduct = new Map<string, TopProduct>();
    for (const s of sales) {
      const p = owners.get(s.variant_id);
      if (p === undefined) continue;
      const t = perProduct.get(p.product_id) ?? { product_id: p.product_id, title: p.title, qty: 0, revenue: 0 };
      t.qty += s.qty;
      t.revenue += s.revenue;
      perProduct.set(p.product_id, t);
    }
    const low = await this.stock.list(orgId, LOW_STOCK_SHOWN, null, true);
    return {
      days,
      from: w.from,
      to: w.to,
      revenue: { total: byDay.reduce((t, d) => t + d.revenue, 0), orders: byDay.reduce((t, d) => t + d.orders, 0), by_day: byDay },
      orders_by_status: await this.orders.ordersByStatus(orgId, w),
      channel_mix: await this.orders.revenueByChannel(orgId, w),
      top_products: [...perProduct.values()].sort((a, b) => b.revenue - a.revenue || a.title.localeCompare(b.title)).slice(0, TOP_PRODUCTS),
      low_stock: {
        items: low.data.map((r) => ({ variant_id: r.variant_id, product_id: r.product_id, product_title: r.product_title, sku: r.sku, available: r.available, reorder_point: r.reorder_point })),
        has_more: low.page.has_more,
      },
      order_queue: await this.orders.queue(orgId, QUEUE_SHOWN),
    };
  }
}
