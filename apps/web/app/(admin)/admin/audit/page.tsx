import type { Metadata } from 'next';
import { AuditLog } from './audit-log';

export const metadata: Metadata = { title: 'Audit log · Mercado Atlas' };

export default function Page() {
  return <AuditLog />;
}
