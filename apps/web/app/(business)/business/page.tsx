import type { Metadata } from 'next';
import { SidePage } from '../../../components/site/side-page';

export const metadata: Metadata = { title: 'Restock · Mercado Atlas' };

export default function Page() {
  return <SidePage title="Restock" description="Wholesale buying for your business." soon="Wholesale ordering opens in release 2." />;
}
