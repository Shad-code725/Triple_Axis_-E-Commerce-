import type { NextFunction, Request, Response } from 'express';

// Headers on every API response (Sprint 5 task 3; ASVS V3.4, V14.2.2, V14.3.2; docs/security/ASVS-L2.md).
// The API answers JSON, so nothing it sends should run, be framed, be sniffed as another type or be kept
// by a shared cache. Routes that serve a file set their own Content-Type, Cache-Control and a sandboxing
// Content-Security-Policy after this, which replace these values. HSTS is honoured over HTTPS only, so it
// takes effect once the load balancer terminates TLS (staging).
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

export function securityHeadersMiddleware(_req: Request, res: Response, next: NextFunction): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
  next();
}
