import { Injectable } from '@nestjs/common';
import { isUuid } from '@mercado-atlas/shared';
import type { PoolClient } from 'pg';
import { requestContext } from '../common/request-context';
import { currentDb } from '../db/database.service';

// Actions read <subject>.<verb>, for example organisation.verified or order.refunded.
const ACTION = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const SUBJECT_TYPE = /^[a-z][a-z0-9_]*$/;

export interface AuditEntry {
  action: string;
  subjectType: string;
  subjectId?: string | null;
  // What a reviewer needs to understand the action: ids, old and new values, the written reason.
  // Keep personal data out (DPPL): refer to people by id, never by name, phone or email.
  details?: Record<string, unknown>;
}

// FR-PLT-45: every privileged action writes an audit row. A module calls record() inside the request,
// so the row commits or rolls back with the change it describes. The actor is the caller the access guard
// settled, the organisation is the one X-Organisation-Id chose, and details carry the request ID (DB spec
// 10.1, Tracing). The database sets the time and the hashes (09_audit_hash.sql).
@Injectable()
export class AuditService {
  async record(entry: AuditEntry): Promise<void> {
    const ctx = requestContext.getStore();
    await writeAudit(currentDb(), { userId: ctx?.userId, orgId: ctx?.orgId, requestId: ctx?.requestId }, entry);
  }
}

// The one place an audit row is written: record() inside the request, and the transaction interceptor for
// a refusal it writes after the request rolled back.
export async function writeAudit(
  db: Pick<PoolClient, 'query'>,
  actor: { userId?: string | undefined; orgId?: string | undefined; requestId?: string | undefined },
  entry: AuditEntry,
): Promise<void> {
  if (!ACTION.test(entry.action)) throw new Error(`audit action ${entry.action} must read <subject>.<verb>`);
  if (!SUBJECT_TYPE.test(entry.subjectType)) throw new Error(`audit subject type ${entry.subjectType} is not snake_case`);
  if (entry.subjectId !== undefined && entry.subjectId !== null && !isUuid(entry.subjectId)) throw new Error(`audit subject id ${entry.subjectId} is not a uuid`);
  const details = { ...(entry.details ?? {}), request_id: actor.requestId ?? null };
  // No RETURNING: app_user may write audit rows but not read them back (07_rls.sql).
  await db.query(
    `INSERT INTO platform.audit_log (actor_user_id, actor_org_id, action, subject_type, subject_id, details)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [actor.userId ?? null, actor.orgId ?? null, entry.action, entry.subjectType, entry.subjectId ?? null, JSON.stringify(details)],
  );
}
