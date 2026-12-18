import type { Metadata } from 'next';
import { SidePage } from '../../../components/site/side-page';

export const metadata: Metadata = { title: 'Business Console · Mercado Atlas' };

export default function Page() {
  return <SidePage title="Business Console" description="Your shop's workspace." soon="Listings and stock are still being built (release 1, catalogue and seller console). Until then, get verified and set up your team from your account." />;
}
