import { type NextRequest, NextResponse } from 'next/server';
import { contentSecurityPolicy, uploadOrigin } from './lib/security-headers';

// A fresh nonce and content security policy for every page (Sprint 5 task 3). Next.js reads the policy
// from the request headers and puts the nonce on its scripts, which is why every page renders on request
// (app/layout.tsx). See node_modules/next/dist/docs/app/guides/content-security-policy.md.
export function proxy(request: NextRequest) {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const nonce = Buffer.from(bytes).toString('base64');
  const policy = contentSecurityPolicy(nonce, { dev: process.env.NODE_ENV === 'development', upload: uploadOrigin() });
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  return response;
}

export const config = {
  matcher: [
    {
      // Pages only: not the API (rewritten locally, routed by the load balancer in staging), built assets
      // or the icon.
      source: '/((?!api/|_next/static|_next/image|favicon.ico).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
