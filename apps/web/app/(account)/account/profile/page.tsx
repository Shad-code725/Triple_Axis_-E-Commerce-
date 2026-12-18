import type { Metadata } from 'next';
import { Profile } from './profile';

export const metadata: Metadata = { title: 'Profile · Mercado Atlas' };

export default function Page() {
  return <Profile />;
}
