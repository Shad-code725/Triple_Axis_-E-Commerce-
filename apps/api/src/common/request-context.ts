import { AsyncLocalStorage } from 'node:async_hooks';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { Principal } from './session';

// One store per request: the correlation ID from the first middleware on, and the transaction's client
// while the handler runs (ADR 0004). Code deep in a module reads it instead of passing it down.
export interface RequestContext {
  requestId: string;
  db?: PoolClient;
}

export const requestContext = new AsyncLocalStorage<RequestContext>();

export function currentRequestId(): string | undefined {
  return requestContext.getStore()?.requestId;
}

// What the middleware and the access guard attach to the Express request.
export interface ApiRequest extends Request {
  requestId: string;
  principal?: Principal;
  orgId?: string;
  dbRole?: DbRole;
}

export type DbRole = 'app_public' | 'app_user' | 'app_service';
