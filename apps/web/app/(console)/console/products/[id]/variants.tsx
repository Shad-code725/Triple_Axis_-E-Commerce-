'use client';

import { type FormEvent, useState } from 'react';
import { useConsole } from '../../../../../components/site/console-shell';
import { Alert, Badge, Button, Card, Checkbox, EmptyState, Field, RecordList } from '../../../../../components/ui';
import { api, fieldMessage, summary, type Problem } from '../../../../../lib/api';
import { type Product, rwf, type Variant } from '../../../../../lib/console';
import type { Editing } from './editor';

// Whole francs from a field: "68,000" or "68000" -> 68000; empty -> undefined; anything else -> NaN.
const francs = (s: string): number | undefined => {
  const t = s.replace(/[\s,]/g, '');
  if (t === '') return undefined;
  return /^\d+$/.test(t) ? Number(t) : Number.NaN;
};
const count = (s: string): number | undefined => (s.trim() === '' ? undefined : /^\d+$/.test(s.trim()) ? Number(s.trim()) : Number.NaN);
const options = (v: Variant) => Object.entries(v.option_values).map(([k, x]) => `${k}: ${x}`).join(', ');

// A product's variants: unit of sale, one RWF price for every channel it is sold in, stock and the unit
// cost only your organisation sees (FR-PLT-14, FR-SEL-02; ADR 0009).
export function Variants({ editing }: { editing: Editing }) {
  const { product, editable } = editing;
  const [changing, setChanging] = useState<string | null>(null);
  const [adding, setAdding] = useState(product.variants.length === 0);
  const current = product.variants.find((v) => v.id === changing);

  return (
    <Card title="Variants" description="Each size or pack you sell, with its price, stock and what it costs you.">
      {product.variants.length === 0 ? (
        <EmptyState title="No variants yet">A product needs at least one variant with a price before review.</EmptyState>
      ) : (
        <RecordList
          caption="Variants"
          rowKey={(v) => v.id}
          rows={product.variants}
          columns={[
            {
              key: 'sku',
              label: 'Variant',
              cell: (v) => (
                <span>
                  <span className="font-semibold text-ink">{v.sku}</span>
                  {options(v) === '' ? null : <span className="block text-ink-muted">{options(v)}</span>}
                  {v.active ? null : <Badge>Not sold</Badge>}
                </span>
              ),
            },
            { key: 'unit', label: 'Unit', cell: (v) => (v.pack_size > 1 ? `${v.unit}, pack of ${v.pack_size}` : v.unit) },
            { key: 'price', label: 'Price', cell: (v) => (v.price === null ? '—' : rwf(v.price)) },
            { key: 'stock', label: 'On hand', cell: (v) => `${v.on_hand}${v.reserved > 0 ? ` (${v.reserved} held)` : ''}` },
            { key: 'reorder', label: 'Reorder at', cell: (v) => v.reorder_point },
            { key: 'cost', label: 'Unit cost', cell: (v) => (v.unit_cost === null ? 'Not given' : rwf(v.unit_cost)) },
            ...(editable
              ? [
                  {
                    key: 'change',
                    label: 'Change',
                    cell: (v: Variant) => (
                      <Button variant="secondary" onClick={() => { setChanging(v.id); setAdding(false); }} aria-label={`Change ${v.sku}`}>
                        Change
                      </Button>
                    ),
                  },
                ]
              : []),
          ]}
        />
      )}
      {editable && current !== undefined ? <ChangeVariant key={current.etag} variant={current} editing={editing} onDone={() => setChanging(null)} /> : null}
      {editable && adding ? <AddVariant editing={editing} onDone={() => setAdding(false)} /> : null}
      {editable && !adding && current === undefined ? (
        <div>
          <Button variant="secondary" onClick={() => setAdding(true)}>
            Add a variant
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

function AddVariant({ editing, onDone }: { editing: Editing; onDone: () => void }) {
  const { seller, csrf } = useConsole();
  const { product, apply } = editing;
  const [f, setF] = useState({ sku: '', option: '', unit: 'piece', pack: '', moq: '', price: '', stock: '', reorder: '', cost: '' });
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    const [name, value] = f.option.split(':').map((s) => s.trim());
    const body = {
      sku: f.sku,
      unit: f.unit,
      ...(f.option.trim() === '' ? {} : { option_values: value === undefined || value === '' ? { option: name } : { [name ?? 'option']: value } }),
      ...(count(f.pack) === undefined ? {} : { pack_size: count(f.pack) }),
      ...(count(f.moq) === undefined ? {} : { min_order_qty: count(f.moq) }),
      price: francs(f.price),
      ...(count(f.stock) === undefined ? {} : { opening_stock: count(f.stock) }),
      ...(count(f.reorder) === undefined ? {} : { reorder_point: count(f.reorder) }),
      ...(francs(f.cost) === undefined ? {} : { unit_cost: francs(f.cost) }),
    };
    if (body.price === undefined || Number.isNaN(body.price)) {
      return setProblem({ status: 422, code: 'validation_failed', detail: '', errors: [{ field: 'price', code: 'invalid', message: 'Give the price in whole Rwandan francs, for example 68000.' }], retryAfterSeconds: null });
    }
    setBusy(true);
    const res = await api<Product>('POST', `seller/products/${product.id}/variants`, body, csrf, seller.organisation_id);
    setBusy(false);
    setProblem(res.ok ? null : res.problem);
    if (apply(res, `${f.sku} is added.`)) onDone();
  }

  return (
    <section aria-labelledby="add-variant" className="flex flex-col gap-4 border-t border-line pt-4">
      <h3 id="add-variant" className="text-base font-semibold text-ink">
        Add a variant
      </h3>
      {problem !== null ? <Alert>{summary(problem)}</Alert> : null}
      <form method="post" onSubmit={(e) => void submit(e)} className="grid gap-4 sm:grid-cols-2" noValidate>
        <Field id="v-sku" label="Stock code (SKU)" hint="Your own code, for example DRILL-18." value={f.sku} error={fieldMessage(problem, 'sku')} onChange={set('sku')} />
        <Field id="v-option" label="Option" hint="Optional, for example Size: 18 V." value={f.option} error={fieldMessage(problem, 'option_values')} onChange={set('option')} />
        <Field id="v-unit" label="Unit of sale" hint="For example piece, kg or litre." value={f.unit} error={fieldMessage(problem, 'unit')} onChange={set('unit')} />
        <Field id="v-pack" label="Pieces in a pack" hint="Optional. 1 when sold singly." inputMode="numeric" value={f.pack} error={fieldMessage(problem, 'pack_size')} onChange={set('pack')} />
        <Field id="v-price" label="Price (RWF)" hint={`One price for every channel: ${product.channels.length} now.`} inputMode="numeric" value={f.price} error={fieldMessage(problem, 'price')} onChange={set('price')} />
        <Field id="v-moq" label="Least a buyer can order" hint="Optional. 1 unless set." inputMode="numeric" value={f.moq} error={fieldMessage(problem, 'min_order_qty')} onChange={set('moq')} />
        <Field id="v-stock" label="Stock you have now" hint="Optional. Recorded as received stock." inputMode="numeric" value={f.stock} error={fieldMessage(problem, 'opening_stock')} onChange={set('stock')} />
        <Field id="v-reorder" label="Reorder at" hint="Optional. Flags low stock at this level." inputMode="numeric" value={f.reorder} error={fieldMessage(problem, 'reorder_point')} onChange={set('reorder')} />
        <Field id="v-cost" label="Unit cost (RWF)" hint="Optional. What one costs you; only your organisation sees it. It values the stock you own." inputMode="numeric" value={f.cost} error={fieldMessage(problem, 'unit_cost')} onChange={set('cost')} />
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <Button type="submit" busy={busy}>
            Add the variant
          </Button>
          <Button variant="quiet" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </form>
    </section>
  );
}

function ChangeVariant({ variant, editing, onDone }: { variant: Variant; editing: Editing; onDone: () => void }) {
  const { seller, csrf } = useConsole();
  const { apply } = editing;
  const [price, setPrice] = useState(variant.price === null ? '' : String(variant.price));
  const [cost, setCost] = useState(variant.unit_cost === null ? '' : String(variant.unit_cost));
  const [reorder, setReorder] = useState(String(variant.reorder_point));
  const [unit, setUnit] = useState(variant.unit);
  const [active, setActive] = useState(variant.active);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const body: Record<string, unknown> = { unit, active };
    if (francs(price) !== undefined) body.price = francs(price);
    if (francs(cost) !== undefined) body.unit_cost = francs(cost);
    if (count(reorder) !== undefined) body.reorder_point = count(reorder);
    if ([body.price, body.unit_cost, body.reorder_point].some((x) => typeof x === 'number' && Number.isNaN(x))) {
      return setProblem({ status: 422, code: 'validation_failed', detail: '', errors: [{ field: 'price', code: 'invalid', message: 'Use whole numbers, for example 68000.' }], retryAfterSeconds: null });
    }
    setBusy(true);
    const res = await api<Product>('PATCH', `seller/variants/${variant.id}`, body, csrf, seller.organisation_id, variant.etag);
    setBusy(false);
    if (!res.ok && res.problem.status === 412) {
      return setProblem({ ...res.problem, detail: 'This variant changed while you were editing. Reload the page and make your change again.' });
    }
    setProblem(res.ok ? null : res.problem);
    if (apply(res, `${variant.sku} is saved.`)) onDone();
  }

  return (
    <section aria-labelledby="change-variant" className="flex flex-col gap-4 border-t border-line pt-4">
      <h3 id="change-variant" className="text-base font-semibold text-ink">
        Change {variant.sku}
      </h3>
      {problem !== null ? <Alert>{summary(problem)}</Alert> : null}
      <form method="post" onSubmit={(e) => void submit(e)} className="grid gap-4 sm:grid-cols-2" noValidate>
        <Field id="c-price" label="Price (RWF)" inputMode="numeric" value={price} error={fieldMessage(problem, 'price')} onChange={(e) => setPrice(e.target.value)} />
        <Field
          id="c-cost"
          label="Unit cost (RWF)"
          hint={variant.unit_cost === null ? 'What one costs you; only your organisation sees it.' : 'Can be changed, not removed.'}
          inputMode="numeric"
          value={cost}
          error={fieldMessage(problem, 'unit_cost')}
          onChange={(e) => setCost(e.target.value)}
        />
        <Field id="c-unit" label="Unit of sale" value={unit} error={fieldMessage(problem, 'unit')} onChange={(e) => setUnit(e.target.value)} />
        <Field id="c-reorder" label="Reorder at" inputMode="numeric" value={reorder} error={fieldMessage(problem, 'reorder_point')} onChange={(e) => setReorder(e.target.value)} />
        <div className="sm:col-span-2">
          <Checkbox id="c-active" checked={active} onChange={(e) => setActive(e.target.checked)}>
            Sold: buyers can order this variant once the product is listed
          </Checkbox>
          <p className="text-sm text-ink-muted">Stock levels change through stock records, which come in a later release.</p>
        </div>
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <Button type="submit" busy={busy}>
            Save {variant.sku}
          </Button>
          <Button variant="quiet" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </form>
    </section>
  );
}
