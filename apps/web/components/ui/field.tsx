import { StatusIcon } from './icon';
import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';

// Form controls: a visible label, an optional hint, and an error tied to the control for screen readers.
// Every control is at least 44 px tall (FR-INT-01). Errors say what is wrong and what to do (NFR-USE-03).
const control =
  'min-h-11 w-full rounded-control border border-line-strong bg-surface px-3 text-base text-ink placeholder:text-ink-muted aria-invalid:border-danger aria-invalid:ring-1 aria-invalid:ring-danger';

function describedBy(id: string, hint?: string, error?: string): string | undefined {
  const ids = [hint === undefined ? null : `${id}-hint`, error === undefined ? null : `${id}-error`].filter((x) => x !== null);
  return ids.length === 0 ? undefined : ids.join(' ');
}

function Frame({ id, label, hint, error, children }: { id: string; label: string; hint?: string | undefined; error?: string | undefined; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-semibold text-ink">
        {label}
      </label>
      {hint === undefined ? null : (
        <p id={`${id}-hint`} className="text-sm text-ink-muted">
          {hint}
        </p>
      )}
      {children}
      {error === undefined ? null : <FieldError id={id}>{error}</FieldError>}
    </div>
  );
}

function FieldError({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={`${id}-error`} className="flex items-start gap-1.5 text-sm font-medium text-danger">
      <StatusIcon name="danger" className="mt-0.5 size-4" />
      <span>{children}</span>
    </p>
  );
}

type Labelled = { id: string; label: string; hint?: string | undefined; error?: string | undefined };

export function Field({ id, label, hint, error, ...input }: Labelled & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <Frame id={id} label={label} hint={hint} error={error}>
      <input id={id} name={id} aria-invalid={error === undefined ? undefined : true} aria-describedby={describedBy(id, hint, error)} className={control} {...input} />
    </Frame>
  );
}

export function TextArea({ id, label, hint, error, ...input }: Labelled & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <Frame id={id} label={label} hint={hint} error={error}>
      <textarea id={id} name={id} rows={4} aria-invalid={error === undefined ? undefined : true} aria-describedby={describedBy(id, hint, error)} className={`${control} py-2`} {...input} />
    </Frame>
  );
}

export function Select({ id, label, hint, error, children, ...input }: Labelled & { children: ReactNode } & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <Frame id={id} label={label} hint={hint} error={error}>
      <select id={id} name={id} aria-invalid={error === undefined ? undefined : true} aria-describedby={describedBy(id, hint, error)} className={control} {...input}>
        {children}
      </select>
    </Frame>
  );
}

export function Checkbox({ id, children, error, ...input }: { id: string; children: ReactNode; error?: string | undefined } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div>
      <label htmlFor={id} className="flex min-h-11 items-start gap-3 py-2 text-sm text-ink">
        <input id={id} name={id} type="checkbox" className="mt-0.5 size-5 shrink-0 accent-primary" aria-describedby={error === undefined ? undefined : `${id}-error`} {...input} />
        <span>{children}</span>
      </label>
      {error === undefined ? null : <FieldError id={id}>{error}</FieldError>}
    </div>
  );
}

// A radio choice drawn as a card, for choices that need a sentence of explanation.
export function RadioCard({ name, value, label, hint, ...input }: { name: string; value: string; label: string; hint: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-control border border-line bg-surface p-3 text-sm has-checked:border-primary has-checked:bg-brand-50 has-checked:ring-1 has-checked:ring-primary">
      <input type="radio" name={name} value={value} className="mt-0.5 size-5 shrink-0 accent-primary" {...input} />
      <span>
        <span className="block font-semibold text-ink">{label}</span>
        <span className="block text-ink-muted">{hint}</span>
      </span>
    </label>
  );
}
