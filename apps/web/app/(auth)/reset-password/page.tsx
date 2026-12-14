import type { Metadata } from 'next';
import { ResetForm } from './reset-form';

export const metadata: Metadata = { title: 'Reset your password · Mercado Atlas' };

// FR-PLT-03: a code by SMS or email sets a new password and signs out every session.
export default function Page() {
  return (
    <>
      <h1 className="text-2xl font-bold tracking-tight">Reset your password</h1>
      <ResetForm />
    </>
  );
}
