'use client';

import { Checkbox, Field, Select } from '../../../../components/ui';
import { fieldMessage, type Problem } from '../../../../lib/api';
import type { Attribute } from '../../../../lib/categories';
import { type Channel, CHANNELS } from '../../../../lib/console';

// The channels a product is shown in (FR-PLT-14: B2C, B2B, B2E).
export function ChannelPicker({ value, onChange, problem, idPrefix }: { value: Channel[]; onChange: (c: Channel[]) => void; problem: Problem | null; idPrefix: string }) {
  const error = fieldMessage(problem, 'channels') ?? problem?.errors.find((e) => e.field.startsWith('channels.'))?.message;
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="text-sm font-semibold text-ink">Sold to</legend>
      <p className="text-sm text-ink-muted">Choose at least one. Each needs a price before review.</p>
      {CHANNELS.map((c) => (
        <Checkbox
          key={c.value}
          id={`${idPrefix}-channel-${c.value}`}
          checked={value.includes(c.value)}
          onChange={(e) => onChange(e.target.checked ? [...value, c.value] : value.filter((x) => x !== c.value))}
        >
          <span className="font-semibold">{c.label}</span> <span className="text-ink-muted">{c.hint}</span>
        </Checkbox>
      ))}
      {error === undefined ? null : <p className="text-sm font-medium text-danger">{error}</p>}
    </fieldset>
  );
}

// The details the category asks for (FR-PLT-16; ADR 0009). They can be left empty in a draft; review needs them.
export function AttributeFields({
  attributes,
  value,
  onChange,
  problem,
  idPrefix,
}: {
  attributes: Attribute[];
  value: Record<string, string>;
  onChange: (v: Record<string, string>) => void;
  problem: Problem | null;
  idPrefix: string;
}) {
  if (attributes.length === 0) return null;
  const set = (key: string, v: string) => {
    const next = { ...value };
    if (v === '') delete next[key];
    else next[key] = v;
    onChange(next);
  };
  return (
    <fieldset className="flex flex-col gap-4">
      <legend className="text-sm font-semibold text-ink">Details this category needs</legend>
      <p className="-mt-2 text-sm text-ink-muted">You can save without them; they are needed before review.</p>
      {attributes.map((a) => {
        const id = `${idPrefix}-attr-${a.key}`;
        const error = fieldMessage(problem, `attributes.${a.key}`);
        return a.type === 'choice' ? (
          <Select key={a.key} id={id} label={a.label} value={value[a.key] ?? ''} error={error} onChange={(e) => set(a.key, e.target.value)}>
            <option value="">Not chosen yet</option>
            {a.options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </Select>
        ) : (
          <Field key={a.key} id={id} label={a.label} inputMode={a.type === 'number' ? 'decimal' : undefined} value={value[a.key] ?? ''} error={error} onChange={(e) => set(a.key, e.target.value)} />
        );
      })}
    </fieldset>
  );
}
