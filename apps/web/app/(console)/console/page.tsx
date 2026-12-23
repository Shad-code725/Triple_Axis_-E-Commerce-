import type { Metadata } from 'next';
import { DashboardScreen } from './dashboard';

export const metadata: Metadata = { title: 'Dashboard · Business Console · Mercado Atlas' };

export default function Page() {
  return <DashboardScreen />;
}
