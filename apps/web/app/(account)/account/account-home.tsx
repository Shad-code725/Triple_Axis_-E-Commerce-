'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAccount } from '../../../components/site/account-shell';
import { Alert, Button, ButtonLink, Card, EmptyState, PageHeader, VerificationBadge } from '../../../components/ui';
import { accountType } from '../../../lib/account-types';
import { api, type ApiResult, summary, type Problem } from '../../../lib/api';
import { type Membership, SIDE_HOME, typeOf } from '../../../lib/me';
import { roleLabel, rwf } from '../../../lib/roles';
import { kigaliTime } from '../../../lib/verification';

interface Invitation {
  membership_id: string;
  organisation_id: string;
  organisation_name: string;
  kind: 'business' | 'enterprise';
  is_seller: boolean;
  role: string;
  spend_limit: number | null;
  invited_at: string;
}

const fetchInvitations = () => api<{ data: Invitation[] }>('GET', 'me/invitations?limit=50');

// The signed-in home: where the account stands, the organisations the person works for, and the
// invitations waiting for an answer (FR-PLT-04, FR-PLT-08).
export function AccountHome() {
  const { me } = useAccount();
  return (
    <>
      <PageHeader title={`Hello, ${me.full_name}`} description="Your account, your organisations and anything waiting for you." />
      {me.phone !== null && !me.phone_verified ? (
        <Alert tone="warning" title="Your mobile number is not confirmed">
          <p>Confirm it with a code by SMS, so we can reach you and you can reset your password.</p>
          <p className="mt-2">
            <ButtonLink href="/account/profile#phone" variant="secondary">
              Confirm my number
            </ButtonLink>
          </p>
        </Alert>
      ) : null}
      <Invitations />
      <section aria-labelledby="organisations" className="flex flex-col gap-3">
        <h2 id="organisations" className="text-lg font-semibold">
          Your organisations
        </h2>
        {me.memberships.length === 0 ? (
          <EmptyState title="You shop as a person" action={<ButtonLink href={SIDE_HOME.shopper}>Go to the shop</ButtonLink>}>
            You are not part of a business or an enterprise. If one invites you, the invitation appears here.
          </EmptyState>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {me.memberships.map((m) => (
              <OrganisationCard key={m.membership_id} m={m} />
            ))}
          </div>
        )}
      </section>
      {me.staff_roles.length > 0 ? (
        <Card title="Back office" description="Your account has staff tools.">
          <div>
            <ButtonLink href="/admin">Open the back office</ButtonLink>
          </div>
        </Card>
      ) : null}
    </>
  );
}

function OrganisationCard({ m }: { m: Membership }) {
  const type = typeOf(m);
  const info = accountType(type);
  const owner = m.role === 'owner';
  return (
    <Card title={m.organisation_name} description={`${info?.label ?? ''} · ${roleLabel(m.role)}`} actions={<VerificationBadge status={m.verification_status} />}>
      <div className="flex flex-wrap gap-2">
        {owner && m.verification_status !== 'verified' ? (
          <ButtonLink href="/get-verified" variant="primary">
            {m.verification_status === 'pending' ? 'See your check' : 'Get verified'}
          </ButtonLink>
        ) : null}
        {owner || m.role === 'manager' ? <ButtonLink href={`/account/team?org=${m.organisation_id}`}>Team</ButtonLink> : null}
        <ButtonLink href={SIDE_HOME[type]} variant="quiet">
          {info?.label ?? 'Side'} home
        </ButtonLink>
      </div>
    </Card>
  );
}

// Invitations from organisations; accepting makes the membership active (ADR 0007).
function Invitations() {
  const { csrf, reload } = useAccount();
  const [list, setList] = useState<Invitation[] | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [answered, setAnswered] = useState<string | null>(null);

  const apply = useCallback((res: ApiResult<{ data: Invitation[] }>) => {
    if (!res.ok) return setProblem(res.problem);
    setList(res.data.data);
  }, []);
  const load = () => fetchInvitations().then(apply);

  useEffect(() => {
    void fetchInvitations().then(apply);
  }, [apply]);

  async function answer(inv: Invitation, accept: boolean) {
    setBusy(inv.membership_id);
    setProblem(null);
    const res = await api('POST', `me/invitations/${inv.membership_id}/${accept ? 'accept' : 'decline'}`, {}, csrf);
    setBusy(null);
    if (!res.ok) return setProblem(res.problem);
    setAnswered(accept ? `You joined ${inv.organisation_name} as ${roleLabel(inv.role).toLowerCase()}.` : `You declined the invitation from ${inv.organisation_name}.`);
    await load();
    if (accept) await reload();
  }

  if (list === null && problem === null) return null;
  if (list !== null && list.length === 0 && answered === null) return null;
  return (
    <Card title="Invitations">
      {problem === null ? null : <Alert>{summary(problem)}</Alert>}
      {answered === null ? null : <Alert tone="success">{answered}</Alert>}
      <ul className="flex flex-col gap-3">
        {(list ?? []).map((inv) => (
          <li key={inv.membership_id} className="flex flex-col gap-3 rounded-control border border-line p-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-sm">
              <p className="font-semibold">{inv.organisation_name}</p>
              <p className="text-ink-muted">
                {roleLabel(inv.role)}
                {inv.spend_limit === null ? '' : `, spend limit ${rwf(inv.spend_limit)}`} · invited {kigaliTime(inv.invited_at)}
              </p>
            </div>
            <div className="flex gap-2">
              <Button busy={busy === inv.membership_id} onClick={() => void answer(inv, true)}>
                Accept
              </Button>
              <Button variant="secondary" disabled={busy !== null} onClick={() => void answer(inv, false)}>
                Decline
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
