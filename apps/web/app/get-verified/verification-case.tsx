'use client';

import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { SideIcon } from '../../components/site/side-icon';
import { Alert, Badge, Button, Field, type Tone } from '../../components/ui';
import type { AccountType } from '../../lib/account-types';
import { api, fieldMessage, type Problem, summary } from '../../lib/api';
import { value } from '../../lib/form-data';
import {
  ACCEPTED_FILES,
  CASE_EVENT_TEXT,
  type CaseView,
  type DocType,
  type DocumentView,
  itemLabel,
  kigaliTime,
  type OrganisationView,
  REQUIRED,
  sendDocument,
} from '../../lib/verification';

// How often the page asks again while a file is being checked (the checker runs every 2 seconds).
const CHECK_POLL_MS = 3000;

type Loaded = { view: OrganisationView; etag: string | null; kase: CaseView | null } | { problem: Problem };

// The organisation (its status and latest case) and that case, as its owner sees them.
async function fetchCase(org: string): Promise<Loaded> {
  const o = await api<OrganisationView>('GET', `organisations/${org}`, undefined, undefined, org);
  if (!o.ok) return { problem: o.problem };
  if (o.data.verification_case === null) return { view: o.data, etag: o.etag, kase: null };
  const c = await api<CaseView>('GET', `verification-cases/${o.data.verification_case.id}`, undefined, undefined, org);
  return c.ok ? { view: o.data, etag: o.etag, kase: c.data } : { problem: c.problem };
}

