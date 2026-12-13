import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { ApiError } from './errors';

// Optimistic concurrency (DB spec 10.1 "Concurrency"): editable resources return an ETag, and PATCH and
// PUT must send it back in If-Match. A missing or stale If-Match answers 412 precondition_failed; the
// spec names no other code. Weak and strong forms of the same tag match.
export function etagOf(representation: unknown): string {
  return `"${createHash('sha256').update(JSON.stringify(representation)).digest('base64url').slice(0, 27)}"`;
}

export function assertIfMatch(req: Request, current: string): void {
  const sent = req.get('If-Match');
  if (sent === undefined) throw new ApiError('precondition_failed', 'Send If-Match with the ETag from your last read.');
  const tags = sent.split(',').map((t) => t.trim().replace(/^W\//, ''));
  if (!tags.includes(current)) throw new ApiError('precondition_failed');
}
