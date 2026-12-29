'use client';

import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { useConsole } from '../../../../../components/site/console-shell';
import { Alert, Badge, Button, ButtonLink, Card, Field, PageHeader, TextArea } from '../../../../../components/ui';
import { api, fieldMessage, summary, type ApiResult, type Problem } from '../../../../../lib/api';
import type { Attribute } from '../../../../../lib/categories';
import { type CategoryNode, categoryOptions, type Channel, channelLabel, EDITABLE, type Product, STATUS_LABEL } from '../../../../../lib/console';
import { AttributeFields, ChannelPicker } from '../product-fields';
import { statusTone } from '../product-list';
import { Photos } from './photos';
import { Variants } from './variants';

export interface Editing {
  product: Product;
  editable: boolean;
  // Applies a changed product the API sent back, or shows what went wrong.
  apply: (res: ApiResult<Product>, done?: string) => boolean;
  // Reads the product again, after a change that sends no product back.
  reload: (done?: string) => Promise<void>;
}

// One product: its details, variants with prices, stock and unit cost, photos, and sending it for review
// (FR-PLT-14, FR-PLT-16; ADR 0009). Only a draft or a product sent back can change.
export function ProductEditor() {
  const { id } = useParams<{ id: string }>();
  const added = useSearchParams().get('added') === '1';
  const { seller } = useConsole();
  const [product, setProduct] = useState<Product | null>(null);
  const [etag, setEtag] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [notice, setNotice] = useState<string | null>(added ? 'The draft is saved. Add a variant with its price next.' : null);
  const [tree, setTree] = useState<CategoryNode[]>([]);

  const apply = useCallback((res: ApiResult<Product>, done?: string) => {
    if (!res.ok) {
      setProblem(res.problem);
      setNotice(null);
      return false;
    }
    setProblem(null);
    setProduct(res.data);
    setEtag(res.etag);
    if (done !== undefined) setNotice(done);
    return true;
  }, []);
  const reload = useCallback(async (done?: string) => {
    apply(await api<Product>('GET', `seller/products/${id}`, undefined, undefined, seller.organisation_id), done);
  }, [apply, id, seller.organisation_id]);

  useEffect(() => {
    void api<Product>('GET', `seller/products/${id}`, undefined, undefined, seller.organisation_id).then((res) => apply(res));
    void api<{ data: CategoryNode[] }>('GET', 'catalog/categories').then((res) => {
      if (res.ok) setTree(res.data.data);
    });
  }, [apply, id, seller.organisation_id]);

  if (product === null) {
    return problem === null ? (
      <p className="text-sm text-ink-muted">Loading the product…</p>
    ) : (
      <>
        <Alert>{problem.status === 404 ? 'This product is not one of yours, or it does not exist.' : summary(problem)}</Alert>
        <ButtonLink href="/console/products">Back to your products</ButtonLink>
      </>
    );
  }

  const category = categoryOptions(tree).find((o) => o.node.id === product.category_id);
  const editable = EDITABLE.includes(product.status);
  const editing: Editing = { product, editable, apply, reload };

  return (
    <>
      <Link href="/console/products" className="flex min-h-11 w-fit items-center text-sm font-semibold text-primary">
        Back to your products
      </Link>
      <PageHeader title={product.title} description={category === undefined ? undefined : category.path} actions={<Badge tone={statusTone(product.status)}>{STATUS_LABEL[product.status]}</Badge>} />
      <div aria-live="polite">{notice === null ? null : <Alert tone="success">{notice}</Alert>}</div>
      {problem !== null ? <Alert>{summary(problem)}</Alert> : null}
      <Review editing={editing} attributes={category?.node.required_attributes ?? []} />
      <Details editing={editing} attributes={category?.node.required_attributes ?? []} etag={etag} />
      <Variants editing={editing} />
      <Photos editing={editing} />
    </>
  );
}