// The owner's side of a verification case (FR-PLT-07, FR-PLT-08; ADR 0008): start the check, send each
// required item, follow the checks on each file, answer a request for more information, and see the
// history. The organisation's status badge follows `onStatus`.
export function VerificationCase({
  org,
  type,
  csrf,
  onStatus,
}: {
  org: string;
  type: Exclude<AccountType, 'shopper'>;
  csrf: string | undefined;
  onStatus: (status: OrganisationView['verification_status']) => void;
}) {
  const [view, setView] = useState<OrganisationView | null>(null);
  const [kase, setKase] = useState<CaseView | null>(null);
  const [etag, setEtag] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);

  const apply = useCallback(
    (got: Loaded) => {
      if ('problem' in got) return setProblem(got.problem);
      setView(got.view);
      setEtag(got.etag);
      setKase(got.kase);
      onStatus(got.view.verification_status);
    },
    [onStatus],
  );
  const load = useCallback(() => fetchCase(org).then(apply), [org, apply]);

  useEffect(() => {
    void fetchCase(org).then(apply);
  }, [org, apply]);

  // While a file is quarantined the platform is checking it; ask again until it has a result.
  const checking = kase?.documents.some((d) => d.scan_status === 'quarantined') === true;
  useEffect(() => {
    if (!checking) return;
    const t = setInterval(() => void load(), CHECK_POLL_MS);
    return () => clearInterval(t);
  }, [checking, load]);

  async function start() {
    setBusy(true);
    setProblem(null);
    const res = await api<CaseView>('POST', `organisations/${org}/verification-cases`, {}, csrf, org);
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    await load();
  }

  async function resubmit() {
    if (kase === null) return;
    setBusy(true);
    setProblem(null);
    const res = await api<CaseView>('POST', `verification-cases/${kase.id}/resubmit`, undefined, csrf, org);
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    await load();
  }

  if (view === null) return problem === null ? <p className="text-sm text-ink-muted">Loading your verification…</p> : <Alert>{summary(problem)}</Alert>;

  const open = kase !== null && (kase.status === 'pending' || kase.status === 'needs_info');
  return (
    <div className="flex flex-col gap-4">
      {problem === null ? null : <Alert>{summary(problem)}</Alert>}
      {view.verification_status === 'suspended' ? (
        <Alert tone="danger" title={view.suspended_at === null ? 'Suspended' : `Suspended since ${kigaliTime(view.suspended_at)}`}>
          {view.suspension_reason ?? 'Contact support to find out why.'}
        </Alert>
      ) : null}
      {kase?.status === 'needs_info' ? (
        <Alert tone="warning" title="The officer needs more from you">
          <p>{kase.decision_reason}</p>
          <p className="mt-1">Send what is asked for below, then send your case back for checking.</p>
        </Alert>
      ) : null}
      {kase?.status === 'rejected' && view.verification_status === 'rejected' ? (
        <Alert tone="danger" title="Your last check was not accepted">
          {kase.decision_reason}
        </Alert>
      ) : null}

      {open ? (
        <Items kase={kase} type={type} org={org} csrf={csrf} location={view} etag={etag} onChange={load} />
      ) : view.verification_status === 'unverified' || view.verification_status === 'rejected' ? (
        <div className="flex flex-col gap-3">
          <ItemList type={type} />
          <p className="text-sm">Start your check, then send each item. A verification officer decides once everything is in.</p>
          <div>
            <Button variant="primary" busy={busy} onClick={() => void start()}>
              {view.verification_status === 'rejected' ? 'Start a new check' : 'Start verification'}
            </Button>
          </div>
        </div>
      ) : null}

      {kase?.status === 'needs_info' ? (
        <div>
          <Button variant="primary" busy={busy} onClick={() => void resubmit()}>
            Send back for checking
          </Button>
        </div>
      ) : null}

      {kase === null || kase.events.length === 0 ? null : (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">History</h3>
          <ol className="flex flex-col gap-1 text-sm">
            {kase.events.map((e, i) => (
              <li key={`${e.occurred_at}-${i}`}>
                <span className="text-ink-muted">{kigaliTime(e.occurred_at)}</span> · {CASE_EVENT_TEXT[e.action]}
                {e.reason === null ? null : <span>: {e.reason}</span>}
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

// Before a case is open: what the owner will need.
function ItemList({ type }: { type: Exclude<AccountType, 'shopper'> }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">What we need from you</h3>
      <ul className="flex flex-col gap-2 text-sm">
        {REQUIRED[type].map((item) => (
          <li key={item} className="flex items-center gap-2 rounded-control border border-line p-3">
            <SideIcon type="shield" className="size-5 shrink-0 text-primary" />
            {itemLabel(item, type)}
          </li>
        ))}
      </ul>
    </div>
  );
}

// Where one required item stands, from the case's documents and its `missing` list.
function standing(item: string, kase: CaseView): { tone: Tone; text: string; latest: DocumentView | undefined } {
  const docs = kase.documents.filter((d) => d.doc_type === item);
  const latest = docs.at(-1);
  if (!kase.missing.includes(item)) return { tone: 'success', text: item === 'shop_location' ? 'Saved' : 'Checked', latest };
  if (latest?.scan_status === 'quarantined') return { tone: 'warning', text: 'Being checked', latest };
  if (latest?.scan_status === 'refused') return { tone: 'danger', text: 'Not accepted', latest };
  return { tone: 'neutral', text: item === 'shop_location' ? 'Not saved yet' : 'Not sent yet', latest };
}

function Items({
  kase,
  type,
  org,
  csrf,
  location,
  etag,
  onChange,
}: {
  kase: CaseView;
  type: Exclude<AccountType, 'shopper'>;
  org: string;
  csrf: string | undefined;
  location: OrganisationView;
  etag: string | null;
  onChange: () => Promise<void>;
}) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">Your items</h3>
      <ul className="flex flex-col gap-3">
        {REQUIRED[type].map((item) => {
          const s = standing(item, kase);
          const label = itemLabel(item, type);
          return (
            <li key={item} className="flex flex-col gap-3 rounded-control border border-line p-3" aria-label={label}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-semibold">{label}</span>
                <Badge tone={s.tone}>{s.text}</Badge>
              </div>
              {s.text === 'Not accepted' && s.latest?.scan_detail !== null ? <p className="text-sm text-danger">{s.latest?.scan_detail} Send another file.</p> : null}
              {item === 'shop_location' ? (
                <Location org={org} csrf={csrf} etag={etag} district={location.district} sector={location.sector} onSaved={onChange} />
              ) : s.text === 'Not sent yet' || s.text === 'Not accepted' ? (
                <Upload caseId={kase.id} docType={item} label={label} org={org} csrf={csrf} onSent={onChange} />
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Upload({ caseId, docType, label, org, csrf, onSent }: { caseId: string; docType: DocType; label: string; org: string; csrf: string | undefined; onSent: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const id = `file-${docType}`;

  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const file = new FormData(e.currentTarget).get('file');
    if (!(file instanceof File) || file.size === 0) {
      return setProblem({ status: 0, code: 'validation_failed', detail: 'Choose a file first.', errors: [], retryAfterSeconds: null });
    }
    setBusy(true);
    setProblem(null);
    const res = await sendDocument(file, caseId, docType, org, csrf);
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    await onSent();
  }

  return (
    <form method="post" onSubmit={(e) => void send(e)} className="flex flex-col gap-2 sm:flex-row sm:items-end" noValidate>
      <div className="flex grow flex-col gap-1.5">
        <label htmlFor={id} className="text-sm text-ink-muted">
          {label}: choose a file (PDF, JPEG or PNG)
        </label>
        <input id={id} name="file" type="file" accept={ACCEPTED_FILES} className="min-h-11 text-sm file:mr-3 file:min-h-11 file:rounded-control file:border file:border-line-strong file:bg-surface file:px-3 file:font-semibold" />
        {problem === null ? null : (
          <p role="alert" className="text-sm font-medium text-danger">
            {summary(problem)}
          </p>
        )}
      </div>
      <Button type="submit" variant="secondary" busy={busy}>
        Send
      </Button>
    </form>
  );
}

// The shop's district and sector are on the organisation profile (PATCH /organisations/{id}).
function Location({ org, csrf, etag, district, sector, onSaved }: { org: string; csrf: string | undefined; etag: string | null; district: string | null; sector: string | null; onSaved: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setProblem(null);
    const res = await api('PATCH', `organisations/${org}`, { district: value(f, 'district').trim() || null, sector: value(f, 'sector').trim() || null }, csrf, org, etag ?? undefined);
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    await onSaved();
  }

  return (
    <form method="post" onSubmit={(e) => void save(e)} className="flex flex-col gap-3" noValidate>
      {problem === null || problem.errors.length > 0 ? null : (
        <p role="alert" className="text-sm font-medium text-danger">
          {summary(problem)}
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="district" label="District" defaultValue={district ?? ''} autoComplete="address-level2" error={fieldMessage(problem, 'district')} />
        <Field id="sector" label="Sector" defaultValue={sector ?? ''} autoComplete="address-level3" error={fieldMessage(problem, 'sector')} />
      </div>
      <div>
        <Button type="submit" variant="secondary" busy={busy}>
          Save location
        </Button>
      </div>
    </form>
  );
}
