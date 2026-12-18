import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { ApiError } from '../common/errors';
import { type Cursor, type Page, toPage } from '../common/pagination';
import { currentDb } from '../db/database.service';
import type { CaseEventView, CaseStatus, DocumentView } from './verification.service';

// One case as the verification officer works it (FR-PLT-07, FR-PLT-43): the organisation, the SLA timers,
// what is missing, the documents with their check results, and what happened so far. The files themselves
// open through GET /staff/documents/{id}/file, which audits each view.
export interface QueueCase {
  id: string;
  organisation: { id: string; legal_name: string; kind: string; is_seller: boolean };
  level: 'basic' | 'full';
  status: CaseStatus;
  submitted_at: string;
  due_at: string;
  // Whole seconds, measured by the database clock at the time of the request.
  age_seconds: number;
  // Seconds until due_at; negative once the case is overdue.
  time_left_seconds: number;
  overdue: boolean;
  decided_at: string | null;
  decision_reason: string | null;
  missing: string[];
  documents: DocumentView[];
  events: CaseEventView[];
}

export type Decision = 'approved' | 'rejected' | 'needs_info';

const ISO = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const CASE_COLUMNS = `
  c.id, jsonb_build_object('id', o.id, 'legal_name', o.legal_name, 'kind', o.kind, 'is_seller', o.is_seller) AS organisation,
  c.level, c.status, ${ISO('c.submitted_at')} AS submitted_at, ${ISO('c.due_at')} AS due_at,
  floor(extract(epoch FROM now() - c.submitted_at))::bigint::text AS age_seconds,
  floor(extract(epoch FROM c.due_at - now()))::bigint::text AS time_left_seconds,
  (c.status = 'pending' AND c.due_at < now()) AS overdue,
  ${ISO('c.decided_at')} AS decided_at, c.decision_reason, identity.missing_documents(c.id) AS missing`;

type CaseRow = Omit<QueueCase, 'documents' | 'events' | 'age_seconds' | 'time_left_seconds'> & {
  age_seconds: string;
  time_left_seconds: string;
};

const WHY_NOT: Record<string, string> = {
  approved: 'This case is already approved.',
  rejected: 'This case is already rejected.',
};

// The officer's side of verification (DB spec 11.1: GET /staff/verification-cases and
// POST /staff/verification-cases/{id}/decision, Staff: verification officer). Staff routes run as
// app_service; the database still checks that the decider is a verification officer, that a rejection or a
// request for information has a reason, and that an approved case has everything it needs (migration 13).
@Injectable()
export class StaffVerificationService {
  constructor(private readonly audit: AuditService) {}

  // Cases waiting for an officer, the one due soonest first (FR-PLT-43, TC-PLT-43).
  async queue(limit: number, after: { due_at: string; id: string } | null): Promise<Page<QueueCase>> {
    const params: unknown[] = [limit + 1];
    let where = `c.status = 'pending'`;
    if (after !== null) {
      params.push(after.due_at, after.id);
      where += ` AND (c.due_at, c.id) > ($2::timestamptz, $3::uuid)`;
    }
    const rows = await currentDb().query<CaseRow>(
      `SELECT ${CASE_COLUMNS} FROM identity.verification_cases c JOIN identity.organisations o ON o.id = c.organisation_id
        WHERE ${where} ORDER BY c.due_at, c.id LIMIT $1`,
      params,
    );
    const cases = await this.complete(rows.rows);
    return toPage(cases, limit, (last): Cursor => ({ due_at: last.due_at, id: last.id }));
  }

  async get(id: string): Promise<QueueCase> {
    const rows = await currentDb().query<CaseRow>(
      `SELECT ${CASE_COLUMNS} FROM identity.verification_cases c JOIN identity.organisations o ON o.id = c.organisation_id WHERE c.id = $1`,
      [id],
    );
    const [one] = await this.complete(rows.rows);
    if (one === undefined) throw new ApiError('not_found');
    return one;
  }

