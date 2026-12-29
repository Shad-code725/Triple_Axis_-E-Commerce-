'use client';

import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { useAccount } from '../../../../components/site/account-shell';
import { Alert, Badge, Button, Card, Checkbox, Field, PageHeader } from '../../../../components/ui';
import { api, type ApiResult, fieldMessage, summary, type Problem } from '../../../../lib/api';
import { value } from '../../../../lib/form-data';
import { PRIVACY_VERSION } from '../../../../lib/privacy-notice';
import { kigaliTime } from '../../../../lib/verification';

interface Consent {
  id: string;
  purpose: string;
  policy_version: string;
  granted: boolean;
  recorded_at: string;
}

const fetchConsents = () => api<{ data: Consent[] }>('GET', 'me/consents?limit=100');

const PURPOSE: Record<string, string> = {
  terms: 'Terms of use',
  privacy: 'Privacy notice',
  marketing_sms: 'Offers by SMS',
  marketing_email: 'Offers by email',
  ai_assistant: "Assistant",
};

export function Profile() {
  return (
    <>
      <PageHeader title="Profile" description="Your name and how we reach you, and what you agreed to." />
      <Details />
      <PhoneCheck />
      <PrivacyChoices />
    </>
  );
}

// PATCH /me with If-Match (ADR 0004, ADR 0007). Keep a mobile number or an email; a new number must be
// confirmed again (migration 11).
function Details() {
  const { me, csrf, etag, reload } = useAccount();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const change: Record<string, string | null> = {};
    const name = value(f, 'full_name').trim();
    const phone = value(f, 'phone').trim();
    const email = value(f, 'email').trim();
    if (name !== me.full_name) change.full_name = name;
    if (phone !== (me.phone === null ? '' : localPhone(me.phone))) change.phone = phone === '' ? null : phone;
    if (email !== (me.email ?? '')) change.email = email === '' ? null : email;
    setProblem(null);
    setSaved(null);
    if (Object.keys(change).length === 0) return setSaved('Nothing to save: no changes.');
    setBusy(true);
    const res = await api('PATCH', 'me', change, csrf, undefined, etag ?? undefined);
    setBusy(false);
    if (!res.ok) {
      if (res.problem.status === 412) await reload();
      return setProblem(res.problem.status === 412 ? { ...res.problem, detail: 'Your profile changed in another tab. We loaded the latest version; make your change again.' } : res.problem);
    }
    setSaved(change.phone === undefined ? 'Saved.' : 'Saved. Confirm your new number below.');
    await reload();
  }

  return (
    <Card title="Your details">
      <form method="post" key={etag ?? ''} onSubmit={(e) => void save(e)} noValidate className="flex flex-col gap-4">
        {problem === null || problem.errors.length > 0 ? null : <Alert>{summary(problem)}</Alert>}
        {problem !== null && problem.errors.length > 0 && !problem.errors.some((x) => ['full_name', 'phone', 'email'].includes(x.field)) ? <Alert>{problem.errors[0]?.message}</Alert> : null}
        {saved === null ? null : <Alert tone="success">{saved}</Alert>}
        <Field id="full_name" label="Full name" autoComplete="name" defaultValue={me.full_name} maxLength={100} error={fieldMessage(problem, 'full_name')} />
        <Field
          id="phone"
          label="Mobile number"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          hint="A Rwandan number, for example 078 123 4567. A new number has to be confirmed by SMS."
          defaultValue={me.phone === null ? '' : localPhone(me.phone)}
          error={fieldMessage(problem, 'phone')}
        />
        <Field id="email" label="Email" type="email" autoComplete="email" defaultValue={me.email ?? ''} hint="Optional if you keep a mobile number." error={fieldMessage(problem, 'email')} />
        <div>
          <Button busy={busy} type="submit">
            Save changes
          </Button>
        </div>
      </form>
    </Card>
  );
}

