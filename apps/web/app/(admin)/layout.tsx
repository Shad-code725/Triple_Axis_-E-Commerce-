import Link from 'next/link';
import type { ReactNode } from 'react';
import { Logo } from '../../components/ui';

// The back office, for staff (Architecture 1: the admin route group). Each screen checks the staff role
// it needs through the API, which refuses everyone else.
export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-canvas">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-2 sm:px-6">
          <Link href="/" className="flex min-h-11 items-center no-underline">
            <Logo />
          </Link>
          <nav aria-label="Back office">
            <ul className="flex flex-wrap gap-1 text-sm font-semibold sm:gap-4">
              <li>
                <Link href="/admin" className="flex min-h-11 items-center px-2 text-ink no-underline hover:underline">
                  Back office
                </Link>
              </li>
              <li>
                <Link href="/admin/verification" className="flex min-h-11 items-center px-2 text-ink no-underline hover:underline">
                  Verification queue
                </Link>
              </li>
              <li>
                <Link href="/admin/suspension" className="flex min-h-11 items-center px-2 text-ink no-underline hover:underline">
                  Suspend or restore
                </Link>
              </li>
              <li>
                <Link href="/admin/products" className="flex min-h-11 items-center px-2 text-ink no-underline hover:underline">
                  Product review
                </Link>
              </li>
              <li>
                <Link href="/admin/categories" className="flex min-h-11 items-center px-2 text-ink no-underline hover:underline">
                  Categories
                </Link>
              </li>
              <li>
                <Link href="/admin/audit" className="flex min-h-11 items-center px-2 text-ink no-underline hover:underline">
                  Audit log
                </Link>
              </li>
              <li>
                <Link href="/account" className="flex min-h-11 items-center px-2 text-ink no-underline hover:underline">
                  Your account
                </Link>
              </li>
            </ul>
          </nav>
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-10">{children}</main>
    </div>
  );
}
