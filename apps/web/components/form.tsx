import Link from 'next/link';
import type { InputHTMLAttributes, ReactNode } from 'react';

// Form controls for 360 px screens: every control is at least 44 px tall (FR-INT-01), and every error is
// tied to its field for screen readers.
export function Field({ id, label, hint, error, ...input }: { id: string; label: string; hint?: string | undefined; error?: string | undefined } & InputHTMLAttributes<HTMLInputElement>) {
  const describedBy = [hint === undefined ? null : `${id}-hint`, error === undefined ? null : `${id}-error`].filter((x) => x !== null).join(' ');
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {hint === undefined ? null : (
        <p id={`${id}-hint`} className="text-xs text-neutral-600">
          {hint}
        </p>
      )}
      <input
        id={id}
        name={id}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={describedBy === '' ? undefined : describedBy}
        className="min-h-11 w-full rounded-md border border-neutral-400 px-3 text-base aria-invalid:border-red-700"
        {...input}
      />
      {error === undefined ? null : (
        <p id={`${id}-error`} className="text-sm text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}

export function Checkbox({ id, children, error, ...input }: { id: string; children: ReactNode; error?: string | undefined } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div>
      <label htmlFor={id} className="flex min-h-11 items-start gap-3 py-2 text-sm">
        <input id={id} name={id} type="checkbox" className="mt-0.5 size-5 shrink-0" aria-describedby={error === undefined ? undefined : `${id}-error`} {...input} />
        <span>{children}</span>
      </label>
      {error === undefined ? null : (
        <p id={`${id}-error`} className="text-sm text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}

export function Button({ children, busy, ...rest }: { children: ReactNode; busy?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="submit"
      disabled={busy === true}
      className="min-h-11 w-full rounded-md bg-emerald-800 px-4 font-semibold text-white disabled:opacity-60"
      {...rest}
    >
      {busy === true ? 'Please wait…' : children}
    </button>
  );
}

export function SecondaryButton({ children, ...rest }: { children: ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className="min-h-11 w-full rounded-md border border-neutral-400 px-4 font-medium" {...rest}>
      {children}
    </button>
  );
}

export function Alert({ children, tone = 'error' }: { children: ReactNode; tone?: 'error' | 'success' }) {
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`rounded-md p-3 text-sm ${tone === 'error' ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-900'}`}>
      {children}
    </div>
  );
}

// A link that looks and sizes like a control, for the next step after a form.
export function LinkButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="flex min-h-11 w-full items-center justify-center rounded-md border border-neutral-400 px-4 font-medium">
      {children}
    </Link>
  );
}
