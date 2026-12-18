'use client';

import { useRouter } from 'next/navigation';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { SideIcon } from '../../components/site/side-icon';
import { Alert, ButtonLink, Card, PageHeader, VerificationBadge } from '../../components/ui';
import { accountType, type AccountType } from '../../lib/account-types';
import { api, summary, type Problem } from '../../lib/api';
import { type Me, type Membership, SIDE_HOME, typeOf } from '../../lib/me';
import { VerificationCase } from './verification-case';

// What the status means for the organisation, in plain words (FR-PLT-08).
const STATUS_TEXT: Record<Membership['verification_status'], string> = {
  unverified: 'We have not received your documents yet.',
  pending: 'Your check is open. A verification officer decides once every item is in and checked.',
  verified: 'Your business is verified.',
  rejected: 'Your documents were not accepted. You can send them again.',
  suspended: 'This organisation is suspended. Contact support to find out why and what to do.',
};

// What stays closed until the organisation is verified (FR-PLT-09: publishing, payouts, credit terms, RFQs, bids).
const LOCKED: Partial<Record<AccountType, string>> = {
  business_buyer: 'Until then, credit terms from sellers stay closed.',
  seller: 'Until then you can set up your shop, but you cannot publish listings.',
  enterprise: 'Until then you can prepare requests for quotes, but you cannot publish them.',
};

export function GetVerified() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);

  useEffect(() => {
    void api<Me>('GET', 'me').then((res) => {
      if (res.ok) return setMe(res.data);
      if (res.problem.status === 401) return router.replace('/sign-in?next=/get-verified');
      setProblem(res.problem);
    });
  }, [router]);

  if (problem !== null) return <Alert>{summary(problem)}</Alert>;
  if (me === null) return <p className="text-sm text-ink-muted">Loading your account…</p>;

  const owned = me.memberships.filter((m) => m.role === 'owner');
  return (
    <>
      <PageHeader title="Get verified" description="Verified businesses are what make Mercado Atlas trustworthy. Here is where your account stands." />
      <Card title="Your account">
        <ul className="flex flex-col gap-2 text-sm">
          <Step done>Account created for {me.full_name}</Step>
          {me.phone === null ? null : <Step done={me.phone_verified}>{me.phone_verified ? 'Mobile number confirmed' : 'Mobile number not confirmed yet'}</Step>}
        </ul>
      </Card>
      {owned.length === 0 ? (
        <Card title="No business checks needed">
          <p className="text-sm">A shopper account needs no business documents. You can start shopping now.</p>
          <div>
            <ButtonLink href={SIDE_HOME.shopper} variant="primary">Go to the shop</ButtonLink>
          </div>
        </Card>
      ) : (
        owned.map((m) => <Organisation key={m.organisation_id} m={m} csrf={me.csrf_token ?? undefined} />)
      )}
    </>
  );
}

function Organisation({ m, csrf }: { m: Membership; csrf: string | undefined }) {
  const type = typeOf(m);
  const info = accountType(type);
  // The status as the organisation's own page reports it, so it moves as the case does.
  const [status, setStatus] = useState<Membership['verification_status']>(m.verification_status);
  const onStatus = useCallback((s: Membership['verification_status']) => setStatus(s), []);
  return (
    <Card title={m.organisation_name} description={info === undefined ? undefined : `${info.label} account`} actions={<VerificationBadge status={status} />}>
      <p className="text-sm">{STATUS_TEXT[status]}</p>
      {status === 'verified' || LOCKED[type] === undefined ? null : <p className="text-sm text-ink-muted">{LOCKED[type]}</p>}
      {m.verification_status === 'verified' || type === 'shopper' ? null : <VerificationCase org={m.organisation_id} type={type} csrf={csrf} onStatus={onStatus} />}
      <div>
        <ButtonLink href={SIDE_HOME[type]} variant="secondary">
          Continue to your {info?.label.toLowerCase() ?? ''} home
        </ButtonLink>
      </div>
    </Card>
  );
}

function Step({ done, children }: { done: boolean; children: ReactNode }) {
  return (
    <li className="flex items-center gap-2">
      <span className={`flex size-6 items-center justify-center rounded-full ${done ? 'bg-success-tint text-success' : 'bg-muted text-ink-muted'}`}>
        {done ? <SideIcon type="check" className="size-4" /> : <span aria-hidden="true">·</span>}
      </span>
      <span>{children}</span>
      <span className="sr-only">{done ? '(done)' : '(to do)'}</span>
    </li>
  );
}
