import type { Metadata } from 'next';
import Link from 'next/link';
import { Logo } from '../../components/ui';
import { GetVerified } from './get-verified';

export const metadata: Metadata = { title: 'Get verified · Mercado Atlas' };

// After sign-in, an owner whose organisation is not verified lands here (ADR 0008, FR-PLT-08, FR-PLT-09).
export default function Page() {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-10">
      <Link href="/" className="flex min-h-11 items-center self-start no-underline">
        <Logo />
      </Link>
      <main className="flex flex-col gap-6">
        <GetVerified />
      </main>
    </div>
  );
}
