import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { ApiError, type FieldError } from './errors';

// DB spec 10.1: ?limit=25&cursor=..., at most 100; plain filter parameters; sort=-field; unknown filters
// are refused. ADR 0004 decision 2: every refusal here is 400 invalid_query naming the parameter.
export const DEFAULT_LIMIT = 25;
export const MAX_LIMIT = 100;

export type Cursor = Record<string, string | number | boolean | null>;

export interface ListSpec {
  filters?: readonly string[];
  sorts?: readonly string[];
  defaultSort?: string;
}

export interface Sort {
  field: string;
  direction: 'asc' | 'desc';
}

export interface ListQuery {
  limit: number;
  cursor: Cursor | null;
  filters: Record<string, string>;
  sort: Sort | null;
}

export interface Page<T> {
  data: T[];
  page: { next_cursor: string | null; has_more: boolean };
}

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeCursor(raw: string): Cursor | null {
  if (!/^[A-Za-z0-9_-]{1,2048}$/.test(raw)) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    for (const v of Object.values(value)) {
      if (v !== null && !['string', 'number', 'boolean'].includes(typeof v)) return null;
    }
    return value as Cursor;
  } catch {
    return null;
  }
}

function parseSort(raw: string, allowed: readonly string[]): Sort | null {
  const direction = raw.startsWith('-') ? 'desc' : 'asc';
  const field = raw.replace(/^[-+]/, '');
  return allowed.includes(field) ? { field, direction } : null;
}

export function parseListQuery(query: Record<string, unknown>, spec: ListSpec = {}): ListQuery {
  const filters = spec.filters ?? [];
  const sorts = spec.sorts ?? [];
  const errors: FieldError[] = [];
  const result: ListQuery = { limit: DEFAULT_LIMIT, cursor: null, filters: {}, sort: null };

  for (const [name, value] of Object.entries(query)) {
    if (typeof value !== 'string') {
      errors.push({ field: name, code: 'repeated', message: `${name} may appear once.` });
      continue;
    }
    if (name === 'limit') {
      const n = /^\d{1,3}$/.test(value) ? Number(value) : NaN;
      if (Number.isInteger(n) && n >= 1 && n <= MAX_LIMIT) result.limit = n;
      else errors.push({ field: name, code: 'out_of_range', message: `limit must be a whole number from 1 to ${MAX_LIMIT}.` });
    } else if (name === 'cursor') {
      const cursor = decodeCursor(value);
      if (cursor !== null) result.cursor = cursor;
      else errors.push({ field: name, code: 'malformed', message: 'cursor is not one this API issued.' });
    } else if (name === 'sort' && sorts.length > 0) {
      const sort = parseSort(value, sorts);
      if (sort !== null) result.sort = sort;
      else errors.push({ field: name, code: 'unknown_sort', message: `sort must be one of ${sorts.join(', ')}, optionally prefixed with -.` });
    } else if (filters.includes(name)) {
      result.filters[name] = value;
    } else {
      errors.push({ field: name, code: 'unknown_parameter', message: `${name} is not a filter of this list.` });
    }
  }
  if (errors.length > 0) throw new ApiError('invalid_query', undefined, errors);
  if (result.sort === null && spec.defaultSort !== undefined) result.sort = parseSort(spec.defaultSort, [spec.defaultSort.replace(/^[-+]/, '')]);
  return result;
}

// Callers fetch limit + 1 rows; the extra row only says whether another page exists.
export function toPage<T>(rows: T[], limit: number, cursorOf: (last: T) => Cursor): Page<T> {
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  const last = data[data.length - 1];
  return {
    data,
    page: { next_cursor: hasMore && last !== undefined ? encodeCursor(cursorOf(last)) : null, has_more: hasMore },
  };
}

// A list route's query (DB spec 10.1), parsed before the handler runs. Declared on the parameter so the
// OpenAPI document (src/openapi) can list the route's cursor, limit, filters and sort.
export const listQueryFactory = (spec: ListSpec | undefined, ctx: ExecutionContext): ListQuery =>
  parseListQuery(ctx.switchToHttp().getRequest<{ query: Record<string, unknown> }>().query, spec ?? {});
export const ListParams = createParamDecorator(listQueryFactory);
