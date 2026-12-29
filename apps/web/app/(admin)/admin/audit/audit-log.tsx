'use client';

import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, type Column, EmptyState, Field, PageHeader, RecordList } from '../../../../components/ui';
import { api, type ApiResult, fieldMessage, summary, type Problem } from '../../../../lib/api';
import { value } from '../../../../lib/form-data';
import { useMe } from '../../../../lib/use-me';
import { kigaliTime } from '../../../../lib/verification';

interface AuditRow {
  id: string;
  occurred_at: string;
  actor_user_id: string | null;
  actor_org_id: string | null;
  action: string;
  subject_type: string;
  subject_id: string | null;
  details: Record<string, unknown>;
}

interface Integrity {
  intact: boolean;
  first_broken_id: string | null;
  rows_checked: number;
  checked_at: string;
}

interface AuditPage {
  data: AuditRow[];
  page: { next_cursor: string | null; has_more: boolean };
}

const fetchIntegrity = () => api<Integrity>('GET', 'staff/audit-log/integrity');
const fetchRows = (q: string, after: string | null) => api<AuditPage>('GET', `staff/audit-log?limit=25${q}${after === null ? '' : `&cursor=${encodeURIComponent(after)}`}`);

const FILTERS = ['action', 'subject_type', 'subject_id', 'actor_user_id'] as const;

// The first instant of a Kigali day (UTC+2, no daylight saving), in UTC as the API wants it.
const kigaliDayStart = (day: string, plusDays = 0) => new Date(Date.parse(`${day}T00:00:00+02:00`) + plusDays * 86_400_000).toISOString();

// FR-PLT-45, NFR-SEC-06: admins search the audit log and check that its hash chain is intact. Reading the
// log changes nothing; the API serves it to admins only.
export function AuditLog() {
  const { me, problem: meProblem } = useMe('/admin/audit');
  if (meProblem !== null) return <Alert>{summary(meProblem)}</Alert>;
  if (me === null) return <p className="text-sm text-ink-muted">Loading your account…</p>;
  if (!me.staff_roles.includes('admin')) {
    return (
      <Alert tone="info" title="For admins">
        The audit log is for admins.
      </Alert>
    );
  }
  return (
    <>
      <PageHeader title="Audit log" description="Every privileged action, kept for 24 months. Rows cannot be changed or deleted." />
      <IntegrityCheck />
      <Search />
    </>
  );
}

function IntegrityCheck() {
  const [result, setResult] = useState<Integrity | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);

  const apply = useCallback((res: ApiResult<Integrity>) => {
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    setResult(res.data);
  }, []);
  const check = () => {
    setBusy(true);
    setProblem(null);
    return fetchIntegrity().then(apply);
  };

  useEffect(() => {
    void fetchIntegrity().then(apply);
  }, [apply]);

  return (
    <Card
      title="Tamper check"
      description="Each row carries a hash of the row before it. The check recomputes the whole chain."
      actions={result === null ? null : result.intact ? <Badge tone="success">Intact</Badge> : <Badge tone="danger">Broken</Badge>}
    >
      {problem === null ? null : <Alert>{summary(problem)}</Alert>}
      {result === null ? null : result.intact ? (
        <p className="text-sm">
          All {result.rows_checked.toLocaleString('en-US')} rows match, checked {kigaliTime(result.checked_at)}.
        </p>
      ) : (
        <Alert title="The chain is broken">
          Row {result.first_broken_id} does not match the rows before it, so it or an earlier row was changed outside the application. Report this to the security lead now.
        </Alert>
      )}
      <div>
        <Button variant="secondary" busy={busy} onClick={() => void check()}>
          Check again
        </Button>
      </div>
    </Card>
  );
}

function Search() {
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);

  const apply = useCallback((after: string | null, res: ApiResult<AuditPage>) => {
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    setRows((prev) => (after === null ? res.data.data : [...(prev ?? []), ...res.data.data]));
    setCursor(res.data.page.next_cursor);
  }, []);
  const fetchPage = (q: string, after: string | null) => {
    setBusy(true);
    setProblem(null);
    return fetchRows(q, after).then((res) => apply(after, res));
  };

  useEffect(() => {
    void fetchRows('', null).then((res) => apply(null, res));
  }, [apply]);

  function search(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const params = new URLSearchParams();
    for (const name of FILTERS) {
      const v = value(f, name).trim();
      if (v !== '') params.set(name, v);
    }
    const from = value(f, 'from');
    const to = value(f, 'to');
    if (from !== '') params.set('occurred_from', kigaliDayStart(from));
    if (to !== '') params.set('occurred_to', kigaliDayStart(to, 1));
    const q = params.size === 0 ? '' : `&${params.toString()}`;
    setQuery(q);
    void fetchPage(q, null);
  }

  const columns: Column<AuditRow>[] = [
    { key: 'when', label: 'When (Kigali)', cell: (r) => kigaliTime(r.occurred_at) },
    { key: 'action', label: 'Action', cell: (r) => <code className="font-mono text-sm break-all">{r.action}</code> },
    { key: 'subject', label: 'Subject', cell: (r) => <Id label={r.subject_type} id={r.subject_id} /> },
    { key: 'actor', label: 'By', cell: (r) => (r.actor_user_id === null ? 'The system' : <Id label="person" id={r.actor_user_id} />) },
    {
      key: 'details',
      label: 'Details',
      cell: (r) => (
        <details>
          <summary className="cursor-pointer text-sm font-semibold">Row {r.id}</summary>
          <pre className="mt-1 max-w-xs overflow-x-auto rounded-control bg-muted p-2 font-mono text-xs whitespace-pre-wrap break-all">{JSON.stringify(r.details, null, 2)}</pre>
        </details>
      ),
    },
  ];

  return (
    <Card title="Search">
      <form method="post" onSubmit={search} noValidate className="flex flex-col gap-4">
        {problem === null || problem.errors.length > 0 ? null : <Alert>{summary(problem)}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="action" label="Action" hint="For example organisation.suspended" autoComplete="off" />
          <Field id="subject_type" label="Subject type" hint="For example organisation, user, verification_case" autoComplete="off" />
          <Field id="subject_id" label="Subject ID" autoComplete="off" error={fieldMessage(problem, 'subject_id')} />
          <Field id="actor_user_id" label="Done by (person's ID)" autoComplete="off" error={fieldMessage(problem, 'actor_user_id')} />
          <Field id="from" label="From (Kigali date)" type="date" error={fieldMessage(problem, 'occurred_from')} />
          <Field id="to" label="To (Kigali date, included)" type="date" error={fieldMessage(problem, 'occurred_to')} />
        </div>
        <div>
          <Button busy={busy && rows === null} type="submit">
            Search
          </Button>
        </div>
      </form>
      {rows === null ? null : rows.length === 0 ? (
        <EmptyState title="No rows match">Try fewer filters or a wider date range.</EmptyState>
      ) : (
        <>
          <RecordList caption="Audit log rows, newest first" columns={columns} rows={rows} rowKey={(r) => r.id} />
          {cursor === null ? null : (
            <div>
              <Button variant="secondary" busy={busy} onClick={() => void fetchPage(query, cursor)}>
                Show older rows
              </Button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function Id({ label, id }: { label: string; id: string | null }) {
  return (
    <span className="text-sm">
      {label}
      {id === null ? null : <span className="block font-mono text-xs break-all text-ink-muted">{id}</span>}
    </span>
  );
}
