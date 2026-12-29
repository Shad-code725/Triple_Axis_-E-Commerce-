'use client';

import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Checkbox, EmptyState, Field, PageHeader, Select } from '../../../../components/ui';
import { api, fieldMessage, type Problem, summary } from '../../../../lib/api';
import { type Attribute, ATTRIBUTE_TYPES, type CategoryRow, flatten, slugify } from '../../../../lib/categories';
import { value } from '../../../../lib/form-data';
import { useMe } from '../../../../lib/use-me';

type Loaded = { ok: true; rows: CategoryRow[] } | { ok: false; problem: Problem };

const fetchCategories = async (): Promise<Loaded> => {
  const res = await api<{ data: CategoryRow[] }>('GET', 'staff/categories');
  return res.ok ? { ok: true, rows: res.data.data } : { ok: false, problem: res.problem };
};

// FR-PLT-16, TC-PLT-16 (ADR 0009): the category tree sellers choose from, and the details each category asks
// for. A category is turned off, never deleted; a turned-off category leaves the shop with everything under it.
// Every change is recorded in the audit log by the API.
export function Categories() {
  const { me, problem: meProblem } = useMe('/admin/categories');
  const [rows, setRows] = useState<CategoryRow[] | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const apply = useCallback((r: Loaded) => {
    if (r.ok) setRows(r.rows);
    else setProblem(r.problem);
  }, []);
  const isAdmin = me?.staff_roles.includes('admin') === true;
  useEffect(() => {
    if (isAdmin) void fetchCategories().then(apply);
  }, [isAdmin, apply]);
  const reload = () => void fetchCategories().then(apply);

  if (meProblem !== null) return <Alert>{summary(meProblem)}</Alert>;
  if (me === null) return <p className="text-sm text-ink-muted">Loading your account…</p>;
  if (!isAdmin) {
    return (
      <Alert tone="info" title="For admins">
        Managing categories is for admins.
      </Alert>
    );
  }
  const csrf = me.csrf_token ?? undefined;
  const tree = rows === null ? [] : flatten(rows);
  const editingRow = rows?.find((r) => r.id === editing) ?? null;

  return (
    <>
      <PageHeader title="Categories" description="The category tree sellers choose from, and the details each category asks for." />
      {problem !== null ? <Alert>{summary(problem)}</Alert> : null}
      {notice !== null ? (
        <Alert tone="success" title="Saved">
          {notice}
        </Alert>
      ) : null}
      <NewCategory
        rows={rows ?? []}
        csrf={csrf}
        onDone={(name) => {
          setNotice(`${name} is added.`);
          reload();
        }}
      />
      {editingRow !== null ? (
        <EditCategory
          key={editingRow.etag}
          row={editingRow}
          rows={rows ?? []}
          csrf={csrf}
          onCancel={() => setEditing(null)}
          onDone={(name) => {
            setEditing(null);
            setNotice(`${name} is updated.`);
            reload();
          }}
        />
      ) : null}
      <Card title="The tree" description="Subcategories sit under their parent. Turned-off categories are not shown to sellers or buyers.">
        {rows === null ? (
          <p className="text-sm text-ink-muted">Loading categories…</p>
        ) : tree.length === 0 ? (
          <EmptyState title="No categories yet">Add the first one above.</EmptyState>
        ) : (
          <ul className="flex flex-col divide-y divide-line">
            {tree.map(({ row, depth, hidden }) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-3" style={{ paddingInlineStart: `${Math.min(depth, 4) * 1.25}rem` }}>
                <div className="flex min-w-0 flex-col">
                  <span className="font-semibold">
                    {depth > 0 ? <span aria-hidden="true" className="text-ink-muted">└ </span> : null}
                    {row.name}
                  </span>
                  <span className="text-sm break-all text-ink-muted">
                    {row.slug} · {row.required_attributes.length === 0 ? 'no required details' : `asks for ${row.required_attributes.map((a) => a.label).join(', ')}`}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {!row.active ? <Badge tone="warning">Turned off</Badge> : hidden ? <Badge>Hidden: a parent is off</Badge> : null}
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setNotice(null);
                      setEditing(row.id);
                      window.scrollTo({ top: 0 });
                    }}
                    aria-label={`Change ${row.name}`}
                  >
                    Change
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

function ParentSelect({ id, rows, exclude, current, error }: { id: string; rows: CategoryRow[]; exclude?: string; current: string | null; error?: string | undefined }) {
  // A category cannot sit under itself or its own subcategories: those are left out of the choice.
  const blocked = new Set<string>();
  if (exclude !== undefined) {
    blocked.add(exclude);
    let grew = true;
    while (grew) {
      grew = false;
      for (const r of rows) if (r.parent_id !== null && blocked.has(r.parent_id) && !blocked.has(r.id)) { blocked.add(r.id); grew = true; }
    }
  }
  return (
    <Select id={id} name="parent_id" label="Sits under" defaultValue={current ?? ''} error={error}>
      <option value="">Top level</option>
      {flatten(rows)
        .filter(({ row }) => !blocked.has(row.id))
        .map(({ row, depth }) => (
          <option key={row.id} value={row.id}>
            {'– '.repeat(depth)}
            {row.name}
          </option>
        ))}
    </Select>
  );
}

function NewCategory({ rows, csrf, onDone }: { rows: CategoryRow[]; csrf: string | undefined; onDone: (name: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [attributes, setAttributes] = useState<Attribute[]>([]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setBusy(true);
    setProblem(null);
    const parent = value(f, 'parent_id');
    const res = await api<CategoryRow>(
      'POST',
      'staff/categories',
      { name: value(f, 'name'), slug, parent_id: parent === '' ? null : parent, sort_order: Number(value(f, 'sort_order') || '0'), required_attributes: attributes },
      csrf,
    );
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    form.reset();
    setSlug('');
    setSlugTouched(false);
    setAttributes([]);
    onDone(res.data.name);
  }

  return (
    <Card title="Add a category">
      <form method="post" onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" noValidate>
        {problem !== null && (problem.errors ?? []).length === 0 ? <Alert>{summary(problem)}</Alert> : null}
        <div className="grid gap-4 md:grid-cols-2">
          <Field
            id="new-name"
            name="name"
            label="Name"
            error={fieldMessage(problem, 'name')}
            onChange={(e) => {
              if (!slugTouched) setSlug(slugify(e.currentTarget.value));
            }}
          />
          <Field
            id="new-slug"
            name="slug"
            label="Web address name"
            hint="Lower-case words joined by hyphens, for example power-tools. It cannot be changed later."
            value={slug}
            error={fieldMessage(problem, 'slug')}
            onChange={(e) => {
              setSlugTouched(true);
              setSlug(e.currentTarget.value);
            }}
          />
          <ParentSelect id="new-parent" rows={rows} current={null} error={fieldMessage(problem, 'parent_id')} />
          <Field id="new-order" name="sort_order" label="Order" hint="Smaller numbers come first." inputMode="numeric" defaultValue="0" error={fieldMessage(problem, 'sort_order')} />
        </div>
        <AttributesEditor idPrefix="new" attributes={attributes} onChange={setAttributes} problem={problem} />
        <div>
          <Button type="submit" disabled={busy}>
            {busy ? 'Adding…' : 'Add category'}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function EditCategory({ row, rows, csrf, onCancel, onDone }: { row: CategoryRow; rows: CategoryRow[]; csrf: string | undefined; onCancel: () => void; onDone: (name: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [attributes, setAttributes] = useState<Attribute[]>(row.required_attributes);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setProblem(null);
    const parent = value(f, 'parent_id');
    const res = await api<CategoryRow>(
      'PATCH',
      `staff/categories/${row.id}`,
      { name: value(f, 'name'), parent_id: parent === '' ? null : parent, sort_order: Number(value(f, 'sort_order') || '0'), required_attributes: attributes, active: f.get('active') === 'on' },
      csrf,
      undefined,
      row.etag,
    );
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    onDone(res.data.name);
  }

  return (
    <Card title={`Change ${row.name}`} description={`Web address name: ${row.slug}`}>
      <form method="post" onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" noValidate>
        {problem !== null && problem.status === 412 ? (
          <Alert title="Someone else changed this category">Close this form and open it again to see the latest version.</Alert>
        ) : problem !== null && (problem.errors ?? []).length === 0 ? (
          <Alert>{summary(problem)}</Alert>
        ) : null}
        <div className="grid gap-4 md:grid-cols-2">
          <Field id="edit-name" name="name" label="Name" defaultValue={row.name} error={fieldMessage(problem, 'name')} />
          <ParentSelect id="edit-parent" rows={rows} exclude={row.id} current={row.parent_id} error={fieldMessage(problem, 'parent_id')} />
          <Field id="edit-order" name="sort_order" label="Order" hint="Smaller numbers come first." inputMode="numeric" defaultValue={String(row.sort_order)} error={fieldMessage(problem, 'sort_order')} />
        </div>
        <Checkbox id="edit-active" name="active" defaultChecked={row.active}>
          Shown to sellers and buyers. Untick to turn the category off; products already in it keep it.
        </Checkbox>
        <AttributesEditor idPrefix="edit" attributes={attributes} onChange={setAttributes} problem={problem} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>
            {busy ? 'Saving…' : 'Save changes'}
          </Button>
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

// The details a seller must give for a product in this category (ADR 0009): a label, a key, and a type.
function AttributesEditor({ idPrefix, attributes, onChange, problem }: { idPrefix: string; attributes: Attribute[]; onChange: (a: Attribute[]) => void; problem: Problem | null }) {
  const set = (i: number, a: Attribute) => onChange(attributes.map((x, j) => (j === i ? a : x)));
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1 text-sm font-semibold">Required details</legend>
      <p className="text-sm text-ink-muted">A product in this category cannot be sent for review until each of these has a value.</p>
      {fieldMessage(problem, 'required_attributes') !== undefined ? <Alert>{fieldMessage(problem, 'required_attributes')}</Alert> : null}
      {attributes.map((a, i) => {
        const err = (f: string) => fieldMessage(problem, `required_attributes.${i}.${f}`);
        return (
          <div key={i} className="flex flex-col gap-3 rounded-control border border-line p-3">
            <div className="grid gap-3 md:grid-cols-3">
              <Field
                id={`${idPrefix}-attr-${i}-label`}
                label="Label"
                value={a.label}
                error={err('label')}
                onChange={(e) => {
                  const label = e.currentTarget.value;
                  set(i, { ...a, label, key: a.key === '' || a.key === slugify(a.label, '_') ? slugify(label, '_') : a.key });
                }}
              />
              <Field id={`${idPrefix}-attr-${i}-key`} label="Key" hint="Lower-case letters, digits and _." value={a.key} error={err('key')} onChange={(e) => set(i, { ...a, key: e.currentTarget.value })} />
              <Select
                id={`${idPrefix}-attr-${i}-type`}
                label="Type"
                value={a.type}
                error={err('type')}
                onChange={(e) => {
                  const type = e.currentTarget.value as Attribute['type'];
                  set(i, type === 'choice' ? { key: a.key, label: a.label, type, options: a.type === 'choice' ? a.options : [] } : { key: a.key, label: a.label, type });
                }}
              >
                {ATTRIBUTE_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </Select>
            </div>
            {a.type === 'choice' ? (
              <Field
                id={`${idPrefix}-attr-${i}-options`}
                label="Choices"
                hint="Separate them with commas, for example Battery, Mains."
                defaultValue={a.options.join(', ')}
                error={err('options') ?? err('options.0')}
                onChange={(e) => set(i, { ...a, options: e.currentTarget.value.split(',').map((o) => o.trim()).filter((o) => o !== '') })}
              />
            ) : null}
            <div>
              <Button variant="quiet" onClick={() => onChange(attributes.filter((_, j) => j !== i))} aria-label={`Remove ${a.label || 'this detail'}`}>
                Remove
              </Button>
            </div>
          </div>
        );
      })}
      <div>
        <Button variant="secondary" onClick={() => onChange([...attributes, { key: '', label: '', type: 'text' }])}>
          Add a required detail
        </Button>
      </div>
    </fieldset>
  );
}
