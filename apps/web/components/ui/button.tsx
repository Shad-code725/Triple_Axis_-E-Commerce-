import Link from 'next/link';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

// Buttons are at least 44 px tall (FR-INT-01). One primary action per screen; the rest are secondary or
// quiet. A danger button is for actions that remove, reject or suspend.
export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger';

const base =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-control px-4 text-base font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60';
const variants: Record<ButtonVariant, string> = {
  primary: 'bg-primary text-on-primary hover:bg-primary-hover',
  secondary: 'border border-line-strong bg-surface text-ink hover:bg-muted',
  quiet: 'text-primary underline-offset-4 hover:underline',
  danger: 'bg-danger text-white hover:brightness-90',
};

export function buttonClass(variant: ButtonVariant = 'primary', full = false): string {
  return `${base} ${variants[variant]} ${full ? 'w-full' : ''}`;
}

export function Button({
  variant = 'primary',
  full = false,
  busy = false,
  type = 'button',
  children,
  ...rest
}: { variant?: ButtonVariant; full?: boolean; busy?: boolean; children: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type={type} disabled={busy || rest.disabled === true} aria-busy={busy || undefined} className={buttonClass(variant, full)} {...rest}>
      {busy ? 'Please wait…' : children}
    </button>
  );
}

// A link that looks like a button, for moving to the next screen.
export function ButtonLink({ href, variant = 'secondary', full = false, children }: { href: string; variant?: ButtonVariant; full?: boolean; children: ReactNode }) {
  return (
    <Link href={href} className={buttonClass(variant, full)}>
      {children}
    </Link>
  );
}
