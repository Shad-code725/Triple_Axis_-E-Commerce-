import Link from 'next/link';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { accountType } from '../../../lib/account-types';
import { SignUpForm } from './sign-up-form';

export const metadata: Metadata = { title: 'Create an account · Mercado Atlas' };

// Step 2 of 2: the account itself, for the type chosen on /start (FR-PLT-01). Without a type, step 1 first.
// FR-PLT-01, NFR-CMP-01, NFR-CMP-02, NFR-CMP-04, NFR-CMP-10 (ADR 0007).
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const type = accountType(typeof params.type === 'string' ? params.type : undefined);
  if (type === undefined) redirect('/start');
  return (
    <>
      <div className="flex flex-col gap-2">
        <p className="text-xs font-semibold text-ink-muted">Step 2 of 2 · Your details</p>
        <h1 className="text-2xl font-bold tracking-tight">Create an account</h1>
        <p className="flex flex-wrap items-center gap-x-2 text-sm">
          <span>
            <span className="text-ink-muted">Account type:</span> <strong>{type.label}</strong>
          </span>
          <Link href="/start" className="inline-flex min-h-11 items-center underline" aria-label={`Change account type (now ${type.label})`}>
            Change
          </Link>
        </p>
      </div>
      <SignUpForm type={type.value} />
      <p className="text-sm">
        Already have an account?{' '}
        <Link href="/sign-in" className="underline">
          Sign in
        </Link>
      </p>
    </>
  );
}
