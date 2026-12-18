import type { Metadata } from 'next';
import { BackOffice } from './back-office';

export const metadata: Metadata = { title: 'Back office · Mercado Atlas' };

export default function Page() {
  return <BackOffice />;
}
