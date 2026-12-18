'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { api, type ApiResult, summary, type Problem } from '../../lib/api';
import type { Me } from '../../lib/me';
import { Alert } from '../ui';
import { AccountHeader } from './account-header';

interface Account {
  me: Me;
  csrf: string | undefined;
  // The version of the profile that PATCH /me names in If-Match.
  etag: string | null;
  // Reads GET /me again, after a change that shows there (a name, a phone check, an accepted invitation).
  reload: () => Promise<void>;
}

const AccountContext = createContext<Account | null>(null);

export function useAccount(): Account {
  const account = useContext(AccountContext);
  if (account === null) throw new Error('useAccount outside AccountShell');
  return account;
}

// Signed-in pages under /account: reads the person once, asks for sign-in when there is no session and
// comes back to the same page.
export function AccountShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const query = useSearchParams().toString();
  const [me, setMe] = useState<Me | null>(null);
  const [etag, setEtag] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);

  const apply = useCallback((res: ApiResult<Me>) => {
    if (res.ok) {
      setEtag(res.etag);
      return setMe(res.data);
    }
    if (res.problem.status === 401) {
      const here = query === '' ? path : `${path}?${query}`;
      return router.replace(`/sign-in?next=${encodeURIComponent(here)}`);
    }
    setProblem(res.problem);
  }, [router, path, query]);
  const load = useCallback(() => api<Me>('GET', 'me').then(apply), [apply]);

  useEffect(() => {
    void api<Me>('GET', 'me').then(apply);
  }, [apply]);

  return (
    <div className="min-h-screen bg-canvas">
      <AccountHeader me={me} />
      <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-10">
        {problem !== null ? (
          <Alert>{summary(problem)}</Alert>
        ) : me === null ? (
          <p className="text-sm text-ink-muted">Loading your account…</p>
        ) : (
          <AccountContext.Provider value={{ me, csrf: me.csrf_token ?? undefined, etag, reload: load }}>{children}</AccountContext.Provider>
        )}
      </main>
    </div>
  );
}
