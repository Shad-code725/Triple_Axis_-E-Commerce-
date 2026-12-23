import type { ReactNode } from 'react';
import { Suspense } from 'react';
import { ConsoleShell } from '../../components/site/console-shell';

// The Business Console: the seller's dashboard, products and stock (Sprint 4; ADR 0009).
export default function ConsoleLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense>
      <ConsoleShell>{children}</ConsoleShell>
    </Suspense>
  );
}
