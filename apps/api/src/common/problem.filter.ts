import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { ApiError, ERROR_CODES, type ErrorCode, type FieldError, mapDbError } from './errors';
import type { ApiRequest } from './request-context';

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

export interface ProblemBody {
  type: string;
  title: string;
  status: number;
  detail?: string;
  code: ErrorCode;
  request_id: string;
  errors?: FieldError[];
}

const STATUS_CODES: Record<number, ErrorCode> = {
  400: 'validation_failed',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  405: 'not_found',
  412: 'precondition_failed',
  413: 'validation_failed',
  415: 'validation_failed',
  422: 'validation_failed',
  429: 'rate_limited',
};

// Turns any thrown value into the stable error the client sees. Raw messages from Nest, Express or
// PostgreSQL never reach the body; they are logged with the request ID instead.
export function toApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  const fromDb = mapDbError(e);
  if (fromDb !== undefined) return fromDb;
  if (e instanceof HttpException) return new ApiError(STATUS_CODES[e.getStatus()] ?? 'internal_error');
  // Express body-parser failures (malformed JSON, body too large) carry a status but are not HttpExceptions.
  if (typeof e === 'object' && e !== null && 'type' in e && typeof e.type === 'string') {
    const status = (e as { status?: unknown }).status;
    if (typeof status === 'number' && STATUS_CODES[status] !== undefined) return new ApiError(STATUS_CODES[status]);
  }
  return new ApiError('internal_error');
}

export function problemBody(error: ApiError, requestId: string): ProblemBody {
  const body: ProblemBody = {
    type: `/problems/${error.code}`,
    title: ERROR_CODES[error.code].title,
    status: error.status,
    code: error.code,
    request_id: requestId,
  };
  if (error.detail !== undefined) body.detail = error.detail;
  if (error.errors !== undefined && error.errors.length > 0) body.errors = error.errors;
  return body;
}

@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('Problem');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<ApiRequest>();
    const res = http.getResponse<Response>();
    const error = toApiError(exception);
    if (error.status >= 500) {
      const reason = exception instanceof Error ? (exception.stack ?? exception.message) : String(exception);
      this.logger.error(`request ${req.requestId} ${req.method} ${req.originalUrl}: ${reason}`);
    }
    if (res.headersSent) return;
    if (error.retryAfterSeconds !== undefined) res.setHeader('Retry-After', String(error.retryAfterSeconds));
    res.status(error.status).type(PROBLEM_CONTENT_TYPE).send(JSON.stringify(problemBody(error, req.requestId)));
  }
}
