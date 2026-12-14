import Link from 'next/link';
import type { Metadata } from 'next';
import { SignUpForm } from './sign-up-form';

export const metadata: Metadata = { title: 'Create an account · Mercado Atlas' };

// FR-PLT-01, NFR-CMP-01, NFR-CMP-02, NFR-CMP-04, NFR-CMP-10 (ADR 0007).
export default function Page() {
  return (
    <>
      <h1 className="text-2xl font-bold tracking-tight">Create an account</h1>
      <SignUpForm />
      <p className="text-sm">
        Already have an account?{' '}
        <Link href="/sign-in" className="underline">
          Sign in
        </Link>
      </p>
    </>
  );
}
