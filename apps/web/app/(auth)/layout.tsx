import Link from 'next/link';
import type { ReactNode } from 'react';
import { Logo } from '../../components/ui';

// Sign-up, sign-in, phone check and password reset, shared by every side (Architecture 1).
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-6 px-4 py-6 sm:py-10">
      <Link href="/" className="flex min-h-11 items-center no-underline">
        <Logo />
      </Link>
      <main className="flex flex-col gap-5 rounded-card border border-line bg-surface p-4 sm:p-6">{children}</main>
    </div>
  );
}