// FR-PLT-02: confirm the number with a code by SMS.
function PhoneCheck() {
  const { me, reload } = useAccount();
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  if (me.phone === null) return null;
  const phone = me.phone;

  async function send() {
    setProblem(null);
    setBusy(true);
    const res = await api('POST', 'auth/otp/request', { phone });
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    setSent(true);
  }

  async function check(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setProblem(null);
    setBusy(true);
    const res = await api('POST', 'auth/otp/verify', { phone, code: value(new FormData(e.currentTarget), 'code').trim() });
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    await reload();
  }

  return (
    <section id="phone">
      <Card title="Mobile number" actions={me.phone_verified ? <Badge tone="success">Confirmed</Badge> : <Badge tone="warning">Not confirmed</Badge>}>
        <p className="text-sm">
          {localPhone(phone)}
          {me.phone_verified ? ' is confirmed.' : ' is not confirmed yet.'}
        </p>
        {me.phone_verified ? null : (
          <>
            {problem === null || problem.errors.some((x) => x.field === 'code') ? null : <Alert>{summary(problem)}</Alert>}
            {!sent ? (
              <div>
                <Button busy={busy} onClick={() => void send()}>
                  Send me a code
                </Button>
              </div>
            ) : (
              <form method="post" onSubmit={(e) => void check(e)} noValidate className="flex flex-col gap-4">
                <Alert tone="info">We sent a 6-digit code by SMS. It works for 10 minutes.</Alert>
                <Field id="code" label="Code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} error={fieldMessage(problem, 'code')} />
                <div className="flex flex-wrap gap-2">
                  <Button busy={busy} type="submit">
                    Confirm number
                  </Button>
                  <Button variant="secondary" disabled={busy} onClick={() => void send()}>
                    Send a new code
                  </Button>
                </div>
              </form>
            )}
          </>
        )}
      </Card>
    </section>
  );
}

// NFR-CMP-03 (DPPL): what the person agreed to, and the marketing choices they can change at any time. The
// terms and privacy notice stay accepted while the account exists (ADR 0007).
function PrivacyChoices() {
  const { csrf } = useAccount();
  const [rows, setRows] = useState<Consent[] | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  const apply = useCallback((res: ApiResult<{ data: Consent[] }>) => {
    if (!res.ok) return setProblem(res.problem);
    setRows(res.data.data);
  }, []);
  const load = () => fetchConsents().then(apply);

  useEffect(() => {
    void fetchConsents().then(apply);
  }, [apply]);

  if (rows === null) return problem === null ? null : <Alert>{summary(problem)}</Alert>;
  // Newest first, so the first row per purpose is the one that stands.
  const latest = (purpose: string) => rows.find((r) => r.purpose === purpose);
  const granted = (purpose: string) => latest(purpose)?.granted === true;

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setProblem(null);
    setSaved(false);
    setBusy(true);
    for (const purpose of ['marketing_sms', 'marketing_email']) {
      const want = f.get(purpose) === 'on';
      if (want === granted(purpose)) continue;
      const res = await api('POST', 'me/consents', { purpose, granted: want, policy_version: PRIVACY_VERSION }, csrf);
      if (!res.ok) {
        setBusy(false);
        return setProblem(res.problem);
      }
    }
    setBusy(false);
    setSaved(true);
    await load();
  }

  return (
    <Card title="Privacy choices" description="Each choice is kept with its date and the version of the notice you saw.">
      <ul className="flex flex-col gap-2 text-sm">
        {(['terms', 'privacy'] as const).map((p) => {
          const r = latest(p);
          return (
            <li key={p} className="flex flex-wrap items-center justify-between gap-2">
              <span>{PURPOSE[p]}</span>
              <span className="text-ink-muted">{r === undefined ? 'Not recorded' : `Accepted ${kigaliTime(r.recorded_at)}, version ${r.policy_version}`}</span>
            </li>
          );
        })}
      </ul>
      <p className="text-sm text-ink-muted">The terms and privacy notice stay accepted while your account exists.</p>
      <form method="post" key={rows[0]?.id ?? 'none'} onSubmit={(e) => void save(e)} noValidate className="flex flex-col gap-2">
        {problem === null ? null : <Alert>{summary(problem)}</Alert>}
        {saved ? <Alert tone="success">Your choices are saved.</Alert> : null}
        <fieldset>
          <legend className="text-sm font-semibold">Offers</legend>
          <Checkbox id="marketing_sms" defaultChecked={granted('marketing_sms')}>
            Send me offers by SMS.
          </Checkbox>
          <Checkbox id="marketing_email" defaultChecked={granted('marketing_email')}>
            Send me offers by email.
          </Checkbox>
        </fieldset>
        <div>
          <Button busy={busy} type="submit" variant="secondary">
            Save choices
          </Button>
        </div>
      </form>
      {rows.length === 0 ? null : (
        <details className="text-sm">
          <summary className="flex min-h-11 cursor-pointer items-center font-semibold">History of your choices</summary>
          <ul className="flex flex-col gap-1 text-ink-muted">
            {rows.map((r) => (
              <li key={r.id}>
                {kigaliTime(r.recorded_at)}: {PURPOSE[r.purpose] ?? r.purpose} {r.granted ? 'given' : 'withdrawn'} (version {r.policy_version})
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}

// +2507XXXXXXXX shown as the 07X number people type.
function localPhone(e164: string): string {
  return e164.startsWith('+250') ? `0${e164.slice(4)}` : e164;
}
