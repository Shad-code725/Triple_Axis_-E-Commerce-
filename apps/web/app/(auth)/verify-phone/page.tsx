import type { Metadata } from 'next';
import { VerifyPhoneForm } from './verify-phone-form';

export const metadata: Metadata = { title: 'Check your mobile number · Mercado Atlas' };

// FR-PLT-02: the code sent by SMS proves the number.
export default function Page() {
  return (
    <>
      <h1 className="text-xl font-semibold">Check your mobile number</h1>
      <VerifyPhoneForm />
    </>
  );
}
