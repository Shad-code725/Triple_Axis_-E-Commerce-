import { Controller, Get, Query } from '@nestjs/common';
import { isUuid, parseUtcIso } from '@mercado-atlas/shared';
import { Staff } from '../common/access';
import { ApiError, type FieldError } from '../common/errors';
import { type Page, parseListQuery, toPage } from '../common/pagination';
import { currentDb } from '../db/database.service';

export interface AuditRow {
  id: string;
  occurred_at: string;
  actor_user_id: string | null;
  actor_org_id: string | null;
  action: string;
  subject_type: string;
  subject_id: string | null;
  details: Record<string, unknown>;
  prev_hash: string | null;
  row_hash: string;
}

export interface AuditIntegrity {
  intact: boolean;
  first_broken_id: string | null;
  rows_checked: number;
  checked_at: string;
}

const UUID_FILTERS = ['subject_id', 'actor_user_id', 'actor_org_id'] as const;
const TIME_FILTERS = ['occurred_from', 'occurred_to'] as const;
const FILTERS = ['subject_type', 'action', ...UUID_FILTERS, ...TIME_FILTERS] as const;

interface DbAuditRow extends Omit<AuditRow, 'occurred_at'> {
  occurred_at: Date;
}

function isUtcTime(value: string): boolean {
  try {
    return !Number.isNaN(parseUtcIso(value).getTime());
  } catch {
    return false;
  }
}

// DB spec 11 (admin): GET /staff/audit-log and GET /staff/audit-log/integrity, for admins only.
// Reads run as app_service, the only role that may see the log (07_rls.sql).
@Controller('staff/audit-log')
@Staff(['admin'])
export class AuditLogController {
  // Search by subject, actor and time, newest first. occurred_from is inclusive, occurred_to exclusive.
  @Get()
  async search(@Query() query: Record<string, unknown>): Promise<Page<AuditRow>> {
    const list = parseListQuery(query, { filters: FILTERS });
    const f = list.filters;
    const errors: FieldError[] = [];
    for (const name of UUID_FILTERS) {
      const value = f[name];
      if (value !== undefined && !isUuid(value)) errors.push({ field: name, code: 'invalid_uuid', message: `${name} must be a uuid.` });
    }
    for (const name of TIME_FILTERS) {
      const value = f[name];
      if (value !== undefined && !isUtcTime(value)) {
        errors.push({ field: name, code: 'invalid_time', message: `${name} must be ISO 8601 in UTC with a trailing Z.` });
      }
    }
    const cursorId = list.cursor?.id;
    if (list.cursor !== null && (typeof cursorId !== 'string' || !/^\d{1,18}$/.test(cursorId))) {
      errors.push({ field: 'cursor', code: 'malformed', message: 'cursor is not one this API issued.' });
    }
    if (errors.length > 0) throw new ApiError('invalid_query', undefined, errors);

    const where: string[] = [];
    const params: unknown[] = [];
    const add = (column: string, op: string, value: unknown, cast = '') => {
      params.push(value);
      where.push(`${column} ${op} $${params.length}${cast}`);
    };
    if (f.subject_type !== undefined) add('subject_type', '=', f.subject_type);
    if (f.subject_id !== undefined) add('subject_id', '=', f.subject_id);
    if (f.action !== undefined) add('action', '=', f.action);
    if (f.actor_user_id !== undefined) add('actor_user_id', '=', f.actor_user_id);
    if (f.actor_org_id !== undefined) add('actor_org_id', '=', f.actor_org_id);
    if (f.occurred_from !== undefined) add('occurred_at', '>=', f.occurred_from, '::timestamptz');
    if (f.occurred_to !== undefined) add('occurred_at', '<', f.occurred_to, '::timestamptz');
    if (typeof cursorId === 'string') add('id', '<', cursorId, '::bigint');
    params.push(list.limit + 1);

    const { rows } = await currentDb().query<DbAuditRow>(
      `SELECT id::text AS id, occurred_at, actor_user_id, actor_org_id, action, subject_type, subject_id, details,
              encode(prev_hash, 'hex') AS prev_hash, encode(row_hash, 'hex') AS row_hash
         FROM platform.audit_log
        ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY id DESC
        LIMIT $${params.length}`,
      params,
    );
    const data = rows.map((r) => ({ ...r, occurred_at: r.occurred_at.toISOString() }));
    return toPage(data, list.limit, (last) => ({ id: last.id }));
  }

  // NFR-SEC-06, TC-NFR-SEC-06: recomputes the chain and names the first row that does not match.
  @Get('integrity')
  async integrity(): Promise<AuditIntegrity> {
    const { rows } = await currentDb().query<{ first_break: string | null; rows_checked: number; checked_at: Date }>(
      `SELECT platform.audit_first_break()::text AS first_break,
              (SELECT count(*)::int FROM platform.audit_log) AS rows_checked,
              now() AS checked_at`,
    );
    const r = rows[0];
    if (r === undefined) throw new Error('integrity query returned no row');
    return {
      intact: r.first_break === null,
      first_broken_id: r.first_break,
      rows_checked: r.rows_checked,
      checked_at: r.checked_at.toISOString(),
    };
  }
}
