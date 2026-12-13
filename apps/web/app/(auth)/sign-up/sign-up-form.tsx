'use client';

import Link from 'next/link';
import { normaliseRwandanMobile, PASSWORD_LENGTH } from '@mercado-atlas/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Alert, Button, Checkbox, Field } from '../../../components/form';
import { PrivacyNotice } from '../../../components/privacy-notice';
import { value } from '../../../lib/form-data';
import { api, fieldMessage, type Problem, summary } from '../../../lib/api';
import { PRIVACY_VERSION, TERMS_VERSION } from '../../../lib/privacy-notice';

type AccountType = 'shopper' | 'business_buyer' | 'seller' | 'enterprise';

const TYPES: Array<{ value: AccountType; label: string; hint: string }> = [
  { value: 'shopper', label: 'Shopper', hint: 'I buy for myself.' },
  { value: 'business_buyer', label: 'Business buyer', hint: 'I buy stock for a shop, restaurant or other business.' },
  { value: 'seller', label: 'Seller', hint: 'I sell goods on Mercado Atlas.' },
  { value: 'enterprise', label: 'Enterprise', hint: 'I buy for an organisation through requests for quotes.' },
];

// Only the fields sign-up needs (NFR-CMP-04): the organisation name only for the business types, no birth
// date (the 18+ declaration stands in, NFR-CMP-10), marketing off unless chosen.
export function SignUpForm() {
  const router = useRouter();
  const [type, setType] = useState<AccountType>('shopper');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [local, setLocal] = useState<Record<string, string>>({});

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => value(f, k).trim();
    const phone = text('phone');
    const email = text('email');
    const errors: Record<string, string> = {};
    if (text('full_name') === '') errors.full_name = 'Enter your name.';
    if (phone === '' && email === '') errors.phone = 'Give a mobile number or an email address.';
    if (phone !== '' && normaliseRwandanMobile(phone) === null) errors.phone = 'Enter a Rwandan mobile number (MTN or Airtel), for example 078 123 4567.';
    if (value(f, 'password').length < PASSWORD_LENGTH.min) errors.password = `Use at least ${PASSWORD_LENGTH.min} characters.`;
    if (type !== 'shopper' && text('organisation_name').length < 2) errors.organisation_name = 'Enter the name of the business or organisation.';
    if (f.get('accept') !== 'on') errors.accept = 'You need to accept the terms and the privacy notice to create an account.';
    if (f.get('age_18') !== 'on') errors.age_18 = 'Accounts are for people aged 18 and over.';
    setLocal(errors);
    setProblem(null);
    if (Object.keys(errors).length > 0) return;

    setBusy(true);
    const res = await api<{ user_id: string; phone_verification_required: boolean }>('POST', 'auth/register', {
      account_type: type,
      full_name: text('full_name'),
      ...(phone === '' ? {} : { phone }),
      ...(email === '' ? {} : { email }),
      password: value(f, 'password'),
      ...(type === 'shopper' ? {} : { organisation_name: text('organisation_name') }),
      terms_version: TERMS_VERSION,
      privacy_version: PRIVACY_VERSION,
      age_18: true,
      // Only a choice the person made is recorded: an unticked box sends nothing (ADR 0007).
      ...(f.get('marketing_sms') === 'on' ? { marketing_sms: true } : {}),
      ...(f.get('marketing_email') === 'on' ? { marketing_email: true } : {}),
    });
    if (!res.ok) {
      setBusy(false);
      setProblem(res.problem);
      return;
    }
    if (res.data.phone_verification_required) {
      // The number goes to the next screen in this tab only, never in a URL.
      sessionStorage.setItem('verify-phone', phone);
      await api('POST', 'auth/otp/request', { phone });
      router.push('/verify-phone');
    } else {
      router.push('/sign-in?registered=1');
    }
  }

  const err = (field: string) => local[field] ?? fieldMessage(problem, field);
  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-4">
      {problem === null ? null : <Alert>{summary(problem)}</Alert>}
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-sm font-medium">Account type</legend>
        {TYPES.map((t) => (
          <label key={t.value} className="flex min-h-11 items-start gap-3 rounded-md border border-neutral-300 p-3 text-sm has-checked:border-emerald-800">
            <input type="radio" name="account_type" value={t.value} checked={type === t.value} onChange={() => setType(t.value)} className="mt-0.5 size-5 shrink-0" />
            <span>
              <span className="font-medium">{t.label}</span>
              <span className="block text-neutral-600">{t.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <Field id="full_name" label="Your name" autoComplete="name" error={err('full_name')} />
      {type === 'shopper' ? null : <Field id="organisation_name" label="Business or organisation name" autoComplete="organization" error={err('organisation_name')} />}
      <Field id="phone" label="Mobile number" hint="MTN or Airtel. We send a code to check it." type="tel" inputMode="tel" autoComplete="tel" error={err('phone')} />
      <Field id="email" label="Email (optional if you give a mobile number)" type="email" autoComplete="email" error={err('email')} />
      <Field id="password" label="Password" hint={`At least ${PASSWORD_LENGTH.min} characters.`} type="password" autoComplete="new-password" error={err('password')} />
      <PrivacyNotice />
      <Checkbox id="accept" error={err('accept') ?? err('terms_version') ?? err('privacy_version')}>
        I accept the{' '}
        <Link href="/terms" target="_blank" className="underline">
          terms of use
        </Link>{' '}
        and the privacy notice above (version {PRIVACY_VERSION}).
      </Checkbox>
      <Checkbox id="age_18" error={err('age_18')}>
        I am 18 or older.
      </Checkbox>
      <fieldset>
        <legend className="text-sm font-medium">Offers (optional)</legend>
        <Checkbox id="marketing_sms">Send me offers by SMS.</Checkbox>
        <Checkbox id="marketing_email">Send me offers by email.</Checkbox>
      </fieldset>
      <Button busy={busy}>Create account</Button>
    </form>
  );
}
