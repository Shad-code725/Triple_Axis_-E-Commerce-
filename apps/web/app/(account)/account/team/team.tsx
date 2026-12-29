'use client';

import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { useAccount } from '../../../../components/site/account-shell';
import { Alert, Badge, Button, ButtonLink, Card, type Column, EmptyState, Field, PageHeader, RecordList, Select } from '../../../../components/ui';
import { accountType } from '../../../../lib/account-types';
import { api, type ApiResult, fieldMessage, summary, type Problem } from '../../../../lib/api';
import { contactOf } from '../../../../lib/contact';
import { value } from '../../../../lib/form-data';
import { type Membership, typeOf } from '../../../../lib/me';
import { type Role, ROLE_LABEL, roleLabel, rolesFor, rwf } from '../../../../lib/roles';
import { kigaliTime } from '../../../../lib/verification';

interface Member {
  membership_id: string;
  user_id: string;
  full_name: string;
  role: Role;
  spend_limit: number | null;
  status: 'invited' | 'active';
  created_at: string;
  etag: string;
}

const fetchMembers = (org: string) => api<{ data: Member[] }>('GET', `organisations/${org}/members?limit=100`, undefined, undefined, org);

// FR-PLT-04, FR-B2B-11, ADR 0007: an organisation's people and their roles. Owners and managers see the
// list; only an owner invites, changes a role or spend limit, or removes someone. The organisation keeps at
// least one owner.
export function Team({ org }: { org: string | null }) {
  const { me } = useAccount();
  const managed = me.memberships.filter((m) => m.role === 'owner' || m.role === 'manager');
  const m = managed.find((x) => x.organisation_id === org) ?? (org === null && managed.length === 1 ? managed[0] : undefined);
  if (m === undefined) {
    return (
      <>
        <PageHeader title="Team" />
        {managed.length === 0 ? (
          <EmptyState title="No team to manage" action={<ButtonLink href="/account">Back to your account</ButtonLink>}>
            Owners and managers of an organisation see its team here.
          </EmptyState>
        ) : (
          <Card title="Choose an organisation">
            <ul className="flex flex-col gap-2">
              {managed.map((x) => (
                <li key={x.organisation_id}>
                  <ButtonLink href={`/account/team?org=${x.organisation_id}`}>{x.organisation_name}</ButtonLink>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </>
    );
  }
  return <TeamOf m={m} />;
}

function TeamOf({ m }: { m: Membership }) {
  const { me, csrf } = useAccount();
  const owner = m.role === 'owner';
  const org = m.organisation_id;
  const roles = rolesFor(m);
  const [members, setMembers] = useState<Member[] | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  const apply = useCallback((res: ApiResult<{ data: Member[] }>) => {
    if (!res.ok) return setProblem(res.problem);
    setMembers(res.data.data);
  }, []);
  const load = () => fetchMembers(org).then(apply);

  useEffect(() => {
    void fetchMembers(org).then(apply);
  }, [org, apply]);

  async function remove(x: Member) {
    const leaving = x.status === 'invited' ? `Withdraw the invitation to ${x.full_name}?` : `Remove ${x.full_name} from ${m.organisation_name}?`;
    if (!window.confirm(leaving)) return;
    setProblem(null);
    setNotice(null);
    const res = await api('DELETE', `organisations/${org}/members/${x.membership_id}`, undefined, csrf, org);
    if (!res.ok) return setProblem(res.problem);
    setNotice(x.status === 'invited' ? `The invitation to ${x.full_name} is withdrawn.` : `${x.full_name} is no longer a member.`);
    await load();
  }

  const columns: Column<Member>[] = [
    { key: 'name', label: 'Name', cell: (x) => <span className="font-semibold">{x.full_name}{x.user_id === me.id ? ' (you)' : ''}</span> },
    { key: 'role', label: 'Role', cell: (x) => roleLabel(x.role) },
    { key: 'limit', label: 'Spend limit', cell: (x) => (x.spend_limit === null ? 'None' : rwf(x.spend_limit)) },
    {
      key: 'status',
      label: 'Status',
      cell: (x) => (x.status === 'active' ? <Badge tone="success">Active</Badge> : <Badge tone="warning">Invited {kigaliTime(x.created_at)}</Badge>),
    },
    ...(owner
      ? [
          {
            key: 'actions',
            label: 'Actions',
            cell: (x: Member) => (
              <div className="flex flex-wrap gap-1">
                <Button variant="secondary" onClick={() => setEditing(editing === x.membership_id ? null : x.membership_id)}>
                  Change
                </Button>
                <Button variant="quiet" onClick={() => void remove(x)}>
                  {x.status === 'invited' ? 'Withdraw' : 'Remove'}
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ];

  const editingMember = members?.find((x) => x.membership_id === editing);
  return (
    <>
      <PageHeader title={`${m.organisation_name} team`} description={`${accountType(typeOf(m))?.label ?? ''} account · you are ${roleLabel(m.role).toLowerCase()}`} />
      {problem === null ? null : <Alert>{summary(problem)}</Alert>}
      {notice === null ? null : <Alert tone="success">{notice}</Alert>}
      {owner ? (
        <Invite
          org={org}
          roles={roles}
          csrf={csrf}
          onDone={async (text) => {
            setNotice(text);
            await load();
          }}
        />
      ) : (
        <Alert tone="info">Only an owner can invite people or change their roles.</Alert>
      )}
      {members === null ? (
        <p className="text-sm text-ink-muted">Loading the team…</p>
      ) : (
        <Card title="People">
          <RecordList caption={`People at ${m.organisation_name}`} columns={columns} rows={members} rowKey={(x) => x.membership_id} />
        </Card>
      )}
      {owner && editingMember !== undefined ? (
        <ChangeMember
          key={editingMember.etag}
          org={org}
          member={editingMember}
          roles={roles}
          csrf={csrf}
          onCancel={() => setEditing(null)}
          onDone={async (text) => {
            setEditing(null);
            setNotice(text);
            await load();
          }}
        />
      ) : null}
    </>
  );
}

function spendLimitOf(raw: string): number | null | 'bad' {
  const t = raw.replace(/[\s,]/g, '');
  if (t === '') return null;
  return /^\d{1,15}$/.test(t) ? Number(t) : 'bad';
}

function RoleOptions({ roles }: { roles: Role[] }) {
  return (
    <>
      {roles.map((r) => (
        <option key={r} value={r}>
          {ROLE_LABEL[r]}
        </option>
      ))}
    </>
  );
}

// Invites an existing account by its mobile number or email; it stays an invitation until accepted.
function Invite({ org, roles, csrf, onDone }: { org: string; roles: Role[]; csrf: string | undefined; onDone: (text: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [local, setLocal] = useState<{ contact?: string; spend_limit?: string }>({});

  async function invite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const contact = contactOf(value(f, 'contact'));
    const limit = spendLimitOf(value(f, 'spend_limit'));
    const errors = {
      ...(contact === null ? { contact: 'Enter their mobile number or email.' } : {}),
      ...(limit === 'bad' ? { spend_limit: 'Enter whole Rwandan francs, digits only, or leave it empty for no limit.' } : {}),
    };
    setLocal(errors);
    setProblem(null);
    if (contact === null || limit === 'bad') return;
    setBusy(true);
    const role = value(f, 'role');
    const res = await api('POST', `organisations/${org}/members`, { ...contact, role, ...(limit === null ? {} : { spend_limit: limit }) }, csrf, org);
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    form.reset();
    await onDone(`Invitation sent. They join as ${roleLabel(role).toLowerCase()} once they accept it from their account.`);
  }

  const contactError = local.contact ?? fieldMessage(problem, 'phone') ?? fieldMessage(problem, 'email');
  return (
    <Card title="Invite someone" description="They need a Mercado Atlas account first. They see the invitation when they sign in, and join only if they accept.">
      <form method="post" onSubmit={(e) => void invite(e)} noValidate className="flex flex-col gap-4">
        {problem === null || problem.errors.length > 0 ? null : <Alert>{summary(problem)}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="contact" label="Their mobile number or email" autoComplete="off" error={contactError} />
          <Select id="role" label="Role" error={fieldMessage(problem, 'role')} defaultValue={roles.find((r) => r !== 'owner')}>
            <RoleOptions roles={roles} />
          </Select>
        </div>
        <Field id="spend_limit" label="Spend limit in RWF (optional)" inputMode="numeric" hint="The most they may spend for the organisation. Leave empty for no limit." error={local.spend_limit ?? fieldMessage(problem, 'spend_limit')} />
        <div>
          <Button busy={busy} type="submit">
            Send invitation
          </Button>
        </div>
      </form>
    </Card>
  );
}

function ChangeMember({ org, member, roles, csrf, onCancel, onDone }: { org: string; member: Member; roles: Role[]; csrf: string | undefined; onCancel: () => void; onDone: (text: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [limitError, setLimitError] = useState<string | undefined>();

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const role = value(f, 'change_role') as Role;
    const limit = spendLimitOf(value(f, 'change_spend_limit'));
    if (limit === 'bad') return setLimitError('Enter whole Rwandan francs, digits only, or leave it empty for no limit.');
    setLimitError(undefined);
    const change = { ...(role === member.role ? {} : { role }), ...(limit === member.spend_limit ? {} : { spend_limit: limit }) };
    if (Object.keys(change).length === 0) return onCancel();
    setBusy(true);
    setProblem(null);
    const res = await api('PATCH', `organisations/${org}/members/${member.membership_id}`, change, csrf, org, member.etag);
    setBusy(false);
    if (!res.ok) return setProblem(res.problem.status === 412 ? { ...res.problem, detail: 'Someone changed this member meanwhile. Close this and try again.' } : res.problem);
    await onDone(`${member.full_name}'s membership is updated.`);
  }

  return (
    <Card title={`Change ${member.full_name}`}>
      <form method="post" onSubmit={(e) => void save(e)} noValidate className="flex flex-col gap-4">
        {problem === null || problem.errors.length > 0 ? null : <Alert>{summary(problem)}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Select id="change_role" label="Role" defaultValue={member.role} error={fieldMessage(problem, 'role')}>
            <RoleOptions roles={roles} />
          </Select>
          <Field
            id="change_spend_limit"
            label="Spend limit in RWF (optional)"
            inputMode="numeric"
            defaultValue={member.spend_limit === null ? '' : String(member.spend_limit)}
            error={limitError ?? fieldMessage(problem, 'spend_limit')}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button busy={busy} type="submit">
            Save
          </Button>
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
