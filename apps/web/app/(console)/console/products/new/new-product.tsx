'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';
import { useConsole } from '../../../../../components/site/console-shell';
import { Alert, Button, Card, Field, PageHeader, Select, TextArea } from '../../../../../components/ui';
import { api, fieldMessage, summary, type Problem } from '../../../../../lib/api';
import { type CategoryNode, categoryOptions, type Channel, type Product } from '../../../../../lib/console';
import { AttributeFields, ChannelPicker } from '../product-fields';

// A new product starts as a draft (FR-PLT-14; ADR 0009): variants, prices, stock and photos come next.
export function NewProduct() {
  const router = useRouter();
  const { seller, csrf } = useConsole();
  const [tree, setTree] = useState<CategoryNode[]>([]);
  const [categoryId, setCategoryId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [channels, setChannels] = useState<Channel[]>(['b2c']);
  const [attributes, setAttributes] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api<{ data: CategoryNode[] }>('GET', 'catalog/categories').then((res) => {
      if (res.ok) setTree(res.data.data);
      else setProblem(res.problem);
    });
  }, []);
  const options = categoryOptions(tree);
  const category = options.find((o) => o.node.id === categoryId)?.node;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (categoryId === '') return setProblem({ status: 422, code: 'validation_failed', detail: '', errors: [{ field: 'category_id', code: 'required', message: 'Choose the category the product belongs to.' }], retryAfterSeconds: null });
    setBusy(true);
    const res = await api<Product>('POST', 'seller/products', { category_id: categoryId, title, description, channels, attributes }, csrf, seller.organisation_id);
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    router.push(`/console/products/${res.data.id}?added=1`);
  }

  return (
    <>
      <PageHeader title="Add a product" description="Saved as a draft. Add variants, prices, stock and photos next, then send it for review." />
      {problem !== null ? <Alert>{summary(problem)}</Alert> : null}
      <Card>
        <form method="post" onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" noValidate>
          <Select id="category" label="Category" value={categoryId} error={fieldMessage(problem, 'category_id')} onChange={(e) => { setCategoryId(e.target.value); setAttributes({}); }}>
            <option value="">Choose a category</option>
            {options.map((o) => (
              <option key={o.node.id} value={o.node.id}>
                {o.path}
              </option>
            ))}
          </Select>
          <Field id="title" label="Title" hint="What a buyer searches for, for example Cordless drill 18 V." value={title} error={fieldMessage(problem, 'title')} onChange={(e) => setTitle(e.target.value)} />
          <TextArea id="description" label="Description" hint="Optional. Up to 5,000 characters." value={description} error={fieldMessage(problem, 'description')} onChange={(e) => setDescription(e.target.value)} />
          <ChannelPicker idPrefix="new" value={channels} onChange={setChannels} problem={problem} />
          {category === undefined ? null : <AttributeFields idPrefix="new" attributes={category.required_attributes} value={attributes} onChange={setAttributes} problem={problem} />}
          <div>
            <Button type="submit" busy={busy}>
              Save the draft
            </Button>
          </div>
        </form>
      </Card>
    </>
  );
}
