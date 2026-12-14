import Link from 'next/link';
import type { Metadata } from 'next';
import { TERMS_VERSION } from '../../lib/privacy-notice';

export const metadata: Metadata = { title: 'Terms of use · Mercado Atlas' };

// The terms of use come from counsel, like the privacy notice (ADR 0007). Nothing is written here until then.
export default function Page() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <Link href="/" className="flex min-h-11 items-center text-lg font-semibold">
        Mercado Atlas
      </Link>
      <h1 className="text-2xl font-bold tracking-tight">Terms of use</h1>
      <p className="text-sm">Version {TERMS_VERSION}. The terms of use are being prepared and will be published here before launch.</p>
    </main>
  );
}