  // Approve, reject with a reason, or ask the owner for more information (FR-PLT-07, TC-PLT-07). The
  // officer and the time are stored on the case; the decision is audited and published to the outbox in the
  // same transaction (DB spec realtime event verification.decided).
  async decide(id: string, officerId: string, decision: Decision, reason: string | null): Promise<QueueCase> {
    const db = currentDb();
    const locked = await db.query<{ status: CaseStatus; organisation_id: string; missing: string[] }>(
      `SELECT status, organisation_id, identity.missing_documents(id) AS missing FROM identity.verification_cases WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const c = locked.rows[0];
    if (c === undefined) throw new ApiError('not_found');
    // An officer never decides for an organisation they belong to (product owner, 18 December 2026). The
    // refusal is audited even though the request rolls back (ApiError.refusalAudit); migration 15 holds it too.
    const member = await db.query(`SELECT 1 FROM identity.memberships WHERE organisation_id = $1 AND user_id = $2 AND status = 'active'`, [
      c.organisation_id,
      officerId,
    ]);
    if ((member.rowCount ?? 0) > 0) {
      const refused = new ApiError('forbidden', 'You cannot decide a case for an organisation you belong to. Another officer must decide it.');
      refused.refusalAudit = {
        action: 'verification_case.decision_refused',
        subjectType: 'verification_case',
        subjectId: id,
        details: { organisation_id: c.organisation_id, decision, why: 'officer_is_member' },
      };
      throw refused;
    }
    if (c.status === 'approved' || c.status === 'rejected') throw new ApiError('verification_conflict', WHY_NOT[c.status]);
    if (c.status === 'needs_info' && decision !== 'rejected') {
      throw new ApiError('verification_conflict', 'The owner has been asked for more information; the case can only be rejected until they resubmit.');
    }
    if (decision === 'approved' && c.missing.length > 0) {
      throw new ApiError('verification_conflict', `The case cannot be approved while it lacks: ${c.missing.join(', ')}.`);
    }
    await db.query(`UPDATE identity.verification_cases SET status = $2, decided_by = $3, decision_reason = $4 WHERE id = $1`, [
      id,
      decision,
      officerId,
      reason,
    ]);
    await this.audit.record({
      action: 'verification_case.decided',
      subjectType: 'verification_case',
      subjectId: id,
      details: { organisation_id: c.organisation_id, status: decision, reason },
    });
    await db.query(
      `INSERT INTO platform.outbox (aggregate_type, aggregate_id, event_type, payload) VALUES ('verification_case', $1, 'verification.decided', $2)`,
      [id, JSON.stringify({ case_id: id, org_id: c.organisation_id, status: decision })],
    );
    return this.get(id);
  }

  private async complete(rows: CaseRow[]): Promise<QueueCase[]> {
    if (rows.length === 0) return [];
    const db = currentDb();
    const ids = rows.map((r) => r.id);
    const documents = await db.query<DocumentView & { case_id: string }>(
      `SELECT case_id, id, doc_type, content_type, size_bytes::int AS size_bytes, scan_status, scan_detail,
              to_char(expires_on, 'YYYY-MM-DD') AS expires_on, ${ISO('uploaded_at')} AS uploaded_at, ${ISO('checked_at')} AS checked_at
         FROM identity.documents WHERE case_id = ANY($1::uuid[]) ORDER BY uploaded_at, id`,
      [ids],
    );
    const events = await db.query<CaseEventView & { case_id: string }>(
      `SELECT case_id, action, reason, ${ISO('occurred_at')} AS occurred_at
         FROM identity.verification_case_events WHERE case_id = ANY($1::uuid[]) ORDER BY id`,
      [ids],
    );
    return rows.map(({ age_seconds, time_left_seconds, ...r }) => ({
      ...r,
      age_seconds: Number(age_seconds),
      time_left_seconds: Number(time_left_seconds),
      documents: documents.rows.filter((d) => d.case_id === r.id).map(({ case_id: _c, ...d }) => d),
      events: events.rows.filter((e) => e.case_id === r.id).map(({ case_id: _c, ...e }) => e),
    }));
  }
}
