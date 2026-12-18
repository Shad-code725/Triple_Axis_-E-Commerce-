'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, type Problem } from './api';
import type { Me } from './me';

// The signed-in person, read once from GET /me. Signed out, the page asks for sign-in and comes back.
export function useMe(here: string): { me: Me | null; problem: Problem | null } {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  useEffect(() => {
    void api<Me>('GET', 'me').then((res) => {
      if (res.ok) return setMe(res.data);
      if (res.problem.status === 401) return router.replace(`/sign-in?next=${encodeURIComponent(here)}`);
      setProblem(res.problem);
    });
  }, [router, here]);
  return { me, problem };
}
