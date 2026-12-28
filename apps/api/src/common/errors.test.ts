import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { ApiError, ERROR_CODES, mapDbError } from './errors';
import { canonicalJson, requestHash } from './idempotency';
import { problemBody, toApiError } from './problem.filter';

const pg = (code: string, message: string) => Object.assign(new Error(message), { code, severity: 'ERROR' });

describe('error codes', () => {
  it('match DB spec 10.2 plus invalid_query (ADR 0004), verification_conflict and suspension_conflict (ADR 0008), product_conflict (ADR 0009)', () => {
    expect(Object.fromEntries(Object.entries(ERROR_CODES).map(([k, v]) => [k, v.status]))).toEqual({
      invalid_query: 400,
      validation_failed: 422,
      unauthenticated: 401,
      forbidden: 403,
      verification_required: 403,
      organisation_required: 400,
      not_found: 404,
      stock_insufficient: 409,
      reservation_expired: 409,
      illegal_transition: 409,
      payment_in_progress: 409,
      auction_closed: 409,
      bid_below_decrement: 422,
      idempotency_conflict: 422,
      verification_conflict: 409,
      product_conflict: 409,
      suspension_conflict: 409,
      precondition_failed: 412,
      rate_limited: 429,
      internal_error: 500,
    });
  });
});

describe('mapDbError', () => {
  it('translates each guard message in the schema', () => {
    const cases: Array<[string, string]> = [
      ['insufficient stock for variant 6a1f0c2e-0000-4000-8000-000000000001', 'stock_insufficient'],
      ['reservation 6a1f0c2e-0000-4000-8000-000000000002 is not held', 'reservation_expired'],
      ['illegal order transition paid -> pending_payment', 'illegal_transition'],
      ['auction is not open', 'auction_closed'],
      ['bid must be at least 100 bp below your previous bid', 'bid_below_decrement'],
    ];
    for (const [message, code] of cases) expect(mapDbError(pg('P0001', message))?.code).toBe(code);
  });

  it('treats an RLS refusal or a missing grant as forbidden', () => {
    expect(mapDbError(pg('42501', 'new row violates row-level security policy for table "users"'))?.code).toBe('forbidden');
    expect(mapDbError(pg('42501', 'permission denied for table users'))?.code).toBe('forbidden');
  });

  it('hides anything else as internal_error and ignores non-database errors', () => {
    expect(mapDbError(pg('P0001', 'ledger transaction 1 is not balanced'))?.code).toBe('internal_error');
    expect(mapDbError(pg('23505', 'duplicate key value'))?.code).toBe('internal_error');
    expect(mapDbError(new Error('plain'))).toBeUndefined();
  });
});

describe('toApiError and problemBody', () => {
  it('maps Nest exceptions by status and never copies their message', () => {
    expect(toApiError(new NotFoundException('Cannot GET /x')).code).toBe('not_found');
    expect(toApiError(new BadRequestException('bad')).code).toBe('validation_failed');
    expect(toApiError(new Error('secret')).code).toBe('internal_error');
  });

  it('builds an RFC 9457 body with a relative type', () => {
    const body = problemBody(new ApiError('invalid_query', 'Check the filters.', [{ field: 'colour', code: 'unknown_parameter', message: 'm' }]), 'rid');
    expect(body).toEqual({
      type: '/problems/invalid_query',
      title: ERROR_CODES.invalid_query.title,
      status: 400,
      detail: 'Check the filters.',
      code: 'invalid_query',
      request_id: 'rid',
      errors: [{ field: 'colour', code: 'unknown_parameter', message: 'm' }],
    });
    expect(problemBody(new ApiError('forbidden'), 'rid')).not.toHaveProperty('errors');
  });
});

describe('request hashing', () => {
  it('ignores key order and undefined fields but not values', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }], e: undefined })).toBe('{"a":[{"c":3,"d":2}],"b":1}');
    expect(requestHash({ a: 1, b: 2 })).toBe(requestHash({ b: 2, a: 1 }));
    expect(requestHash({ a: 1 })).not.toBe(requestHash({ a: 2 }));
    expect(requestHash(undefined)).toBe(requestHash(null));
  });
});
