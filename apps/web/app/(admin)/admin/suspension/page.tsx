import type { Metadata } from 'next';
import { isUuid } from '@mercado-atlas/shared';
import { Suspension } from './suspension';

export const metadata: Metadata = { title: 'Suspend or restore · Mercado Atlas' };

// FR-PLT-44: an admin suspends or restores an organisation or a person with a recorded reason. A link from
// a verification case names the organisation (?organisation=<id>).
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const org = typeof params.organisation === 'string' && isUuid(params.organisation) ? params.organisation : null;
  return <Suspension organisation={org} />;
}
