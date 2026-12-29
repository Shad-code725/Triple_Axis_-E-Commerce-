'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { useAccount } from '../../../../components/site/account-shell';
import { Alert, Badge, Button, ButtonLink, Card, Field, PageHeader } from '../../../../components/ui';
import { api, type ApiResult, fieldMessage, summary, type Problem } from '../../../../lib/api';
import { value } from '../../../../lib/form-data';
import { kigaliTime } from '../../../../lib/verification';

interface MfaStatus {
  enabled: boolean;
  confirmed_at: string | null;
  recovery_codes_left: number;
  required: boolean;
  offered: boolean;
}

const fetchStatus = () => api<MfaStatus>('GET', 'me/mfa');

export function Security() {
  return (
    <>
      <PageHeader title="Security" description="How you sign in, and where you are signed in." />
      <Password />
      <Authenticator />
      <Sessions />
    </>
  );
}

function Password() {
  return (
    <Card title="Password" description="To change your password, reset it with a code sent to your mobile number or email.">
      <div>
        <ButtonLink href="/reset-password">Reset my password</ButtonLink>
      </div>
    </Card>
  );
}

type Step = { kind: 'idle' } | { kind: 'setup'; secret: string; uri: string } | { kind: 'codes'; codes: string[] } | { kind: 'turn-off' } | { kind: 'new-codes' };

