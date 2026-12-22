'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useConsole } from '../../../../components/site/console-shell';
import { Alert, Badge, Button, ButtonLink, EmptyState, PageHeader, RecordList } from '../../../../components/ui';
import { api, summary, type Problem } from '../../../../lib/api';
import { channelLabel, type Page, type ProductStatus, type ProductSummary, STATUS_LABEL } from '../../../../lib/console';

const FILTERS: Array<{ value: ProductStatus | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'draft', label: STATUS_LABEL.draft },
  { value: 'pending_review', label: STATUS_LABEL.pending_review },
  { value: 'active', label: STATUS_LABEL.active },
  { value: 'rejected', label: STATUS_LABEL.rejected },
  { value: 'paused', label: STATUS_LABEL.paused },
];

export const statusTone = (s: ProductStatus) => (s === 'active' ? 'success' : s === 'rejected' ? 'danger' : s === 'pending_review' ? 'info' : 'neutral');

// The seller's products by status (FR-PLT-14; DB spec 11.2, GET /seller/products).
export function ProductList() {
  const { seller } = useConsole();
  const [filter, setFilter] = useState<ProductStatus | 'all'>('all');
  const [rows, setRows] = useState<ProductSummary[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);

  const path = (after: string | null) => {
    const q = new URLSearchParams();
    if (filter !== 'all') q.set('status', filter);
    if (after !== null) q.set('cursor', after);
    const s = q.toString();
    return `seller/products${s === '' ? '' : `?${s}`}`;
  };

  useEffect(() => {
    const q = filter === 'all' ? '' : `?status=${filter}`;
    void api<Page<ProductSummary>>('GET', `seller/products${q}`, undefined, undefined, seller.organisation_id).then((res) => {
      if (!res.ok) return setProblem(res.problem);
      setProblem(null);
      setRows(res.data.data);
      setCursor(res.data.page.next_cursor);
    });
  }, [filter, seller.organisation_id]);

  async function more() {
    setBusy(true);
    const res = await api<Page<ProductSummary>>('GET', path(cursor), undefined, undefined, seller.organisation_id);
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    setRows((r) => [...(r ?? []), ...res.data.data]);
    setCursor(res.data.page.next_cursor);
  }

  return (
    <>
      <PageHeader
        title="Products"
        description="What you sell, one product for every channel."
        actions={
          <ButtonLink href="/console/products/new" variant="primary">
            Add a product
          </ButtonLink>
        }
      />
      <nav aria-label="Filter by status">
        <ul className="flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <li key={f.value}>
              <button
                type="button"
                aria-pressed={filter === f.value}
                onClick={() => setFilter(f.value)}
                className="min-h-11 rounded-control border border-line-strong bg-surface px-3 text-sm font-semibold text-ink aria-pressed:border-primary aria-pressed:bg-brand-50 aria-pressed:text-primary"
              >
                {f.label}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      {problem !== null ? <Alert>{summary(problem)}</Alert> : null}
      {rows === null ? (
        problem === null ? <p className="text-sm text-ink-muted">Loading your products…</p> : null
      ) : rows.length === 0 ? (
        <EmptyState title={filter === 'all' ? 'No products yet' : `No products ${STATUS_LABEL[filter].toLowerCase()}`} action={<ButtonLink href="/console/products/new">Add a product</ButtonLink>}>
          A product is saved as a draft until you send it for review.
        </EmptyState>
      ) : (
        <>
          <RecordList
            caption="Your products"
            rowKey={(p) => p.id}
            rows={rows}
            columns={[
              {
                key: 'title',
                label: 'Product',
                cell: (p) => (
                  <Link href={`/console/products/${p.id}`} className="inline-flex min-h-11 items-center font-semibold text-primary">
                    {p.title}
                  </Link>
                ),
              },
              { key: 'status', label: 'Status', cell: (p) => <Badge tone={statusTone(p.status)}>{STATUS_LABEL[p.status]}</Badge> },
              { key: 'channels', label: 'Sold to', cell: (p) => p.channels.map(channelLabel).join(', ') },
              { key: 'variants', label: 'Variants', cell: (p) => p.variant_count },
              { key: 'stock', label: 'On hand', cell: (p) => p.on_hand },
            ]}
          />
          {cursor === null ? null : (
            <Button variant="secondary" busy={busy} onClick={() => void more()}>
              Show more
            </Button>
          )}
        </>
      )}
    </>
  );
}
