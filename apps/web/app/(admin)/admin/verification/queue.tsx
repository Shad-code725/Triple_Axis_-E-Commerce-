'use client';

import Link from 'next/link';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, EmptyState, PageHeader, RadioCard, RecordList, TextArea } from '../../../../components/ui';
import { api, type ApiResult, fieldMessage, type Problem, summary } from '../../../../lib/api';
import { value } from '../../../../lib/form-data';
import { type Me, typeOf } from '../../../../lib/me';
import { useMe } from '../../../../lib/use-me';
import { accountType } from '../../../../lib/account-types';
import { CASE_EVENT_TEXT, type DocumentView, duration, itemLabel, kigaliTime, type QueueCase, REQUIRED } from '../../../../lib/verification';

interface QueuePage {
  data: QueueCase[];
  page: { next_cursor: string | null; has_more: boolean };
}

const fetchQueue = (cursor: string | null) =>
  api<QueuePage>('GET', `staff/verification-cases?limit=20${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`);

type Decision = 'approved' | 'needs_info' | 'rejected';

const typeOfCase = (c: QueueCase) => typeOf(c.organisation);
const typeLabel = (c: QueueCase) => accountType(typeOfCase(c))?.label ?? c.organisation.kind;

// The verification officer's queue (FR-PLT-43, TC-PLT-43): cases waiting for an officer, the one due
// soonest first, with how long each has waited and how long is left; late cases are flagged. Opening a case
// shows its documents and the decision (FR-PLT-07, TC-PLT-07).
export function Queue() {
  const { me, problem: meProblem } = useMe('/admin/verification');
  const [cases, setCases] = useState<QueueCase[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const apply = useCallback((cursor: string | null, res: ApiResult<QueuePage>) => {
    setLoaded(true);
    if (!res.ok) return setProblem(res.problem);
    setCases((prev) => (cursor === null ? res.data.data : [...prev, ...res.data.data]));
    setNext(res.data.page.next_cursor);
  }, []);
  const load = (cursor: string | null) => fetchQueue(cursor).then((res) => apply(cursor, res));

  useEffect(() => {
    if (me !== null) void fetchQueue(null).then((res) => apply(null, res));
  }, [me, apply]);

  if (meProblem !== null) return <Alert>{summary(meProblem)}</Alert>;
  if (me === null || !loaded) return <p className="text-sm text-ink-muted">Loading the queue…</p>;
  if (problem?.status === 403) {
    return (
      <Alert tone="info" title="For verification officers">
        The verification queue is for verification officers. Ask an admin if you should have this role.
      </Alert>
    );
  }

  const open = cases.find((c) => c.id === openId);
  if (open !== undefined) {
    return (
      <CaseScreen
        me={me}
        kase={open}
        onBack={() => setOpenId(null)}
        onDecided={(text) => {
          setCases((prev) => prev.filter((c) => c.id !== open.id));
          setOpenId(null);
          setNotice(text);
        }}
      />
    );
  }

  const overdue = cases.filter((c) => c.overdue).length;
  return (
    <>
      <PageHeader title="Verification queue" description="Cases waiting for an officer, the one due soonest first." />
      {notice === null ? null : <Alert tone="success">{notice}</Alert>}
      {problem === null ? null : <Alert>{summary(problem)}</Alert>}
      {cases.length === 0 ? (
        <EmptyState title="No cases waiting">When a business sends its check, it appears here.</EmptyState>
      ) : (
        <Card title={`${cases.length}${next === null ? '' : '+'} waiting`} description={overdue > 0 ? `${overdue} past the time to decide` : 'None past the time to decide'}>
          <RecordList
            caption="Cases waiting for an officer"
            rowKey={(c) => c.id}
            rows={cases}
            columns={[
              { key: 'org', label: 'Organisation', cell: (c) => <span className="font-semibold">{c.organisation.legal_name}</span> },
              { key: 'type', label: 'Account', cell: (c) => `${typeLabel(c)}, ${c.level} check` },
              { key: 'age', label: 'Waiting', cell: (c) => duration(c.age_seconds) },
              {
                key: 'left',
                label: 'Time left',
                cell: (c) => (c.overdue ? <Badge tone="danger">Overdue by {duration(c.time_left_seconds)}</Badge> : <span>{duration(c.time_left_seconds)}</span>),
              },
              { key: 'missing', label: 'Missing', cell: (c) => (c.missing.length === 0 ? 'Nothing' : `${c.missing.length} item${c.missing.length === 1 ? '' : 's'}`) },
              {
                key: 'open',
                label: 'Case',
                cell: (c) => (
                  <Button variant="secondary" onClick={() => setOpenId(c.id)} aria-label={`Open the case for ${c.organisation.legal_name}`}>
                    Open
                  </Button>
                ),
              },
            ]}
          />
          {next === null ? null : (
            <div>
              <Button variant="secondary" onClick={() => void load(next)}>
                Show more cases
              </Button>
            </div>
          )}
        </Card>
      )}
    </>
  );
}

const SCAN_TEXT: Record<DocumentView['scan_status'], string> = { quarantined: 'Being checked', clean: 'Passed the checks', refused: 'Refused by the checks' };
const SCAN_TONE = { quarantined: 'warning', clean: 'success', refused: 'danger' } as const;

function CaseScreen({ me, kase, onBack, onDecided }: { me: Me; kase: QueueCase; onBack: () => void; onDecided: (notice: string) => void }) {
  const type = typeOfCase(kase);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [local, setLocal] = useState<string | undefined>();
  const complete = kase.missing.length === 0;
  const required = type === 'shopper' ? [] : REQUIRED[type];

  async function decide(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const reason = value(new FormData(e.currentTarget), 'reason').trim();
    setProblem(null);
    if (decision === null) return setLocal('Choose a decision.');
    setLocal(undefined);
    setBusy(true);
    const res = await api('POST', `staff/verification-cases/${kase.id}/decision`, { decision, ...(reason === '' ? {} : { reason }) }, me.csrf_token ?? undefined);
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    const done: Record<Decision, string> = {
      approved: `${kase.organisation.legal_name} is verified.`,
      needs_info: `${kase.organisation.legal_name} has been asked for more information.`,
      rejected: `The case for ${kase.organisation.legal_name} is rejected.`,
    };
    onDecided(done[decision]);
  }

  return (
    <>
      <div>
        <Button variant="quiet" onClick={onBack}>
          ← Back to the queue
        </Button>
      </div>
      <PageHeader
        title={kase.organisation.legal_name}
        description={`${typeLabel(kase)} account, ${kase.level} check`}
        actions={kase.overdue ? <Badge tone="danger">Overdue by {duration(kase.time_left_seconds)}</Badge> : <Badge tone="warning">{duration(kase.time_left_seconds)} left</Badge>}
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-4">
          <Card title="Case">
            <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3 gap-y-2 text-sm">
              <dt className="text-ink-muted">Sent</dt>
              <dd>{kigaliTime(kase.submitted_at)}</dd>
              <dt className="text-ink-muted">Waiting</dt>
              <dd>{duration(kase.age_seconds)}</dd>
              <dt className="text-ink-muted">Decide by</dt>
              <dd>{kigaliTime(kase.due_at)}</dd>
              <dt className="text-ink-muted">Organisation ID</dt>
              <dd className="break-all font-mono text-xs">{kase.organisation.id}</dd>
            </dl>
            {me.staff_roles.includes('admin') ? (
              <div>
                <Link href={`/admin/suspension?organisation=${kase.organisation.id}`} className="text-sm font-semibold text-primary underline">
                  Suspend this organisation
                </Link>
              </div>
            ) : null}
          </Card>
          <Card title="Required items">
            <ul className="flex flex-col gap-2 text-sm">
              {required.map((item) => (
                <li key={item} className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line p-3">
                  <span>{itemLabel(item, type)}</span>
                  {kase.missing.includes(item) ? <Badge tone="neutral">Missing</Badge> : <Badge tone="success">In</Badge>}
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Documents" description="Each file you open is recorded in the audit log.">
            {kase.documents.length === 0 ? (
              <p className="text-sm text-ink-muted">No documents sent yet.</p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {kase.documents.map((d) => (
                  <li key={d.id} className="flex flex-col gap-1 rounded-control border border-line p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">{itemLabel(d.doc_type, type)}</span>
                      <Badge tone={SCAN_TONE[d.scan_status]}>{SCAN_TEXT[d.scan_status]}</Badge>
                    </div>
                    <span className="text-ink-muted">Sent {kigaliTime(d.uploaded_at)}{d.expires_on === null ? '' : `, valid until ${d.expires_on}`}</span>
                    {d.scan_detail === null ? null : <span className="text-danger">{d.scan_detail}</span>}
                    {d.scan_status === 'clean' ? (
                      <a href={`/api/v1/staff/documents/${d.id}/file`} target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center font-semibold text-primary underline">
                        Open {itemLabel(d.doc_type, type).toLowerCase()} (new tab)
                      </a>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {kase.events.length === 0 ? null : (
            <Card title="History">
              <ol className="flex flex-col gap-1 text-sm">
                {kase.events.map((e, i) => (
                  <li key={`${e.occurred_at}-${i}`}>
                    <span className="text-ink-muted">{kigaliTime(e.occurred_at)}</span> · {CASE_EVENT_TEXT[e.action]}
                    {e.reason === null ? null : <span>: {e.reason}</span>}
                  </li>
                ))}
              </ol>
            </Card>
          )}
        </div>
        <Card title="Decision">
          <form method="post" onSubmit={(e) => void decide(e)} className="flex flex-col gap-4" noValidate>
            {problem === null || fieldMessage(problem, 'reason') !== undefined ? null : <Alert>{summary(problem)}</Alert>}
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-semibold">What do you decide?</legend>
              <RadioCard
                name="decision"
                value="approved"
                label="Approve"
                hint={complete ? 'Every required item is in and has passed the checks.' : 'Not possible until every required item is in.'}
                disabled={!complete}
                checked={decision === 'approved'}
                onChange={() => setDecision('approved')}
              />
              <RadioCard name="decision" value="needs_info" label="Ask for more information" hint="The case goes back to the owner with your reason." checked={decision === 'needs_info'} onChange={() => setDecision('needs_info')} />
              <RadioCard name="decision" value="rejected" label="Reject" hint="The owner sees your reason and can start a new check." checked={decision === 'rejected'} onChange={() => setDecision('rejected')} />
              {local === undefined ? null : (
                <p role="alert" className="text-sm font-medium text-danger">
                  {local}
                </p>
              )}
            </fieldset>
            <TextArea
              id="reason"
              label="Reason"
              hint="Required to reject or ask for more. The owner reads it, so say what is wrong and what to send."
              maxLength={2000}
              error={fieldMessage(problem, 'reason')}
            />
            <Button type="submit" variant={decision === 'rejected' ? 'danger' : 'primary'} busy={busy}>
              Record the decision
            </Button>
          </form>
        </Card>
      </div>
    </>
  );
}
