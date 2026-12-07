import { randomUUID } from 'node:crypto';
import type { NextFunction, Response } from 'express';
import { isUuid } from '@mercado-atlas/shared';
import { type ApiRequest, requestContext } from './request-context';

export const REQUEST_ID_HEADER = 'X-Request-Id';

// ADR 0004 decision 3: keep an incoming uuid so a browser trace joins the server's, otherwise mint one.
// Runs before routing, so 404s and body-parser failures carry the ID too.
export function requestIdMiddleware(req: ApiRequest, res: Response, next: NextFunction): void {
  const incoming = req.get(REQUEST_ID_HEADER);
  const requestId = incoming !== undefined && isUuid(incoming) ? incoming.toLowerCase() : randomUUID();
  req.requestId = requestId;
  res.setHeader(REQUEST_ID_HEADER, requestId);
  requestContext.run({ requestId }, next);
}
