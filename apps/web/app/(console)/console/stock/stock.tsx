'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useConsole } from '../../../../components/site/console-shell';
import { Alert, Badge, Button, Card, Checkbox, EmptyState, PageHeader, RecordList } from '../../../../components/ui';
import { api, summary, type Problem } from '../../../../lib/api';
import { rwf, type StockPage, type StockRow } from '../../../../lib/console';

// Stock levels and the value of the stock the seller owns (FR-SEL-02, TC-SEL-02; DB spec 11.2). Sellers own
// their stock; the value is on hand times the unit cost the seller gave, and a variant without a cost is
// listed as not counted, never guessed.
export function StockScreen() {
  const { seller } = useConsole();
  const [low, setLow] = useState(useSearchParams().get('low') === 'true');
  const [page, setPage] = useState<StockPage | null>(null);
  const [rows, setRows] = useState<StockRow[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api<StockPage>('GET', `seller/stock${low ? '?low=true' : ''}`, undefined, undefined, seller.organisation_id).then((res) => {
      if (!res.ok) return setProblem(res.problem);
      setProblem(null);
      setPage(res.data);
      setRows(res.data.data);
    });
  }, [low, seller.organisation_id]);

  async function more() {
    const cursor = page?.page.next_cursor;
    if (cursor === undefined || cursor === null) return;
    setBusy(true);
    const q = new URLSearchParams({ cursor, ...(low ? { low: 'true' } : {}) });
    const res = await api<StockPage>('GET', `seller/stock?${q.toString()}`, undefined, undefined, seller.organisation_id);
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    setPage(res.data);
    setRows((r) => [...r, ...res.data.data]);
  }

  const owned = page?.seller_owned_stock;
  return (
    <>
      <PageHeader title="Stock" description={`What ${seller.organisation_name} has on hand.`} />
      {problem !== null ? <Alert>{summary(problem)}</Alert> : null}
      {owned === undefined ? null : (
        <Card title="Stock you own" description="Goods you hold for sale, valued at what they cost you. Mercado Atlas never holds or owns your goods.">
          <p className="text-3xl font-bold tracking-tight text-ink" data-testid="stock-you-own">
            {rwf(owned.value)}
          </p>
          <p className="text-sm text-ink-muted">
            On hand × unit cost, over {owned.counted_variants} {owned.counted_variants === 1 ? 'variant' : 'variants'} with a unit cost.
            {owned.not_counted_variants === 0
              ? ''
              : ` ${owned.not_counted_variants} ${owned.not_counted_variants === 1 ? 'variant has' : 'variants have'} no unit cost and ${owned.not_counted_variants === 1 ? 'is' : 'are'} not counted: add a unit cost to the variant to count it.`}
          </p>
        </Card>
      )}
      <Checkbox id="low-only" checked={low} onChange={(e) => setLow(e.target.checked)}>
        Only low stock: available at or under the reorder point
      </Checkbox>
      {page === null ? (
        problem === null ? <p className="text-sm text-ink-muted">Loading your stock…</p> : null
      ) : rows.length === 0 ? (
        <EmptyState title={low ? 'Nothing is running low' : 'No stock yet'}>{low ? 'Every variant is above its reorder point.' : 'Stock appears here once you add variants to your products.'}</EmptyState>
      ) : (
        <>
          <RecordList
            caption="Stock by variant"
            rowKey={(r) => r.variant_id}
            rows={rows}
            columns={[
              {
                key: 'product',
                label: 'Product',
                cell: (r) => (
                  <Link href={`/console/products/${r.product_id}`} className="inline-flex min-h-11 flex-col justify-center font-semibold text-primary">
                    {r.product_title}
                    <span className="font-normal text-ink-muted">{r.sku}</span>
                  </Link>
                ),
              },
              { key: 'on_hand', label: 'On hand', cell: (r) => r.on_hand },
              { key: 'reserved', label: 'Held for buyers', cell: (r) => r.reserved },
              {
                key: 'available',
                label: 'Available',
                cell: (r) => (
                  <span className="flex flex-wrap items-center gap-2">
                    {r.available}
                    {r.low_stock ? <Badge tone={r.available === 0 ? 'danger' : 'warning'}>{r.available === 0 ? 'Sold out' : 'Low'}</Badge> : null}
                  </span>
                ),
              },
              { key: 'reorder', label: 'Reorder at', cell: (r) => r.reorder_point },
              { key: 'cost', label: 'Unit cost', cell: (r) => (r.unit_cost === null ? 'Not given' : rwf(r.unit_cost)) },
              { key: 'value', label: 'Value', cell: (r) => (r.value === null ? 'Not counted' : rwf(r.value)) },
            ]}
          />
          {page.page.has_more ? (
            <Button variant="secondary" busy={busy} onClick={() => void more()}>
              Show more
            </Button>
          ) : null}
        </>
      )}
    </>
  );
}
