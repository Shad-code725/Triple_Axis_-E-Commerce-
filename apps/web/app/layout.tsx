import type { Metadata, Viewport } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'Mercado Atlas',
};

// Screens are built from 360 px wide upward (FR-INT-01).
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

// Every page renders on request, so each gets the nonce of its content security policy (proxy.ts).
export default async function RootLayout({ children }: { children: ReactNode }) {
  await connection();
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
