// Stable error codes: DB spec 10.2, plus invalid_query from ADR 0004 decision 2.
export const ERROR_CODES = {
  invalid_query: { status: 400, title: 'The query string is invalid.' },
  validation_failed: { status: 422, title: 'One or more fields are invalid.' },
  unauthenticated: { status: 401, title: 'You need to sign in.' },
  forbidden: { status: 403, title: 'You may not do this.' },
  verification_required: { status: 403, title: 'The organisation must be verified first.' },
  organisation_required: { status: 400, title: 'Choose an organisation with X-Organisation-Id.' },
  not_found: { status: 404, title: 'Not found.' },
  stock_insufficient: { status: 409, title: 'Not enough stock is available.' },
  reservation_expired: { status: 409, title: 'The stock hold has expired.' },
  illegal_transition: { status: 409, title: 'The order cannot move to that status.' },
  payment_in_progress: { status: 409, title: 'A payment for this checkout is already in progress.' },
  auction_closed: { status: 409, title: 'The auction is not open.' },
  bid_below_decrement: { status: 422, title: 'The bid does not beat your previous bid by the minimum decrement.' },
  idempotency_conflict: { status: 422, title: 'The idempotency key was already used with a different request.' },
  // ADR 0008: the organisation's or the case's verification state does not allow this now; detail says why.
  verification_conflict: { status: 409, title: 'The verification case cannot change that way now.' },
  suspension_conflict: { status: 409, title: 'The account is not in a state that allows this.' },
  // ADR 0009: the product's status does not allow this change now (only drafts and rejected products are edited or sent for review).
  product_conflict: { status: 409, title: 'The product cannot change that way now.' },
  precondition_failed: { status: 412, title: 'The resource has changed; reload it and try again.' },
  rate_limited: { status: 429, title: 'Too many requests.' },
  internal_error: { status: 500, title: 'Something went wrong. Quote the request ID to support.' },
} as const satisfies Record<string, { status: number; title: string }>;

export type ErrorCode = keyof typeof ERROR_CODES;

// One entry of a problem's errors list: a body field (validation_failed) or a query parameter (invalid_query).
export interface FieldError {
  field: string;
  code: string;
  message: string;
}

export interface RefusalAudit {
  action: string;
  subjectType: string;
  subjectId?: string | null;
  details?: Record<string, unknown>;
}

export class ApiError extends Error {
  readonly status: number;
  // For rate_limited: seconds until the caller may try again, sent as Retry-After.
  retryAfterSeconds?: number;
  // A refused privileged action that must be on the audit log although the request rolls back
  // (FR-PLT-45). The transaction interceptor writes it in a transaction of its own after the rollback.
  refusalAudit?: RefusalAudit;

  constructor(
    readonly code: ErrorCode,
    readonly detail?: string,
    readonly errors?: FieldError[],
  ) {
    super(detail ?? ERROR_CODES[code].title);
    this.name = 'ApiError';
    this.status = ERROR_CODES[code].status;
  }
}

// The schema's guards raise fixed messages (DB spec sections 4, 5 and 7). Clients never see them.
const DB_MESSAGES: Array<[RegExp, ErrorCode]> = [
  [/^insufficient stock for variant /, 'stock_insufficient'],
  [/^reservation \S+ is not held$/, 'reservation_expired'],
  [/^illegal order transition /, 'illegal_transition'],
  [/^auction is not open$/, 'auction_closed'],
  [/^bid must be at least \d+ bp below your previous bid$/, 'bid_below_decrement'],
];

interface PgErrorLike {
  code?: unknown;
  message?: unknown;
  severity?: unknown;
}

function isPgError(e: unknown): e is PgErrorLike & { code: string; message: string } {
  if (typeof e !== 'object' || e === null) return false;
  const err = e as PgErrorLike;
  return typeof err.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) && typeof err.message === 'string';
}

// Maps a PostgreSQL error to an API error, or returns undefined for anything that is not one.
// insufficient_privilege (42501) covers both a missing grant and a row refused by RLS.
export function mapDbError(e: unknown): ApiError | undefined {
  if (!isPgError(e)) return undefined;
  if (e.code === '42501') return new ApiError(/the verification lock holds/.test(e.message) ? 'verification_required' : 'forbidden');
  if (e.code === 'P0001') {
    for (const [pattern, code] of DB_MESSAGES) if (pattern.test(e.message)) return new ApiError(code);
  }
  return new ApiError('internal_error');
}

// 429 with Retry-After (DB spec 10.1).
export function rateLimited(retryAfterMs: number, detail?: string): ApiError {
  const error = new ApiError('rate_limited', detail);
  error.retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  return error;
}
