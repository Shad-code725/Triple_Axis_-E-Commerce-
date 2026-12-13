import { AsyncLocalStorage } from 'node:async_hooks';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { FoundSession } from '../sessions/session.service';
import type { Principal } from './session';

// One store per request: the correlation ID from the first middleware on, and while the handler runs the
// transaction's client and the caller it acts for (ADR 0004). Code deep in a module reads it instead of
// passing it down.
export interface RequestContext {
  requestId: string;
  db?: PoolClient;
  userId?: string;
  orgId?: string;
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
  authSession?: FoundSession;
}

export type DbRole = 'app_public' | 'app_user' | 'app_service';
