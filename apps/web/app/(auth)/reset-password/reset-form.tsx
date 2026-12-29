'use client';

import { PASSWORD_LENGTH } from '@mercado-atlas/shared';
import { type FormEvent, useState } from 'react';
import { Alert, Button, Field, LinkButton, SecondaryButton } from '../../../components/form';
import { value } from '../../../lib/form-data';
import { api, fieldMessage, type Problem, summary } from '../../../lib/api';
import { contactOf } from '../../../lib/contact';

export function ResetForm() {
  const [contact, setContact] = useState<{ phone: string } | { email: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [local, setLocal] = useState<Record<string, string>>({});
  const [done, setDone] = useState(false);

  async function request(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const c = contactOf(value(new FormData(e.currentTarget), 'contact'));
    setLocal(c === null ? { contact: 'Enter your mobile number or email address.' } : {});
    setProblem(null);
    if (c === null) return;
    setBusy(true);
    const res = await api('POST', 'auth/password/reset-request', c);
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    setContact(c);
  }

  async function reset(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (contact === null) return;
    const f = new FormData(e.currentTarget);
    const password = value(f, 'new_password');
    setLocal(password.length < PASSWORD_LENGTH.min ? { new_password: `Use at least ${PASSWORD_LENGTH.min} characters.` } : {});
    setProblem(null);
    if (password.length < PASSWORD_LENGTH.min) return;
    setBusy(true);
    const res = await api('POST', 'auth/password/reset', { ...contact, code: value(f, 'code').trim(), new_password: password });
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    setDone(true);
  }

  const err = (field: string) => local[field] ?? fieldMessage(problem, field);
  const alert = problem === null ? null : <Alert>{summary(problem)}</Alert>;

  if (done) {
    return (
      <>
        <Alert tone="success">Your password is changed, and you are signed out everywhere. Sign in with the new password.</Alert>
        <LinkButton href="/sign-in">Sign in</LinkButton>
      </>
    );
  }
  if (contact !== null) {
    return (
      <form method="post" key="reset" onSubmit={(e) => void reset(e)} noValidate className="flex flex-col gap-4">
        {alert}
        <p className="text-sm">If an account uses {'phone' in contact ? 'this number' : 'this email address'}, we sent it a 6-digit code. It works for 10 minutes.</p>
        <Field id="code" label="Code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} error={err('code')} />
        <Field id="new_password" label="New password" hint={`At least ${PASSWORD_LENGTH.min} characters.`} type="password" autoComplete="new-password" error={err('new_password')} />
        <Button busy={busy}>Set new password</Button>
        <SecondaryButton onClick={() => setContact(null)}>Use a different number or email</SecondaryButton>
      </form>
    );
  }
  return (
    <form method="post" key="request" onSubmit={(e) => void request(e)} noValidate className="flex flex-col gap-4">
      {alert}
      <Field id="contact" label="Mobile number or email" autoComplete="username" error={err('contact') ?? err('phone') ?? err('email')} />
      <Button busy={busy}>Send a code</Button>
    </form>
  );
}
