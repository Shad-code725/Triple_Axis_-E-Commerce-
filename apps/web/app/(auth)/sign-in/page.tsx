import Link from 'next/link';
import type { Metadata } from 'next';
import { Alert } from '../../../components/ui';
import { safeNext } from '../../../lib/api';
import { SignInForm } from './sign-in-form';

export const metadata: Metadata = { title: 'Sign in · Mercado Atlas' };

// Sign-in with a password, then a second factor where one is set up or required (NFR-SEC-03, ADR 0007).
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const next = typeof params.next === 'string' ? params.next : undefined;
  return (
    <>
      <h1 className="text-2xl font-bold tracking-tight">Sign in</h1>
      {params.signed_out === 'everywhere' ? <Alert tone="success">You are signed out on every device.</Alert> : null}
      <SignInForm next={safeNext(next)} registered={params.registered === '1'} />
      <p className="text-sm">
        <Link href="/reset-password" className="underline">
          Forgot your password?
        </Link>
      </p>
      <p className="text-sm">
        New to Mercado Atlas?{' '}
        <Link href="/start" className="underline">
          Create an account
        </Link>
      </p>
    </>
  );
}