// What still stands between the product and review, and the button that sends it (ADR 0009). An
// unverified seller can prepare drafts; the verification lock keeps them from being sent (FR-PLT-09).
function Review({ editing, attributes }: { editing: Editing; attributes: Attribute[] }) {
  const { seller, csrf } = useConsole();
  const { product, editable, apply } = editing;
  const [busy, setBusy] = useState(false);
  const verified = seller.verification_status === 'verified';
  const label = (key: string) => attributes.find((a) => a.key === key)?.label ?? key;
  const blockers = [
    ...(product.variants.length === 0 ? ['Add at least one variant with its price.'] : []),
    ...product.missing_attributes.map((k) => `Give the ${label(k)}.`),
    ...(product.variants.length === 0 ? [] : product.unpriced_channels.map((c) => `Give a price for ${channelLabel(c)}: an active variant needs one.`)),
  ];

  async function send() {
    setBusy(true);
    apply(await api<Product>('POST', `seller/products/${product.id}/submit`, {}, csrf, seller.organisation_id), 'Sent for review. Its status shows here once it is listed or sent back.');
    setBusy(false);
  }

  if (!editable) {
    return (
      <Card title="Review">
        <p className="text-sm text-ink">
          {product.status === 'pending_review'
            ? 'This product is waiting for review. It cannot change until review is done.'
            : product.status === 'active'
              ? 'This product is listed. Changes to a listed product come in a later release.'
              : 'This product is paused. It cannot change for now.'}
        </p>
      </Card>
    );
  }
  return (
    <Card title="Send for review" description="A product is listed once review passes it.">
      {product.status === 'rejected' && product.moderation_note !== null ? (
        <Alert tone="warning" title="Sent back">
          {product.moderation_note}
        </Alert>
      ) : null}
      {blockers.length === 0 ? (
        <p className="text-sm text-ink">Everything review needs is here.</p>
      ) : (
        <div className="text-sm">
          <p className="font-semibold text-ink">Before you can send it:</p>
          <ul className="mt-1 list-disc pl-5 text-ink">
            {blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </div>
      )}
      {verified ? (
        <div>
          <Button busy={busy} disabled={blockers.length > 0} onClick={() => void send()}>
            Send for review
          </Button>
        </div>
      ) : (
        <Alert tone="info" title="Get verified to send products for review">
          <span className="flex flex-col items-start gap-2">
            <span>
              You can prepare drafts now. Until {seller.organisation_name} is verified, products cannot be sent for review or listed. This keeps buyers safe from unknown sellers.
            </span>
            <Link href="/get-verified" className="inline-flex min-h-11 items-center font-semibold text-primary">
              Get verified
            </Link>
          </span>
        </Alert>
      )}
    </Card>
  );
}

function Details({ editing, attributes, etag }: { editing: Editing; attributes: Attribute[]; etag: string | null }) {
  const { seller, csrf } = useConsole();
  const { product, editable, apply } = editing;
  const [title, setTitle] = useState(product.title);
  const [description, setDescription] = useState(product.description);
  const [channels, setChannels] = useState<Channel[]>(product.channels);
  const [values, setValues] = useState<Record<string, string>>(product.attributes);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const res = await api<Product>('PATCH', `seller/products/${product.id}`, { title, description, channels, attributes: values }, csrf, seller.organisation_id, etag ?? undefined);
    setBusy(false);
    if (!res.ok && res.problem.status === 412) {
      setProblem({ ...res.problem, detail: 'Someone changed this product while you were editing. Reload the page to see their changes, then make yours again.' });
      return;
    }
    setProblem(res.ok ? null : res.problem);
    apply(res, 'The details are saved.');
  }

  if (!editable) {
    return (
      <Card title="Details">
        <dl className="grid gap-2 text-sm sm:grid-cols-[12rem_1fr]">
          <dt className="text-ink-muted">Sold to</dt>
          <dd>{product.channels.map(channelLabel).join(', ')}</dd>
          {attributes.map((a) => (
            <div key={a.key} className="contents">
              <dt className="text-ink-muted">{a.label}</dt>
              <dd>{product.attributes[a.key] ?? '—'}</dd>
            </div>
          ))}
          <dt className="text-ink-muted">Description</dt>
          <dd className="whitespace-pre-line">{product.description === '' ? '—' : product.description}</dd>
        </dl>
      </Card>
    );
  }
  return (
    <Card title="Details">
      {problem !== null ? <Alert>{summary(problem)}</Alert> : null}
      <form method="post" onSubmit={(e) => void save(e)} className="flex flex-col gap-4" noValidate>
        <Field id="title" label="Title" value={title} error={fieldMessage(problem, 'title')} onChange={(e) => setTitle(e.target.value)} />
        <TextArea id="description" label="Description" value={description} error={fieldMessage(problem, 'description')} onChange={(e) => setDescription(e.target.value)} />
        <ChannelPicker idPrefix="edit" value={channels} onChange={setChannels} problem={problem} />
        <AttributeFields idPrefix="edit" attributes={attributes} value={values} onChange={setValues} problem={problem} />
        <div>
          <Button type="submit" variant="secondary" busy={busy}>
            Save the details
          </Button>
        </div>
      </form>
    </Card>
  );
}
