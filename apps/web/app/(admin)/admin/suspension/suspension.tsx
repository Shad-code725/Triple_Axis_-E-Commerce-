'use client';

import { isUuid } from '@mercado-atlas/shared';
import { type FormEvent, useState } from 'react';
import { Alert, Button, Card, Field, PageHeader, RadioCard, TextArea } from '../../../../components/ui';
import { api, fieldMessage, type Problem, summary } from '../../../../lib/api';
import { value } from '../../../../lib/form-data';
import { useMe } from '../../../../lib/use-me';
import { kigaliTime } from '../../../../lib/verification';

type Subject = 'organisation' | 'user';
type Action = 'suspend' | 'restore';

interface SuspensionView {
  id: string;
  status: string;
  suspended_at: string | null;
  suspension_reason: string | null;
}

// FR-PLT-44, TC-PLT-44: suspend or restore with a reason. A suspended person's sessions end and they cannot
// sign in; a suspended organisation is no longer verified, so the verification lock closes what it guards
// (ADR 0008). Both are recorded in the audit log by the API.
export function Suspension({ organisation }: { organisation: string | null }) {
  const { me, problem: meProblem } = useMe(organisation === null ? '/admin/suspension' : `/admin/suspension?organisation=${organisation}`);
  const [subject, setSubject] = useState<Subject>('organisation');
  const [action, setAction] = useState<Action>('suspend');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [idError, setIdError] = useState<string | undefined>();
  const [done, setDone] = useState<{ subject: Subject; action: Action; view: SuspensionView } | null>(null);

  if (meProblem !== null) return <Alert>{summary(meProblem)}</Alert>;
  if (me === null) return <p className="text-sm text-ink-muted">Loading your account…</p>;
  if (!me.staff_roles.includes('admin')) {
    return (
      <Alert tone="info" title="For admins">
        Suspending and restoring is for admins.
      </Alert>
    );
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const id = value(f, 'subject_id').trim();
    setProblem(null);
    setDone(null);
    if (!isUuid(id)) return setIdError(`Enter the ${subject === 'organisation' ? "organisation's" : "person's"} ID: 36 characters, letters, digits and hyphens.`);
    setIdError(undefined);
    setBusy(true);
    const path = subject === 'organisation' ? `staff/organisations/${id}/suspension` : `staff/users/${id}/suspension`;
    const res = await api<SuspensionView>('POST', path, { action, reason: value(f, 'reason') }, me?.csrf_token ?? undefined);
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    setDone({ subject, action, view: res.data });
  }

  const what = subject === 'organisation' ? 'organisation' : 'person';
  return (
    <>
      <PageHeader title="Suspend or restore" description="Every change needs a reason and is recorded in the audit log." />
      {done === null ? null : (
        <Alert tone="success" title={`${done.subject === 'organisation' ? 'Organisation' : 'Person'} ${done.action === 'suspend' ? 'suspended' : 'restored'}`}>
          <p>
            Status now: {done.view.status}
            {done.view.suspended_at === null ? '' : `, since ${kigaliTime(done.view.suspended_at)}`}.
          </p>
          {done.subject === 'user' && done.action === 'suspend' ? <p>Their sessions have ended and they cannot sign in until restored.</p> : null}
        </Alert>
      )}
      <Card>
        <form method="post" onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" noValidate>
          {problem === null || problem.errors.length > 0 ? null : <Alert>{summary(problem)}</Alert>}
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-semibold">Who</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              <RadioCard name="subject" value="organisation" label="An organisation" hint="It stops being verified; its members can still sign in." checked={subject === 'organisation'} onChange={() => setSubject('organisation')} />
              <RadioCard name="subject" value="user" label="A person" hint="Their sessions end and they cannot sign in." checked={subject === 'user'} onChange={() => setSubject('user')} />
            </div>
          </fieldset>
          <Field
            id="subject_id"
            label={subject === 'organisation' ? 'Organisation ID' : 'Person ID'}
            hint={subject === 'organisation' ? 'Shown on the verification case.' : "The ID of the person's account."}
            defaultValue={organisation ?? ''}
            autoComplete="off"
            spellCheck={false}
            error={idError}
          />
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-semibold">What</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              <RadioCard name="action" value="suspend" label="Suspend" hint={`Suspend this ${what}.`} checked={action === 'suspend'} onChange={() => setAction('suspend')} />
              <RadioCard name="action" value="restore" label="Restore" hint={`Restore this ${what} to how it was before.`} checked={action === 'restore'} onChange={() => setAction('restore')} />
            </div>
          </fieldset>
          <TextArea id="reason" label="Reason" hint={subject === 'organisation' ? "Recorded with the change. The organisation's members see it." : 'Recorded with the change.'} maxLength={2000} error={fieldMessage(problem, 'reason')} />
          <div>
            <Button type="submit" variant={action === 'suspend' ? 'danger' : 'primary'} busy={busy}>
              {action === 'suspend' ? `Suspend the ${what}` : `Restore the ${what}`}
            </Button>
          </div>
        </form>
      </Card>
    </>
  );
}
