import Link from 'next/link';
import type { ReactNode } from 'react';

// Sign-up, sign-in, phone check and password reset, shared by every side (Architecture 1).
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <Link href="/" className="flex min-h-11 items-center text-lg font-semibold">
        Mercado Atlas
      </Link>
      <main className="flex flex-col gap-4">{children}</main>
    </div>
  );
}
