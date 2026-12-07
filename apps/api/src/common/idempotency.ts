import { createHash } from 'node:crypto';
import {
  applyDecorators,
  type CallHandler,
  type ExecutionContext,
  HttpStatus,
  Injectable,
  type NestInterceptor,
  UseInterceptors,
} from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import type { Response } from 'express';
import { isUuid } from '@mercado-atlas/shared';
import { from, lastValueFrom, type Observable } from 'rxjs';
import { currentDb } from '../db/database.service';
import { ApiError } from './errors';
import type { ApiRequest } from './request-context';

export const IDEMPOTENCY_HEADER = 'Idempotency-Key';
export const REPLAY_HEADER = 'Idempotent-Replay';

// Key order does not change the meaning of a JSON body, so it does not change the hash either.
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function requestHash(body: unknown): string {
  return createHash('sha256').update(canonicalJson(body ?? null)).digest('hex');
}

interface StoredKey {
  route: string;
  request_hash: string;
  response_status: number | null;
  response_body: unknown;
}

// ADR 0004 "Idempotent routes". The key row is written in the request's own transaction, so a failed
// request takes its key with it and the client may retry; a committed one is replayed, never re-run.
// An expired key (24 hours, migration 08) is taken over as if new.
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return from(this.run(context, next));
  }

  private async run(context: ExecutionContext, next: CallHandler): Promise<unknown> {
    const req = context.switchToHttp().getRequest<ApiRequest>();
    const res = context.switchToHttp().getResponse<Response>();
    const userId = req.principal?.userId;
    if (userId === undefined) throw new ApiError('unauthenticated');

    const key = req.get(IDEMPOTENCY_HEADER);
    if (key === undefined || !isUuid(key)) {
      throw new ApiError('validation_failed', undefined, [
        { field: IDEMPOTENCY_HEADER, code: key === undefined ? 'required' : 'invalid_uuid', message: `${IDEMPOTENCY_HEADER} must be a uuid.` },
      ]);
    }
    const route = `${req.method} ${req.originalUrl.split('?')[0]}`;
    const hash = requestHash(req.body);
    const db = currentDb();

    // Waits on a concurrent request holding the same key, then sees its outcome.
    const claimed = await db.query(
      `INSERT INTO platform.idempotency_keys (user_id, idempotency_key, route, request_hash)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, idempotency_key) DO UPDATE
         SET route = EXCLUDED.route, request_hash = EXCLUDED.request_hash,
             response_status = NULL, response_body = NULL, created_at = now(), expires_at = now() + interval '24 hours'
         WHERE platform.idempotency_keys.expires_at <= now()
       RETURNING 1`,
      [userId, key.toLowerCase(), route, hash],
    );

    if (claimed.rowCount === 0) {
      const { rows } = await db.query<StoredKey>(
        `SELECT route, request_hash, response_status, response_body
           FROM platform.idempotency_keys WHERE user_id = $1 AND idempotency_key = $2`,
        [userId, key.toLowerCase()],
      );
      const stored = rows[0];
      if (stored === undefined || stored.response_status === null || stored.route !== route || stored.request_hash !== hash) {
        throw new ApiError('idempotency_conflict');
      }
      res.setHeader(REPLAY_HEADER, 'true');
      return stored.response_body;
    }

    const body: unknown = await lastValueFrom(next.handle(), { defaultValue: undefined });
    const status =
      (Reflect.getMetadata(HTTP_CODE_METADATA, context.getHandler()) as number | undefined) ??
      (req.method === 'POST' ? HttpStatus.CREATED : HttpStatus.OK);
    await db.query(
      `UPDATE platform.idempotency_keys SET response_status = $3, response_body = $4::jsonb
        WHERE user_id = $1 AND idempotency_key = $2`,
      [userId, key.toLowerCase(), status, JSON.stringify(body ?? null)],
    );
    return body;
  }
}

// Marks checkout, payment initiation, refunds, bids, awards and purchase orders (DB spec 10.1).
// Replays answer with the route's own status code, which is the one the first response had: only
// successful responses are stored.
export const Idempotent = () => applyDecorators(UseInterceptors(IdempotencyInterceptor));