// NFR-SEC-03, ADR 0007: an authenticator app (TOTP) with single-use recovery codes. Required for admins,
// offered to owners of seller and enterprise organisations.
function Authenticator() {
  const { csrf } = useAccount();
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const apply = useCallback((res: ApiResult<MfaStatus>) => {
    if (!res.ok) return setProblem(res.problem);
    setStatus(res.data);
  }, []);
  const load = () => fetchStatus().then(apply);

  useEffect(() => {
    void fetchStatus().then(apply);
  }, [apply]);

  if (status === null) return problem === null ? null : <Alert>{summary(problem)}</Alert>;
  if (!status.offered && !status.enabled) return null;

  async function run<T>(fn: () => Promise<{ ok: true; data: T } | { ok: false; problem: Problem }>, then: (data: T) => void) {
    setProblem(null);
    setNotice(null);
    setBusy(true);
    const res = await fn();
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    then(res.data);
  }

  const code = (e: FormEvent<HTMLFormElement>) => value(new FormData(e.currentTarget), 'code').trim();
  const begin = () => run(() => api<{ secret: string; otpauth_uri: string }>('POST', 'me/mfa/setup', {}, csrf), (d) => setStep({ kind: 'setup', secret: d.secret, uri: d.otpauth_uri }));
  const confirm = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const c = code(e);
    void run(() => api<{ recovery_codes: string[] }>('POST', 'me/mfa/confirm', { code: c }, csrf), (d) => {
      setStep({ kind: 'codes', codes: d.recovery_codes });
      void load();
    });
  };
  const newCodes = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const c = code(e);
    void run(() => api<{ recovery_codes: string[] }>('POST', 'me/mfa/recovery-codes', { code: c }, csrf), (d) => {
      setStep({ kind: 'codes', codes: d.recovery_codes });
      void load();
    });
  };
  const turnOff = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const c = code(e);
    const body = /^\d{6}$/.test(c) ? { code: c } : { recovery_code: c };
    void run(() => api('POST', 'me/mfa/disable', body, csrf), () => {
      setStep({ kind: 'idle' });
      setNotice('The authenticator app is turned off. Sign-in now needs only your password.');
      void load();
    });
  };

  const errorAlert = problem === null || fieldMessage(problem, 'code') !== undefined ? null : <Alert>{summary(problem)}</Alert>;
  return (
    <Card
      title="Authenticator app"
      description={status.required ? 'Staff accounts must use one.' : 'A code from an app on your phone at each sign-in, as well as your password.'}
      actions={status.enabled ? <Badge tone="success">On</Badge> : <Badge>Off</Badge>}
    >
      {errorAlert}
      {notice === null ? null : <Alert tone="success">{notice}</Alert>}
      {step.kind === 'codes' ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm font-semibold">Save your recovery codes</p>
          <p className="text-sm">If you lose your phone, each code lets you sign in once. Keep them somewhere safe: they are shown only now.</p>
          <ul className="grid grid-cols-2 gap-2 rounded-control bg-muted p-3 font-mono text-sm" data-testid="recovery-codes">
            {step.codes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <div>
            <Button variant="secondary" onClick={() => setStep({ kind: 'idle' })}>
              I have saved them
            </Button>
          </div>
        </div>
      ) : step.kind === 'setup' ? (
        <form method="post" onSubmit={confirm} noValidate className="flex flex-col gap-4">
          <p className="text-sm">Add Mercado Atlas to an authenticator app on your phone, then enter the code it shows.</p>
          <div className="text-sm">
            <p>Enter this key in the app (time-based):</p>
            <p className="mt-1 rounded-control bg-muted p-3 font-mono text-base tracking-wider break-all" data-testid="setup-key">
              {step.secret.match(/.{1,4}/g)?.join(' ')}
            </p>
          </div>
          <a href={step.uri} className="flex min-h-11 items-center justify-center rounded-control border border-line-strong px-4 text-sm font-semibold">
            Open in my authenticator app
          </a>
          <Field id="code" label="Code from your app" inputMode="numeric" autoComplete="one-time-code" maxLength={6} error={fieldMessage(problem, 'code')} />
          <div className="flex flex-wrap gap-2">
            <Button busy={busy} type="submit">
              Turn on
            </Button>
            <Button variant="secondary" onClick={() => setStep({ kind: 'idle' })}>
              Cancel
            </Button>
          </div>
        </form>
      ) : step.kind === 'new-codes' || step.kind === 'turn-off' ? (
        <form method="post" onSubmit={step.kind === 'new-codes' ? newCodes : turnOff} noValidate className="flex flex-col gap-4">
          <p className="text-sm">
            {step.kind === 'new-codes'
              ? 'New recovery codes replace all your old ones. Enter the code from your app to continue.'
              : 'Enter the code from your app, or one of your recovery codes, to turn the authenticator off.'}
          </p>
          <Field
            id="code"
            label={step.kind === 'new-codes' ? 'Code from your app' : 'Code from your app or a recovery code'}
            autoComplete="one-time-code"
            maxLength={step.kind === 'new-codes' ? 6 : 40}
            error={fieldMessage(problem, 'code') ?? fieldMessage(problem, 'recovery_code')}
          />
          <div className="flex flex-wrap gap-2">
            <Button busy={busy} type="submit" variant={step.kind === 'turn-off' ? 'danger' : 'primary'}>
              {step.kind === 'new-codes' ? 'Make new codes' : 'Turn off'}
            </Button>
            <Button variant="secondary" onClick={() => setStep({ kind: 'idle' })}>
              Cancel
            </Button>
          </div>
        </form>
      ) : status.enabled ? (
        <>
          <p className="text-sm">
            On since {status.confirmed_at === null ? 'set-up' : kigaliTime(status.confirmed_at)}. {status.recovery_codes_left} recovery code{status.recovery_codes_left === 1 ? '' : 's'} left.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setStep({ kind: 'new-codes' })}>
              Make new recovery codes
            </Button>
            {status.required ? null : (
              <Button variant="danger" onClick={() => setStep({ kind: 'turn-off' })}>
                Turn off
              </Button>
            )}
          </div>
        </>
      ) : (
        <div>
          <Button busy={busy} onClick={() => void begin()}>
            Set up an authenticator app
          </Button>
        </div>
      )}
    </Card>
  );
}

// FR-PLT-05: sign out of every device, this one included.
function Sessions() {
  const { csrf } = useAccount();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);

  async function everywhere() {
    setBusy(true);
    setProblem(null);
    const res = await api('POST', 'auth/logout', { everywhere: true }, csrf);
    setBusy(false);
    if (!res.ok) return setProblem(res.problem);
    router.replace('/sign-in?signed_out=everywhere');
  }

  return (
    <Card title="Signed-in devices" description="If you signed in on a phone or computer you no longer use, sign out everywhere. You will need your password again on every device, this one too.">
      {problem === null ? null : <Alert>{summary(problem)}</Alert>}
      <div>
        <Button variant="secondary" busy={busy} onClick={() => void everywhere()}>
          Sign out of all devices
        </Button>
      </div>
    </Card>
  );
}
