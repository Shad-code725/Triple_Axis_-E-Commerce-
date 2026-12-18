'use client';

import { type ReactNode, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import type { Me } from '../../lib/me';
import { ButtonLink, EmptyState, PageHeader } from '../ui';
import { AccountHeader } from './account-header';

// A side's home while its screens are still to come (FR-INT-03: shop, restock, procure). It shows the
// signed-in header, or the ways in when nobody is signed in, and says plainly what is not built yet.
export function SidePage({ title, description, soon }: { title: string; description: string; soon: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  useEffect(() => {
    void api<Me>('GET', 'me').then((res) => {
      if (res.ok) setMe(res.data);
    });
  }, []);
  return (
    <div className="min-h-screen bg-canvas">
      <AccountHeader me={me} />
      <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-10">
        <PageHeader title={title} description={description} />
        <EmptyState title="Coming in a later release" action={me === null ? undefined : <ButtonLink href="/account">Go to your account</ButtonLink>}>
          {soon}
        </EmptyState>
      </main>
    </div>
  );
}
