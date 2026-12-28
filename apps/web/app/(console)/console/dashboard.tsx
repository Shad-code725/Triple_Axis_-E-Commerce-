'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useConsole } from '../../../components/site/console-shell';
import { Alert, Badge, Card, EmptyState, PageHeader, RecordList, Select } from '../../../components/ui';
import { api, summary, type Problem } from '../../../lib/api';
import { channelLabel, type Dashboard, kigaliDateTime, ORDER_STATUS_LABEL, type OrderStatus, rwf, shortDate } from '../../../lib/console';

const PERIODS = [7, 30, 90];

// The seller dashboard (FR-SEL-01, TC-SEL-01; ADR 0009): revenue trend, orders, channel mix, top products,
// low-stock alerts and the order queue. Revenue counts paid orders that were not cancelled or refunded.
export function DashboardScreen() {
  const { seller, canEdit } = useConsole();
  const [days, setDays] = useState(30);
  const [data, setData] = useState<Dashboard | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);

  useEffect(() => {
    void api<Dashboard>('GET', `seller/dashboard?days=${days}`, undefined, undefined, seller.organisation_id).then((res) => {
      if (res.ok) {
        setProblem(null);
        return setData(res.data);
      }
      setProblem(res.problem);
    });
  }, [days, seller.organisation_id]);

  return (
    <>
      <PageHeader
        title="Dashboard"
        description={`How ${seller.organisation_name} is selling.`}
        actions={
          <div className="w-44">
            <Select id="period" label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {PERIODS.map((d) => (
                <option key={d} value={d}>
                  Last {d} days
                </option>
              ))}
            </Select>
          </div>
        }
      />
      {problem !== null ? <Alert>{summary(problem)}</Alert> : null}
      {data === null ? (
        problem === null ? <p className="text-sm text-ink-muted">Loading the figures…</p> : null
      ) : (
        <>
          <Alert tone="info" title="Sample orders">
            Until checkout opens, the figures come from sample orders (references starting DEMO-), not real sales.
          </Alert>
          <Revenue data={data} />
          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="Orders" description={`Placed from ${shortDate(data.from)} to ${shortDate(data.to)}, by where they are now.`}>
              <Statuses counts={data.orders_by_status} />
            </Card>
            <Card title="Channel mix" description="Revenue by the side the buyer came from.">
              <ul className="flex flex-col gap-2 text-sm">
                {data.channel_mix.map((c) => (
                  <li key={c.channel} className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-semibold text-ink">{channelLabel(c.channel)}</span>
                    <span className="text-ink">
                      {rwf(c.revenue)} <span className="text-ink-muted">· {c.orders} {c.orders === 1 ? 'order' : 'orders'}{share(c.revenue, data.revenue.total)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
            <Card title="Top products" description="By revenue in the period.">
              {data.top_products.length === 0 ? (
                <p className="text-sm text-ink-muted">No sales in this period.</p>
              ) : (
                <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
                  {data.top_products.map((p) => (
                    <li key={p.product_id}>
                      <span className="font-semibold text-ink">{p.title}</span>{' '}
                      <span className="text-ink-muted">
                        · {rwf(p.revenue)} · {p.qty} sold
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </Card>
            <Card title="Low stock" description="Available stock at or under the reorder point.">
              {data.low_stock.items.length === 0 ? (
                <p className="text-sm text-ink-muted">Nothing is running low.</p>
              ) : (
                <ul className="flex flex-col gap-2 text-sm">
                  {data.low_stock.items.map((s) => (
                    <li key={s.variant_id} className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="min-w-0 break-words">
                        <span className="font-semibold text-ink">{s.product_title}</span> <span className="text-ink-muted">{s.sku}</span>
                      </span>
                      <Badge tone={s.available === 0 ? 'danger' : 'warning'}>{s.available === 0 ? 'Sold out' : `${s.available} left, reorder at ${s.reorder_point}`}</Badge>
                    </li>
                  ))}
                </ul>
              )}
              {canEdit ? (
                <Link href="/console/stock?low=true" className="flex min-h-11 items-center text-sm font-semibold text-primary">
                  See all low stock
                </Link>
              ) : null}
            </Card>
          </div>
          <Queue data={data} />
        </>
      )}
    </>
  );
}

const share = (part: number, total: number) => (total === 0 ? '' : ` · ${Math.round((part / total) * 100)}%`);

function Revenue({ data }: { data: Dashboard }) {
  const max = Math.max(...data.revenue.by_day.map((d) => d.revenue), 1);
  const [hover, setHover] = useState<number | null>(null);
  const shown = hover === null ? null : data.revenue.by_day[hover];
  return (
    <Card title="Revenue" description={`Paid orders, ${shortDate(data.from)} to ${shortDate(data.to)} (Kigali time). Cancelled and refunded orders are not counted.`}>
      <p className="flex flex-wrap items-baseline gap-x-3">
        <span className="text-3xl font-bold tracking-tight text-ink">{rwf(data.revenue.total)}</span>
        <span className="text-sm text-ink-muted">
          from {data.revenue.orders} {data.revenue.orders === 1 ? 'order' : 'orders'}
        </span>
      </p>
      <div className="relative" onMouseLeave={() => setHover(null)}>
        <p className="min-h-5 text-sm text-ink" aria-hidden="true">
          {shown === undefined || shown === null ? ' ' : `${shortDate(shown.date)}: ${rwf(shown.revenue)} · ${shown.orders} ${shown.orders === 1 ? 'order' : 'orders'}`}
        </p>
        <div className="flex h-32 items-end gap-0.5 border-b border-line-strong" aria-hidden="true">
          {data.revenue.by_day.map((d, i) => (
            <div key={d.date} className="flex h-full min-w-0 flex-1 items-end" onMouseEnter={() => setHover(i)}>
              <div
                className={`w-full rounded-t ${hover === i ? 'bg-primary-hover' : 'bg-primary'}`}
                style={{ height: d.revenue === 0 ? 0 : `${Math.max(2, (d.revenue / max) * 100)}%` }}
              />
            </div>
          ))}
        </div>
        <div className="mt-1 flex justify-between text-xs text-ink-muted" aria-hidden="true">
          <span>{shortDate(data.from)}</span>
          <span>{shortDate(data.to)}</span>
        </div>
      </div>
      <details className="text-sm">
        <summary className="flex min-h-11 cursor-pointer items-center font-semibold text-primary">Revenue by day as a table</summary>
        <table className="w-full border-collapse text-left">
          <caption className="sr-only">Revenue by day</caption>
          <thead>
            <tr className="border-b border-line-strong">
              <th scope="col" className="py-1 pr-3 font-semibold text-ink-muted">Day</th>
              <th scope="col" className="py-1 pr-3 text-right font-semibold text-ink-muted">Revenue</th>
              <th scope="col" className="py-1 text-right font-semibold text-ink-muted">Orders</th>
            </tr>
          </thead>
          <tbody>
            {data.revenue.by_day.map((d) => (
              <tr key={d.date} className="border-b border-line">
                <td className="py-1 pr-3">{shortDate(d.date)}</td>
                <td className="py-1 pr-3 text-right">{rwf(d.revenue)}</td>
                <td className="py-1 text-right">{d.orders}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </Card>
  );
}

function Statuses({ counts }: { counts: Partial<Record<OrderStatus, number>> }) {
  const entries = (Object.keys(ORDER_STATUS_LABEL) as OrderStatus[]).filter((s) => (counts[s] ?? 0) > 0);
  if (entries.length === 0) return <p className="text-sm text-ink-muted">No orders in this period.</p>;
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
      {entries.map((s) => (
        <div key={s}>
          <dt className="text-ink-muted">{ORDER_STATUS_LABEL[s]}</dt>
          <dd className="text-lg font-semibold text-ink">{counts[s]}</dd>
        </div>
      ))}
    </dl>
  );
}

function Queue({ data }: { data: Dashboard }) {
  const q = data.order_queue;
  return (
    <Card title="Order queue" description={`${q.total} ${q.total === 1 ? 'order waits' : 'orders wait'} on you: to accept, pack or ship. Oldest first.`}>
      {q.orders.length === 0 ? (
        <EmptyState title="Nothing waiting">New orders appear here once buyers pay, or straight away on credit terms.</EmptyState>
      ) : (
        <RecordList
          caption="Orders waiting on you"
          rowKey={(o) => o.id}
          rows={q.orders}
          columns={[
            { key: 'ref', label: 'Order', cell: (o) => <span className="font-semibold text-ink">{o.reference}</span> },
            { key: 'status', label: 'Status', cell: (o) => <Badge tone="info">{ORDER_STATUS_LABEL[o.status]}</Badge> },
            { key: 'channel', label: 'Channel', cell: (o) => channelLabel(o.channel) },
            { key: 'total', label: 'Total', cell: (o) => rwf(o.total) },
            { key: 'placed', label: 'Placed', cell: (o) => kigaliDateTime(o.placed_at) },
            { key: 'deadline', label: 'Accept by', cell: (o) => (o.accept_by === null ? '—' : kigaliDateTime(o.accept_by)) },
          ]}
        />
      )}
    </Card>
  );
}
