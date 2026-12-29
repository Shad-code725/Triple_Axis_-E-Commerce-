'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { SideIcon } from '../../components/site/side-icon';
import { Alert, Button } from '../../components/ui';
import { ACCOUNT_TYPES, type AccountType } from '../../lib/account-types';

// The four account types as cards; choosing one and continuing opens step 2 with that type.
export function ChooseAccount() {
  const router = useRouter();
  const [chosen, setChosen] = useState<AccountType | null>(null);
  const [missing, setMissing] = useState(false);

  function next(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (chosen === null) {
      setMissing(true);
      return;
    }
    router.push(`/sign-up?type=${chosen}`);
  }

  return (
    <form method="post" onSubmit={next} noValidate className="flex w-full flex-col items-center gap-6">
      {missing ? (
        <div className="w-full max-w-xl">
          <Alert tone="danger">Choose the account that fits how you trade.</Alert>
        </div>
      ) : null}
      <fieldset className="grid w-full gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <legend className="sr-only">Account type</legend>
        {ACCOUNT_TYPES.map((t) => (
          <label
            key={t.value}
            className="flex cursor-pointer flex-col gap-3 rounded-card border border-line bg-surface p-5 has-checked:border-primary has-checked:bg-brand-50 has-checked:ring-2 has-checked:ring-primary has-focus-visible:outline-3 has-focus-visible:outline-focus"
          >
            <span className="flex items-start justify-between gap-2">
              <span className="flex size-11 items-center justify-center rounded-control bg-brand-50 text-primary">
                <SideIcon type={t.value} />
              </span>
              <input
                type="radio"
                name="account_type"
                value={t.value}
                checked={chosen === t.value}
                onChange={() => {
                  setChosen(t.value);
                  setMissing(false);
                }}
                className="size-5 accent-primary"
                aria-describedby={`${t.value}-purpose ${t.value}-checks`}
              />
            </span>
            <span className="text-lg font-semibold">{t.label}</span>
            <span id={`${t.value}-purpose`} className="text-sm text-ink-muted">
              {t.purpose}
            </span>
            <ul className="flex flex-col gap-1.5 text-sm">
              {t.features.map((f) => (
                <li key={f} className="flex gap-2">
                  <SideIcon type="check" className="mt-0.5 size-4 shrink-0 text-success" />
                  <span>{f}</span>
                </li>
              ))}
            </ul>
            <span id={`${t.value}-checks`} className="mt-auto flex items-start gap-2 rounded-control bg-muted p-2 text-xs text-ink">
              <SideIcon type="shield" className="size-4 shrink-0 text-primary" />
              {t.verification}
            </span>
          </label>
        ))}
      </fieldset>
      <div className="w-full max-w-xs">
        <Button type="submit" full>
          Continue
        </Button>
      </div>
    </form>
  );
}
