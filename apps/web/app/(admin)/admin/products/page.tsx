import type { Metadata } from 'next';
import { Review } from './review';

export const metadata: Metadata = { title: 'Product review · Mercado Atlas' };

export default function Page() {
  return <Review />;
}
