'use client';

import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, EmptyState, PageHeader, RadioCard, RecordList, TextArea } from '../../../../components/ui';
import { api, type ApiResult, fieldMessage, type Problem, summary } from '../../../../lib/api';
import { channelLabel, kigaliDateTime, type Page, type ReviewProduct, rwf } from '../../../../lib/console';
import { value } from '../../../../lib/form-data';
import type { Me } from '../../../../lib/me';
import { useMe } from '../../../../lib/use-me';

const fetchQueue = (cursor: string | null) =>
  api<Page<ReviewProduct>>('GET', `staff/products?limit=20${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`);

type Decision = 'approved' | 'rejected';

// Product review for admins (Sprint 5 task 1; DB spec 11: GET /staff/products and POST
// /staff/products/{id}/decision): products waiting for review, the longest-waiting first. Opening one shows
// what a buyer would see and the decision: list it, or send it back with a note the seller reads.
export function Review() {
  const { me, problem: meProblem } = useMe('/admin/products');
  const [products, setProducts] = useState<ReviewProduct[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const apply = useCallback((cursor: string | null, res: ApiResult<Page<ReviewProduct>>) => {
    setLoaded(true);
    if (!res.ok) return setProblem(res.problem);
    setProducts((prev) => (cursor === null ? res.data.data : [...prev, ...res.data.data]));
    setNext(res.data.page.next_cursor);
  }, []);
  const load = (cursor: string | null) => fetchQueue(cursor).then((res) => apply(cursor, res));

  useEffect(() => {
    if (me !== null) void fetchQueue(null).then((res) => apply(null, res));
  }, [me, apply]);

  if (meProblem !== null) return <Alert>{summary(meProblem)}</Alert>;
  if (me === null || !loaded) return <p className="text-sm text-ink-muted">Loading products to review…</p>;
  if (problem?.status === 403) {
    return (
      <Alert tone="info" title="For admins">
        Product review is for admins. Ask an admin if you should have this role.
      </Alert>
    );
  }

  const open = products.find((p) => p.id === openId);
  if (open !== undefined) {
    return (
      <ProductScreen
        me={me}
        product={open}
        onBack={() => setOpenId(null)}
        onDecided={(text) => {
          setProducts((prev) => prev.filter((p) => p.id !== open.id));
          setOpenId(null);
          setNotice(text);
        }}
      />
    );
  }

  return (
    <>
      <PageHeader title="Product review" description="Products sellers have sent for review, the one waiting longest first." />
      {notice === null ? null : <Alert tone="success">{notice}</Alert>}
      {problem === null ? null : <Alert>{summary(problem)}</Alert>}
      {products.length === 0 ? (
        <EmptyState title="Nothing to review">When a seller sends a product for review, it appears here.</EmptyState>
      ) : (
        <Card title={`${products.length}${next === null ? '' : '+'} waiting`}>
          <RecordList
            caption="Products waiting for review"
            rowKey={(p) => p.id}
            rows={products}
            columns={[
              { key: 'title', label: 'Product', cell: (p) => <span className="font-semibold">{p.title}</span> },
              { key: 'seller', label: 'Seller', cell: (p) => p.seller.legal_name },
              { key: 'category', label: 'Category', cell: (p) => p.category.name },
              { key: 'sent', label: 'Sent', cell: (p) => kigaliDateTime(p.submitted_at) },
              {
                key: 'open',
                label: 'Review',
                cell: (p) => (
                  <Button variant="secondary" onClick={() => setOpenId(p.id)} aria-label={`Review ${p.title}`}>
                    Review
                  </Button>
                ),
              },
            ]}
          />
          {next === null ? null : (
            <div>
              <Button variant="secondary" onClick={() => void load(next)}>
                Show more products
              </Button>
            </div>
          )}
        </Card>
      )}
    </>
  );
}

function ProductScreen({ me, product, onBack, onDecided }: { me: Me; product: ReviewProduct; onBack: () => void; onDecided: (notice: string) => void }) {
  const [decision, setDecision] = useState<Decision | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [local, setLocal] = useState<string | undefined>();
  const verified = product.seller.verification_status === 'verified';
  const details = Object.entries(product.attributes);

  async function decide(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const note = value(new FormData(e.currentTarget), 'note').trim();
    setProblem(null);
    if (decision === null) return setLocal('Choose a decision.');
    setLocal(undefined);
    setBusy(true);
    const res = await api('POST', `staff/products/${product.id}/decision`, { decision, ...(note === '' ? {} : { note }) }, me.csrf_token ?? undefined);
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    onDecided(decision === 'approved' ? `${product.title} is listed.` : `${product.title} is sent back to ${product.seller.legal_name}.`);
  }

  return (
    <>
      <div>
        <Button variant="quiet" onClick={onBack}>
          ← Back to the products
        </Button>
      </div>
      <PageHeader title={product.title} description={`${product.category.name}, from ${product.seller.legal_name}`} actions={<Badge tone="info">Waiting for review</Badge>} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-4">
          <Card title="Product">
            <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3 gap-y-2 text-sm">
              <dt className="text-ink-muted">Sold to</dt>
              <dd>{product.channels.map(channelLabel).join(', ')}</dd>
              <dt className="text-ink-muted">Sent</dt>
              <dd>{kigaliDateTime(product.submitted_at)}</dd>
              {details.map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-ink-muted">{k.replace(/_/g, ' ')}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
            {product.description === '' ? <p className="text-sm text-ink-muted">No description.</p> : <p className="whitespace-pre-line text-sm">{product.description}</p>}
          </Card>
          <Card title="Variants" description="Prices and stock as buyers will see them.">
            <RecordList
              caption="Variants"
              rowKey={(v) => v.id}
              rows={product.variants}
              columns={[
                { key: 'sku', label: 'Stock code', cell: (v) => <span className="font-semibold">{v.sku}</span> },
                { key: 'unit', label: 'Unit', cell: (v) => (v.pack_size > 1 ? `${v.unit}, pack of ${v.pack_size}` : v.unit) },
                { key: 'price', label: 'Price', cell: (v) => (v.price === null ? '—' : rwf(v.price)) },
                { key: 'stock', label: 'On hand', cell: (v) => v.on_hand },
                { key: 'sold', label: 'Sold', cell: (v) => (v.active ? 'Yes' : 'No') },
              ]}
            />
          </Card>
          <Card title="Photos">
            {product.images.length === 0 ? (
              <p className="text-sm text-ink-muted">No photos. Photos are optional for review.</p>
            ) : (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {product.images.map((img, i) => (
                  <li key={img.id} className="flex flex-col gap-1 text-sm">
                    {/* eslint-disable-next-line @next/next/no-img-element -- a checked photo served by the API, not a static asset */}
                    <img src={img.url} alt={img.alt_text || `Photo ${i + 1} of ${product.title}`} className="aspect-square w-full rounded-control border border-line bg-muted object-contain" />
                    {img.alt_text === '' ? <span className="text-ink-muted">No description</span> : <span>{img.alt_text}</span>}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        <Card title="Decision">
          <form method="post" onSubmit={(e) => void decide(e)} className="flex flex-col gap-4" noValidate>
            {problem === null || fieldMessage(problem, 'note') !== undefined ? null : <Alert>{summary(problem)}</Alert>}
            {verified ? null : (
              <Alert tone="warning" title="The seller is not verified">
                {product.seller.legal_name} is {product.seller.verification_status.replace(/_/g, ' ')}. Its products cannot be listed; you can send this one back.
              </Alert>
            )}
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-semibold">What do you decide?</legend>
              <RadioCard
                name="decision"
                value="approved"
                label="List it"
                hint={verified ? 'Buyers in its channels can see it straight away.' : 'Not possible while the seller is not verified.'}
                disabled={!verified}
                checked={decision === 'approved'}
                onChange={() => setDecision('approved')}
              />
              <RadioCard name="decision" value="rejected" label="Send it back" hint="The seller sees your note, changes the product and sends it again." checked={decision === 'rejected'} onChange={() => setDecision('rejected')} />
              {local === undefined ? null : (
                <p role="alert" className="text-sm font-medium text-danger">
                  {local}
                </p>
              )}
            </fieldset>
            <TextArea id="note" label="Note to the seller" hint="Required to send it back. Say what to change." maxLength={2000} error={fieldMessage(problem, 'note')} />
            <Button type="submit" variant={decision === 'rejected' ? 'danger' : 'primary'} busy={busy}>
              Record the decision
            </Button>
          </form>
        </Card>
      </div>
    </>
  );
}
