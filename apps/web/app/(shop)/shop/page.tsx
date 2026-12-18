import type { Metadata } from 'next';
import { SidePage } from '../../../components/site/side-page';

export const metadata: Metadata = { title: 'Shop · Mercado Atlas' };

export default function Page() {
  return <SidePage title="Shop" description="Buy from verified sellers in Kigali." soon="The storefront opens in release 2." />;
}
