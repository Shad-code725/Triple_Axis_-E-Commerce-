'use client';

import { type FormEvent, useState, useSyncExternalStore } from 'react';
import { Alert, Button, Field, LinkButton, SecondaryButton } from '../../../components/form';
import { value } from '../../../lib/form-data';
import { api, fieldMessage, type Problem, summary } from '../../../lib/api';

export function VerifyPhoneForm() {
  // The number typed at sign-up, kept in this tab only (sessionStorage), never in the URL. Empty when the
  // page is rendered on the server.
  const stored = useSyncExternalStore(
    () => () => undefined,
    () => sessionStorage.getItem('verify-phone') ?? '',
    () => '',
  );
  const [edited, setPhone] = useState<string | null>(null);
  const phone = edited ?? stored;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function verify(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = value(new FormData(e.currentTarget), 'code').trim();
    setBusy(true);
    setProblem(null);
    const res = await api('POST', 'auth/otp/verify', { phone, code });
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    sessionStorage.removeItem('verify-phone');
    setDone(true);
  }

  async function resend() {
    setProblem(null);
    const res = await api('POST', 'auth/otp/request', { phone });
    if (!res.ok) return setProblem(res.problem);
    setNotice('If this number is waiting to be checked, a new code is on its way.');
  }

  if (done) {
    return (
      <>
        <Alert tone="success">Your mobile number is checked.</Alert>
        <LinkButton href="/sign-in">Sign in</LinkButton>
      </>
    );
  }
  return (
    <form method="post" onSubmit={(e) => void verify(e)} noValidate className="flex flex-col gap-4">
      <p className="text-sm">We sent a 6-digit code by SMS. It works for 10 minutes.</p>
      {problem === null ? null : <Alert>{summary(problem)}</Alert>}
      {notice === null ? null : <Alert tone="success">{notice}</Alert>}
      <Field id="phone" label="Mobile number" type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} error={fieldMessage(problem, 'phone')} />
      <Field id="code" label="Code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} error={fieldMessage(problem, 'code')} />
      <Button busy={busy}>Check code</Button>
      <SecondaryButton onClick={() => void resend()}>Send a new code</SecondaryButton>
    </form>
  );
}
