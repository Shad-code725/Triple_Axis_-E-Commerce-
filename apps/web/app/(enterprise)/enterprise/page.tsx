import type { Metadata } from 'next';
import { SidePage } from '../../../components/site/side-page';

export const metadata: Metadata = { title: 'Procure · Mercado Atlas' };

export default function Page() {
  return <SidePage title="Procure" description="Requests for quotes for your organisation." soon="Requests for quotes open in release 3." />;
}
