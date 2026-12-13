import Link from 'next/link';
import type { Metadata } from 'next';
import { PrivacyNotice } from '../../components/privacy-notice';

export const metadata: Metadata = { title: 'Privacy notice · Mercado Atlas' };

// The notice shown at sign-up, on its own page (NFR-CMP-02).
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  return (
    <main className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <Link href="/" className="flex min-h-11 items-center text-lg font-semibold">
        Mercado Atlas
      </Link>
      <h1 className="sr-only">Privacy notice</h1>
      <PrivacyNotice initial={params.lang === 'rw' ? 'rw' : 'en'} />
    </main>
  );
}
