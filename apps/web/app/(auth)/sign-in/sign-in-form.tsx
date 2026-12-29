'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Alert, Button, Field, SecondaryButton } from '../../../components/form';
import { value } from '../../../lib/form-data';
import { api, fieldMessage, type Problem, summary } from '../../../lib/api';
import { contactOf } from '../../../lib/contact';
import { homeFor, type Me } from '../../../lib/me';

type Step =
  | { kind: 'password' }
  | { kind: 'code'; ticket: string; recovery: boolean }
  | { kind: 'setup'; ticket: string; secret: string | null; uri: string | null }
  | { kind: 'saved-codes'; codes: string[] };

type LoginAnswer = { csrf_token: string } | { second_factor: 'required' | 'setup_required'; ticket: string };

export function SignInForm({ next, registered }: { next: string | null; registered: boolean }) {
  const router = useRouter();
  const [step, setStep] = useState<Step>({ kind: 'password' });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [local, setLocal] = useState<string | undefined>();

  // A page that asked for sign-in wins; otherwise the account's own home, or its verification page.
  const done = async () => {
    if (next !== null) return router.replace(next);
    const me = await api<Me>('GET', 'me');
    router.replace(me.ok ? homeFor(me.data) : '/');
  };

  async function password(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const contact = contactOf(value(f, 'contact'));
    setLocal(contact === null ? 'Enter your mobile number or email address.' : undefined);
    setProblem(null);
    if (contact === null) return;
    setBusy(true);
    const res = await api<LoginAnswer>('POST', 'auth/login', { ...contact, password: value(f, 'password') });
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    if ('csrf_token' in res.data) return void done();
    if (res.data.second_factor === 'required') return setStep({ kind: 'code', ticket: res.data.ticket, recovery: false });
    const ticket = res.data.ticket;
    setStep({ kind: 'setup', ticket, secret: null, uri: null });
    const setup = await api<{ secret: string; otpauth_uri: string }>('POST', 'auth/mfa/setup', { ticket });
    if (!setup.ok) return setProblem(setup.problem);
    setStep({ kind: 'setup', ticket, secret: setup.data.secret, uri: setup.data.otpauth_uri });
  }

  async function code(e: FormEvent<HTMLFormElement>, s: Extract<Step, { kind: 'code' }>) {
    e.preventDefault();
    const entered = value(new FormData(e.currentTarget), 'code').trim();
    setBusy(true);
    setProblem(null);
    const res = await api('POST', 'auth/mfa/verify', { ticket: s.ticket, ...(s.recovery ? { recovery_code: entered } : { code: entered }) });
    setBusy(false);
    if (!res.ok) {
      setProblem(res.problem);
      // A void ticket means starting again from the password.
      if (res.problem.status === 401 && /Sign in again/.test(res.problem.detail)) setStep({ kind: 'password' });
      return;
    }
    await done();
  }

  async function confirm(e: FormEvent<HTMLFormElement>, s: Extract<Step, { kind: 'setup' }>) {
    e.preventDefault();
    const entered = value(new FormData(e.currentTarget), 'code').trim();
    setBusy(true);
    setProblem(null);
    const res = await api<{ recovery_codes: string[] }>('POST', 'auth/mfa/setup/confirm', { ticket: s.ticket, code: entered });
    setBusy(false);
    if (!res.ok) {
      setProblem(res.problem);
      if (res.problem.status === 401 && /Sign in again/.test(res.problem.detail)) setStep({ kind: 'password' });
      return;
    }
    setStep({ kind: 'saved-codes', codes: res.data.recovery_codes });
  }

  const alert = problem === null ? null : <Alert>{summary(problem)}</Alert>;

  if (step.kind === 'code') {
    return (
      <form method="post" key="code" onSubmit={(e) => void code(e, step)} noValidate className="flex flex-col gap-4">
        {alert}
        <p className="text-sm">{step.recovery ? 'Enter one of the recovery codes you saved. Each works once.' : 'Open your authenticator app and enter the 6-digit code for Mercado Atlas.'}</p>
        {step.recovery ? (
          <Field id="code" label="Recovery code" autoComplete="off" autoCapitalize="characters" error={fieldMessage(problem, 'recovery_code')} />
        ) : (
          <Field id="code" label="Code from your app" inputMode="numeric" autoComplete="one-time-code" maxLength={6} error={fieldMessage(problem, 'code')} />
        )}
        <Button busy={busy}>Continue</Button>
        <SecondaryButton onClick={() => setStep({ ...step, recovery: !step.recovery })}>{step.recovery ? 'Use the code from my app' : 'Use a recovery code instead'}</SecondaryButton>
      </form>
    );
  }

  if (step.kind === 'setup') {
    return (
      <form method="post" key="setup" onSubmit={(e) => void confirm(e, step)} noValidate className="flex flex-col gap-4">
        {alert}
        <h2 className="text-base font-semibold">Set up an authenticator app</h2>
        <p className="text-sm">Staff accounts need a second step at sign-in. Add Mercado Atlas to an authenticator app on your phone, then enter the code it shows.</p>
        {step.secret === null ? (
          <p className="text-sm">Preparing your key…</p>
        ) : (
          <>
            <div className="text-sm">
              <p>Enter this key in the app (time-based):</p>
              <p className="mt-1 rounded-control bg-muted p-3 font-mono text-base tracking-wider break-all" data-testid="setup-key">
                {step.secret.match(/.{1,4}/g)?.join(' ')}
              </p>
            </div>
            {step.uri === null ? null : (
              <a href={step.uri} className="flex min-h-11 items-center justify-center rounded-control border border-line-strong px-4 text-sm font-semibold">
                Open in my authenticator app
              </a>
            )}
          </>
        )}
        <Field id="code" label="Code from your app" inputMode="numeric" autoComplete="one-time-code" maxLength={6} error={fieldMessage(problem, 'code')} />
        <Button busy={busy}>Finish setting up</Button>
      </form>
    );
  }

  if (step.kind === 'saved-codes') {
    return (
      <div className="flex flex-col gap-4">
        <h2 className="text-base font-semibold">Save your recovery codes</h2>
        <p className="text-sm">If you lose your phone, each of these codes lets you sign in once. Keep them somewhere safe: they are shown only now.</p>
        <ul className="grid grid-cols-2 gap-2 rounded-control bg-muted p-3 font-mono text-sm" data-testid="recovery-codes">
          {step.codes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <SecondaryButton onClick={() => void done()}>I have saved them, continue</SecondaryButton>
      </div>
    );
  }

  return (
    <form method="post" key="password" onSubmit={(e) => void password(e)} noValidate className="flex flex-col gap-4">
      {registered ? <Alert tone="success">Your account is ready. Sign in to continue.</Alert> : null}
      {alert}
      <Field id="contact" label="Mobile number or email" autoComplete="username" error={local ?? fieldMessage(problem, 'phone') ?? fieldMessage(problem, 'email')} />
      <Field id="password" label="Password" type="password" autoComplete="current-password" error={fieldMessage(problem, 'password')} />
      <Button busy={busy}>Sign in</Button>
    </form>
  );
}
