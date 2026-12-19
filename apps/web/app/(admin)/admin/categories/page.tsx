import type { Metadata } from 'next';
import { Categories } from './categories';

export const metadata: Metadata = { title: 'Categories · Mercado Atlas' };

// FR-PLT-16, TC-PLT-16: admins manage the category tree and the details each category requires (ADR 0009).
export default function Page() {
  return <Categories />;
}
