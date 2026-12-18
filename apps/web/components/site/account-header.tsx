'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '../../lib/api';
import type { Me } from '../../lib/me';
import { ButtonLink, Logo } from '../ui';

// The header on signed-in pages: the mark, where the person can go, and sign out. Signed out (on a side's
// public page), it offers the two ways in instead, as the public header does.
export function AccountHeader({ me }: { me: Me | null }) {
  const router = useRouter();
  const here = usePathname();
  const [busy, setBusy] = useState(false);

  async function signOut() {
    setBusy(true);
    await api('POST', 'auth/logout', {}, me?.csrf_token ?? undefined);
    router.replace('/sign-in');
  }

  const links = me === null ? [] : [
    { href: '/account', label: 'Home' },
    { href: '/account/profile', label: 'Profile' },
    { href: '/account/security', label: 'Security' },
    ...(me.staff_roles.length > 0 ? [{ href: '/admin', label: 'Back office' }] : []),
  ];

  return (
    <header className="border-b border-line bg-surface">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2 sm:px-6">
        <Link href={me === null ? '/' : '/account'} className="flex min-h-11 items-center no-underline">
          <Logo />
        </Link>
        {me === null ? (
          <div className="flex items-center gap-1 sm:gap-2">
            <Link href="/sign-in" className="flex min-h-11 items-center px-2 text-sm font-semibold text-ink no-underline hover:underline">
              Sign in
            </Link>
            <ButtonLink href="/start" variant="primary">
              Register
            </ButtonLink>
          </div>
        ) : (
          <nav aria-label="Your account" className="flex flex-wrap items-center gap-x-1 text-sm font-semibold sm:gap-x-3">
            <ul className="flex flex-wrap">
              {links.map((l) => (
                <li key={l.href}>
                  <Link
                    href={l.href}
                    aria-current={here === l.href ? 'page' : undefined}
                    className="flex min-h-11 items-center px-2 text-ink no-underline hover:underline aria-[current=page]:text-primary aria-[current=page]:underline"
                  >
                    {l.label}
                  </Link>
                </li>
              ))}
            </ul>
            <button type="button" onClick={() => void signOut()} disabled={busy} className="flex min-h-11 items-center px-2 font-semibold text-ink-muted hover:text-ink hover:underline">
              {busy ? 'Signing out…' : 'Sign out'}
            </button>
          </nav>
        )}
      </div>
    </header>
  );
}
