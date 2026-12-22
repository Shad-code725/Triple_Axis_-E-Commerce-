'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { api, summary, type Problem } from '../../lib/api';
import { canEditCatalogue } from '../../lib/console';
import type { Me, Membership } from '../../lib/me';
import { Alert, ButtonLink, EmptyState, Select } from '../ui';
import { AccountHeader } from './account-header';

interface Console {
  me: Me;
  csrf: string | undefined;
  // The seller organisation the console acts for (X-Organisation-Id).
  seller: Membership;
  // The four seller roles work on products and stock; a buyer or accountant sees the dashboard only.
  canEdit: boolean;
}

const ConsoleContext = createContext<Console | null>(null);

export function useConsole(): Console {
  const c = useContext(ConsoleContext);
  if (c === null) throw new Error('useConsole outside ConsoleShell');
  return c;
}

// The Business Console, the seller's side (Architecture: the console route group; ADR 0009).
// Reads the person once, asks for sign-in when there is no session and comes back to the same page.
export function ConsoleShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const query = useSearchParams().toString();
  const [me, setMe] = useState<Me | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [orgId, setOrgId] = useState<string | null>(null);

  useEffect(() => {
    void api<Me>('GET', 'me').then((res) => {
      if (res.ok) return setMe(res.data);
      if (res.problem.status === 401) {
        const here = query === '' ? path : `${path}?${query}`;
        return router.replace(`/sign-in?next=${encodeURIComponent(here)}`);
      }
      setProblem(res.problem);
    });
  }, [router, path, query]);

  const sellers = me?.memberships.filter((m) => m.is_seller) ?? [];
  const seller = sellers.find((m) => m.organisation_id === orgId) ?? sellers[0];
  const canEdit = seller !== undefined && canEditCatalogue(seller);
  const links = [
    { href: '/console', label: 'Dashboard' },
    ...(canEdit ? [{ href: '/console/products', label: 'Products' }, { href: '/console/stock', label: 'Stock' }] : []),
  ];
  const current = (href: string) => (href === '/console' ? path === href : path.startsWith(href));

  return (
    <div className="min-h-screen bg-canvas">
      <AccountHeader me={me} />
      {seller === undefined ? null : (
        <div className="border-b border-line bg-surface">
          <div className="mx-auto flex w-full max-w-6xl flex-wrap items-end justify-between gap-2 px-4 py-2 sm:px-6">
            <nav aria-label="Business Console">
              <ul className="flex flex-wrap text-sm font-semibold">
                {links.map((l) => (
                  <li key={l.href}>
                    <Link
                      href={l.href}
                      aria-current={current(l.href) ? 'page' : undefined}
                      className="flex min-h-11 items-center px-2 text-ink no-underline hover:underline aria-[current=page]:text-primary aria-[current=page]:underline"
                    >
                      {l.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
            {sellers.length > 1 ? (
              <div className="w-full sm:w-72">
                <Select id="console-org" label="Shop" value={seller.organisation_id} onChange={(e) => setOrgId(e.target.value)}>
                  {sellers.map((m) => (
                    <option key={m.organisation_id} value={m.organisation_id}>
                      {m.organisation_name}
                    </option>
                  ))}
                </Select>
              </div>
            ) : (
              <p className="flex min-h-11 items-center text-sm text-ink-muted">{seller.organisation_name}</p>
            )}
          </div>
        </div>
      )}
      <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-10">
        {problem !== null ? (
          <Alert>{summary(problem)}</Alert>
        ) : me === null ? (
          <p className="text-sm text-ink-muted">Loading the console…</p>
        ) : seller === undefined ? (
          <EmptyState title="The Business Console is for sellers" action={<ButtonLink href="/account">Go to your account</ButtonLink>}>
            You are not a member of a seller organisation. To sell on Mercado Atlas, register a seller account, or ask a seller&apos;s owner to invite you.
          </EmptyState>
        ) : (
          <ConsoleContext.Provider key={seller.organisation_id} value={{ me, csrf: me.csrf_token ?? undefined, seller, canEdit }}>
            {children}
          </ConsoleContext.Provider>
        )}
      </main>
    </div>
  );
}

// A screen only the four seller roles use; others are told why, not shown a broken page.
export function SellerOnly({ children }: { children: ReactNode }) {
  const { canEdit, seller } = useConsole();
  if (canEdit) return children;
  return (
    <EmptyState title="This page is for the shop's sellers" action={<ButtonLink href="/console">Back to the dashboard</ButtonLink>}>
      Products and stock are managed by the owner, managers, stock clerks and finance of {seller.organisation_name}. As {seller.role === 'accountant' ? 'an accountant' : `a ${seller.role}`}, you can see the dashboard.
    </EmptyState>
  );
}
