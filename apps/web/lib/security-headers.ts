// The web app's security headers (Sprint 5 task 3; Architecture security table; ASVS V3.4,
// docs/security/ASVS-L2.md). The content security policy is made per request in proxy.ts, with a fresh
// nonce that Next.js puts on its own scripts; the other headers are fixed and set in next.config.ts.

// Files go from the browser straight to object storage with a signed URL (ADR 0008), so the policy must
// let the page reach that origin. Locally that is SeaweedFS; staging sets UPLOAD_ORIGIN to its bucket's.
export function uploadOrigin(raw = process.env.UPLOAD_ORIGIN): string {
  const value = raw === undefined || raw === '' ? 'http://127.0.0.1:8333' : raw;
  const url = new URL(value);
  if (url.origin !== value.replace(/\/$/, '')) throw new Error(`UPLOAD_ORIGIN must be an origin such as https://host, not ${value}`);
  return url.origin;
}

export function contentSecurityPolicy(nonce: string, options: { dev: boolean; upload: string }): string {
  return [
    "default-src 'self'",
    // Only scripts carrying this request's nonce, and what they load ('strict-dynamic'). React's
    // development build needs eval; production does not.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${options.dev ? " 'unsafe-eval'" : ''}`,
    // Style sheets and <style> need the nonce; style attributes (React style props) are allowed, as they
    // cannot run code.
    `style-src 'self' 'nonce-${nonce}'`,
    "style-src-attr 'unsafe-inline'",
    // Product photos are shown from object URLs made of the API's answer (lib/console.ts).
    "img-src 'self' blob:",
    "font-src 'self'",
    `connect-src 'self' ${options.upload}${options.dev ? ' ws:' : ''}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

// On every response of the web app; /api/v1 answers carry the API's own (apps/api, security headers).
export const STATIC_HEADERS: ReadonlyArray<{ key: string; value: string }> = [
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'same-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
];
