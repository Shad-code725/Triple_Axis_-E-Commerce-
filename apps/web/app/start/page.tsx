import type { Metadata } from 'next';
import Link from 'next/link';
import { Logo } from '../../components/ui';
import { ChooseAccount } from './choose-account';

export const metadata: Metadata = { title: 'Choose your account · Mercado Atlas' };

// Step 1 of 2: choose the account type (FR-PLT-01). The next step creates the account, or signs in.
export default function Start() {
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-6 sm:px-6 sm:py-10">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <Link href="/" className="flex min-h-11 items-center gap-2 text-sm font-semibold text-ink no-underline hover:underline">
          <span aria-hidden="true">←</span> Back to Mercado Atlas
        </Link>
        <p className="text-sm text-ink-muted">
          Already have an account?{' '}
          <Link href="/sign-in" className="font-semibold">
            Sign in
          </Link>
        </p>
      </header>
      <main className="flex flex-col items-center gap-8">
        <Logo withName={false} />
        <div className="flex max-w-2xl flex-col items-center gap-3 text-center">
          <p className="rounded-full border border-line bg-surface px-3 py-1 text-xs font-semibold text-ink-muted">Step 1 of 2 · Choose your account</p>
          <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">How will you use Mercado Atlas?</h1>
          <p className="text-ink-muted">Each account has its own tools and its own checks. A business that both buys and sells picks Seller: a seller can also buy.</p>
        </div>
        <ChooseAccount />
      </main>
    </div>
  );
}
