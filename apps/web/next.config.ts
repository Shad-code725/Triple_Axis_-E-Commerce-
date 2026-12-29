import { join } from 'node:path';
import type { NextConfig } from 'next';
import { STATIC_HEADERS } from './lib/security-headers';

// The browser calls the API on this site's origin, under /api/v1, so the session cookie belongs to this
// site (ADR 0007, "Web screens"). In staging and production the load balancer sends /api/v1 to the API
// before it reaches this app; the rewrite below does the same locally, to API_URL.
const apiUrl = process.env.API_URL ?? 'http://localhost:3001';

const config: NextConfig = {
  // The image build (Dockerfile, Sprint 5 task 6) sets NEXT_STANDALONE=1: a self-contained server with only
  // the files it traces, from the repository root so the shared package is included. Local runs and the
  // end-to-end tests keep next start.
  ...(process.env.NEXT_STANDALONE === '1' ? { output: 'standalone' as const, outputFileTracingRoot: join(__dirname, '..', '..') } : {}),
  transpilePackages: ['@mercado-atlas/shared'],
  // No framework banner (Sprint 5 task 3).
  poweredByHeader: false,
  // Fixed security headers on every page and asset; the content security policy comes from proxy.ts.
  headers() {
    return Promise.resolve([{ source: '/((?!api/).*)', headers: [...STATIC_HEADERS] }]);
  },
  rewrites() {
    return Promise.resolve([{ source: '/api/v1/:path*', destination: `${apiUrl}/api/v1/:path*` }]);
  },
};

export default config;
