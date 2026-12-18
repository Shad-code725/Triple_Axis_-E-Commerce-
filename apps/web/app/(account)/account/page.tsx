import type { Metadata } from 'next';
import { AccountHome } from './account-home';

export const metadata: Metadata = { title: 'Your account · Mercado Atlas' };

export default function Page() {
  return <AccountHome />;
}
