import type { NextConfig } from 'next';

// The browser calls the API on this site's origin, under /api/v1, so the session cookie belongs to this
// site (ADR 0007, "Web screens"). In staging and production the load balancer sends /api/v1 to the API
// before it reaches this app; the rewrite below does the same locally, to API_URL.
const apiUrl = process.env.API_URL ?? 'http://localhost:3001';

const config: NextConfig = {
  transpilePackages: ['@mercado-atlas/shared'],
  rewrites() {
    return Promise.resolve([{ source: '/api/v1/:path*', destination: `${apiUrl}/api/v1/:path*` }]);
  },
};

export default config;
