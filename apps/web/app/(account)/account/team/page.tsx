import type { Metadata } from 'next';
import { Team } from './team';

export const metadata: Metadata = { title: 'Team · Mercado Atlas' };

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  return <Team org={typeof params.org === 'string' ? params.org : null} />;
}
