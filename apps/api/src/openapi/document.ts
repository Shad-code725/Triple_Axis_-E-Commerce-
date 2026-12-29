import 'reflect-metadata';
import { HTTP_CODE_METADATA, INTERCEPTORS_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { z } from 'zod';
import { type AccessRule, ORGANISATION_HEADER } from '../common/access';
import { ERROR_CODES, type ErrorCode } from '../common/errors';
import { IDEMPOTENCY_HEADER, IdempotencyInterceptor } from '../common/idempotency';
import { listQueryFactory, type ListSpec, MAX_LIMIT } from '../common/pagination';
import { ZodBodyPipe } from '../common/validation';
import { CSRF_HEADER, SESSION_COOKIE } from '../sessions/session.service';
import type { AppRoute } from './routes';

// The OpenAPI 3.1 document (FR-INT-13, DB spec 10: "generated from the code and served at
// /api/v1/openapi.json"; Sprint 5 task 5). Everything here is read from the routes as registered: the path
// and method, the access rule (x-access, and the session it needs), path parameters, the list query of
// @ListParams, named @Query parameters, the zod schema of the body, the headers the conventions require
// (X-Organisation-Id, X-CSRF-Token, If-Match on PATCH and PUT, Idempotency-Key) and the problem answers
// that follow from them. Success bodies are not described yet: the routes return TypeScript types, not
// schemas (see docs/SPRINT-5.md, task 5).
type Json = Record<string, unknown>;

// Liveness and readiness sit outside the version prefix (DB spec 10.1).
const UNPREFIXED = new Set(['/healthz', '/readyz']);

interface RouteArg {
  index: number;
  data?: unknown;
  pipes?: unknown[];
  factory?: unknown;
}

const argsOf = (route: AppRoute): Array<{ type: number | 'custom'; arg: RouteArg }> => {
  const meta = (Reflect.getMetadata(ROUTE_ARGS_METADATA, route.controller, route.handler) ?? {}) as Record<string, RouteArg>;
  return Object.entries(meta).map(([key, arg]) => ({ type: key.includes('__customRouteArgs__') ? 'custom' : Number(key.split(':')[0]), arg }));
};

const jsonSchema = (schema: z.ZodType): Json => {
  const { $schema: _drop, ...rest } = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Json;
  return rest;
};

const problem = (code: ErrorCode): Json => ({ $ref: `#/components/responses/${code}` });

// The handler function, where Nest keeps the method-level metadata (HTTP code, interceptors).
const handlerOf = (route: AppRoute): object => (route.controller.prototype as Record<string, object>)[route.handler] ?? {};

function operation(route: AppRoute): Json {
  const rule = route.rule as AccessRule;
  const args = argsOf(route);
  const parameters: Json[] = [];
  const problems = new Set<ErrorCode>(['rate_limited']);

  for (const name of route.path.match(/:([A-Za-z_]+)/g) ?? []) {
    parameters.push({ name: name.slice(1), in: 'path', required: true, schema: { type: 'string' } });
    problems.add('not_found');
  }
  for (const { type, arg } of args) {
    if (type === 'custom' && arg.factory === listQueryFactory) {
      const spec = (arg.data ?? {}) as ListSpec;
      parameters.push({ name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, default: 25 } });
      parameters.push({ name: 'cursor', in: 'query', required: false, description: 'next_cursor from the previous page', schema: { type: 'string' } });
      for (const f of spec.filters ?? []) parameters.push({ name: f, in: 'query', required: false, schema: { type: 'string' } });
      if ((spec.sorts ?? []).length > 0) {
        parameters.push({ name: 'sort', in: 'query', required: false, schema: { type: 'string', enum: (spec.sorts ?? []).flatMap((s) => [s, `-${s}`]) } });
      }
      problems.add('invalid_query');
    } else if (type === RouteParamtypes.QUERY && typeof arg.data === 'string') {
      parameters.push({ name: arg.data, in: 'query', required: false, schema: { type: 'string' } });
      problems.add('validation_failed');
    }
  }

  const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(route.method);
  if (rule.kind === 'member') {
    parameters.push({ name: ORGANISATION_HEADER, in: 'header', required: true, schema: { type: 'string', format: 'uuid' } });
    problems.add('organisation_required').add('unauthenticated').add('forbidden');
    if (rule.verified) problems.add('verification_required');
  }
  if (rule.kind === 'signed_in' || rule.kind === 'staff') problems.add('unauthenticated').add('forbidden');
  if (unsafe) {
    // Required from a session (ADR 0007); a request without a session needs none.
    parameters.push({ name: CSRF_HEADER, in: 'header', required: rule.kind !== 'public' && rule.kind !== 'public_auth', schema: { type: 'string' } });
  }
  if (route.method === 'PATCH' || route.method === 'PUT') {
    parameters.push({ name: 'If-Match', in: 'header', required: true, description: 'The ETag of the resource as read (ADR 0004)', schema: { type: 'string' } });
    problems.add('precondition_failed');
  }
  const interceptors = (Reflect.getMetadata(INTERCEPTORS_METADATA, handlerOf(route)) ?? []) as unknown[];
  if (interceptors.includes(IdempotencyInterceptor)) {
    parameters.push({ name: IDEMPOTENCY_HEADER, in: 'header', required: true, schema: { type: 'string', format: 'uuid' } });
    problems.add('validation_failed').add('idempotency_conflict');
  }

  const op: Json = {
    operationId: route.name,
    tags: [route.path.split('/')[1] ?? ''],
    'x-access': rule,
    security: rule.kind === 'public' || rule.kind === 'public_auth' ? [] : [{ session: [] }],
  };
  if (parameters.length > 0) op.parameters = parameters;

  const body = args.find(({ type }) => type === RouteParamtypes.BODY)?.arg.pipes?.find((p): p is ZodBodyPipe<z.ZodType> => p instanceof ZodBodyPipe);
  if (body !== undefined) {
    op.requestBody = { required: true, content: { 'application/json': { schema: jsonSchema(body.schema) } } };
    problems.add('validation_failed');
  }

  const declared = Reflect.getMetadata(HTTP_CODE_METADATA, handlerOf(route)) as number | undefined;
  const status = declared ?? (route.method === 'POST' ? 201 : 200);
  const responses: Json = {
    [String(status)]: status === 204 ? { description: 'Done; no body.' } : { description: 'Success.' },
  };
  for (const code of [...problems].sort()) {
    const s = String(ERROR_CODES[code].status);
    // Several codes share a status (403 forbidden and verification_required): the first one names it.
    responses[s] ??= problem(code);
  }
  responses.default = problem('internal_error');
  op.responses = responses;
  return op;
}

