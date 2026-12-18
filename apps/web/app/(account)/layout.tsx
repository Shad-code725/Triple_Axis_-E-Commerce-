import type { ReactNode } from 'react';
import { Suspense } from 'react';
import { AccountShell } from '../../components/site/account-shell';

// The signed-in person's own pages: home, profile, security and their organisations' teams.
export default function AccountLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense>
      <AccountShell>{children}</AccountShell>
    </Suspense>
  );
}
