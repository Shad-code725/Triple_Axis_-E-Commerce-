import type { Metadata } from 'next';
import { Security } from './security';

export const metadata: Metadata = { title: 'Security · Mercado Atlas' };

export default function Page() {
  return <Security />;
}