export function openApiDocument(routes: AppRoute[]): Json {
  const paths: Record<string, Json> = {};
  for (const route of [...routes].sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))) {
    const path = route.path.replace(/:([A-Za-z_]+)/g, '{$1}');
    const item = (paths[path] ??= UNPREFIXED.has(route.path) ? { servers: [{ url: '/' }] } : {});
    item[route.method.toLowerCase()] = operation(route);
  }
  const responses = Object.fromEntries(
    (Object.keys(ERROR_CODES) as ErrorCode[]).map((code) => [
      code,
      { description: ERROR_CODES[code].title, content: { 'application/problem+json': { schema: { $ref: '#/components/schemas/Problem' } } } },
    ]),
  );
  return {
    openapi: '3.1.0',
    info: {
      title: 'Mercado Atlas API',
      version: '1',
      description: 'The internal REST API for the web app, the Business Console and the Enterprise Portal (FR-INT-13). Generated from the routes as registered. x-access is the access rule each route declares (ADR 0004).',
    },
    servers: [{ url: '/api/v1' }],
    paths,
    components: {
      securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: SESSION_COOKIE, description: 'Set by POST /auth/login (ADR 0007).' } },
      schemas: {
        Problem: {
          type: 'object',
          required: ['type', 'title', 'status', 'code', 'request_id'],
          properties: {
            type: { type: 'string' },
            title: { type: 'string' },
            status: { type: 'integer' },
            detail: { type: 'string' },
            code: { type: 'string', enum: Object.keys(ERROR_CODES) },
            request_id: { type: 'string', format: 'uuid' },
            errors: {
              type: 'array',
              items: { type: 'object', required: ['field', 'code', 'message'], properties: { field: { type: 'string' }, code: { type: 'string' }, message: { type: 'string' } } },
            },
          },
        },
      },
      responses,
    },
  };
}
