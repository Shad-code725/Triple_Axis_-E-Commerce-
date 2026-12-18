import type { Metadata } from 'next';
import { Queue } from './queue';

export const metadata: Metadata = { title: 'Verification queue · Mercado Atlas' };

export default function Page() {
  return <Queue />;
}
