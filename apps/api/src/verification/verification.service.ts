import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { ApiError } from '../common/errors';
import { currentDb } from '../db/database.service';
import { DocumentIntake } from '../documents/intake.service';

export type CaseStatus = 'pending' | 'needs_info' | 'approved' | 'rejected';
export type DocType = 'registration' | 'tin' | 'owner_id' | 'premises_photo' | 'authorisation_letter';

// What the owner sees of a document: its type, dates and check result, never the file (ADR 0008).
export interface DocumentView {
  id: string;
  doc_type: DocType;
  content_type: string | null;
  size_bytes: number | null;
  scan_status: 'quarantined' | 'clean' | 'refused';
  scan_detail: string | null;
  expires_on: string | null;
  uploaded_at: string;
  checked_at: string | null;
}

// What happened, without the staff member's identity.
export interface CaseEventView {
  action: 'submitted' | 'info_requested' | 'resubmitted' | 'approved' | 'rejected';
  reason: string | null;
  occurred_at: string;
}

export interface CaseView {
  id: string;
  organisation_id: string;
  level: 'basic' | 'full';
  status: CaseStatus;
  submitted_at: string;
  due_at: string;
  decided_at: string | null;
  decision_reason: string | null;
  // What the case still lacks: document types, and "shop_location" for a seller without district and sector.
  missing: string[];
  documents: DocumentView[];
  events: CaseEventView[];
}

const ISO = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const OPEN: readonly CaseStatus[] = ['pending', 'needs_info'];

interface OrgRow {
  verification_status: string;
  level: 'basic' | 'full';
  required: string[];
}

// The owner's side of verification (FR-PLT-07, FR-PLT-08; DB spec 11.1; ADR 0008). Runs as app_user:
// row-level security shows cases, documents and their history to the organisation's owner only, and the
// database guards the case's state machine whatever this code does (migration 13).
@Injectable()
export class VerificationService {
  constructor(
    private readonly intake: DocumentIntake,
    private readonly audit: AuditService,
  ) {}

  private async organisation(orgId: string): Promise<OrgRow> {
    const rows = await currentDb().query<OrgRow>(
      `SELECT o.verification_status, identity.verification_level_for(o.kind, o.is_seller) AS level,
              ARRAY(SELECT jsonb_array_elements_text(s.setting_value -> identity.verification_profile(o.kind, o.is_seller))) AS required
         FROM identity.organisations o, platform.settings s
        WHERE o.id = $1 AND s.setting_key = 'verification.required_documents'
          FOR UPDATE OF o`,
      [orgId],
    );
    const row = rows.rows[0];
    if (row === undefined) throw new ApiError('not_found');
    return row;
  }

  async submit(orgId: string, level: 'basic' | 'full' | undefined): Promise<CaseView> {
    const org = await this.organisation(orgId);
    if (level !== undefined && level !== org.level) {
      throw new ApiError('validation_failed', undefined, [
        { field: 'level', code: 'wrong_level', message: `This organisation is verified at the ${org.level} level.` },
      ]);
    }
    if (!['unverified', 'rejected'].includes(org.verification_status)) {
      const why: Record<string, string> = {
        pending: 'A verification case is already open for this organisation.',
        verified: 'This organisation is already verified.',
        suspended: 'This organisation is suspended. Contact support.',
      };
      throw new ApiError('verification_conflict', why[org.verification_status] ?? `The organisation is ${org.verification_status}.`);
    }
    const inserted = await currentDb().query<{ id: string }>(
      `INSERT INTO identity.verification_cases (organisation_id, level) VALUES ($1, $2) RETURNING id`,
      [orgId, org.level],
    );
    const id = inserted.rows[0]?.id ?? '';
    await this.audit.record({ action: 'verification_case.submitted', subjectType: 'verification_case', subjectId: id, details: { organisation_id: orgId, level: org.level } });
    return this.get(id);
  }

  async get(id: string): Promise<CaseView> {
    const db = currentDb();
    const rows = await db.query<Omit<CaseView, 'missing' | 'documents' | 'events'>>(
      `SELECT id, organisation_id, level, status, ${ISO('submitted_at')} AS submitted_at, ${ISO('due_at')} AS due_at,
              ${ISO('decided_at')} AS decided_at, decision_reason
         FROM identity.verification_cases WHERE id = $1`,
      [id],
    );
    const row = rows.rows[0];
    if (row === undefined) throw new ApiError('not_found');
    const missing = await db.query<{ missing: string[] }>('SELECT identity.missing_documents($1) AS missing', [id]);
    const documents = await db.query<DocumentView>(
      `SELECT id, doc_type, content_type, size_bytes::int AS size_bytes, scan_status, scan_detail,
              to_char(expires_on, 'YYYY-MM-DD') AS expires_on, ${ISO('uploaded_at')} AS uploaded_at, ${ISO('checked_at')} AS checked_at
         FROM identity.documents WHERE case_id = $1 ORDER BY uploaded_at, id`,
      [id],
    );
    const events = await db.query<CaseEventView>(
      `SELECT action, reason, ${ISO('occurred_at')} AS occurred_at FROM identity.verification_case_events WHERE case_id = $1 ORDER BY id`,
      [id],
    );
    return { ...row, missing: missing.rows[0]?.missing ?? [], documents: documents.rows, events: events.rows };
  }

  // Records an upload against an open case. The file is checked afterwards by the platform
  // (DocumentChecker); until then it is quarantined and does not count.
  async attach(
    caseId: string,
    orgId: string,
    userId: string,
    b: { doc_type: DocType; storage_key: string; sha256: string; expires_on?: string | undefined },
  ): Promise<DocumentView> {
    const c = await this.get(caseId);
    if (!OPEN.includes(c.status)) throw new ApiError('verification_conflict', `Documents can be added to an open case only; this one is ${c.status}.`);
    const org = await this.organisation(orgId);
    if (!org.required.includes(b.doc_type)) {
      throw new ApiError('validation_failed', undefined, [
        { field: 'doc_type', code: 'not_required', message: `This organisation's verification does not take a ${b.doc_type} document.` },
      ]);
    }
    if (!this.intake.ownsUpload(userId, b.storage_key)) {
      throw new ApiError('validation_failed', undefined, [
        { field: 'storage_key', code: 'unknown_upload', message: 'Use the storage_key that POST /uploads gave you.' },
      ]);
    }
    const db = currentDb();
    const dup = await db.query('SELECT 1 FROM identity.documents WHERE case_id = $1 AND storage_key = $2', [caseId, b.storage_key]);
    if ((dup.rowCount ?? 0) > 0) {
      throw new ApiError('validation_failed', undefined, [{ field: 'storage_key', code: 'already_attached', message: 'This upload is already attached.' }]);
    }
    const inserted = await db.query<{ id: string }>(
      `INSERT INTO identity.documents (case_id, doc_type, storage_key, sha256, expires_on) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [caseId, b.doc_type, b.storage_key, b.sha256.toLowerCase(), b.expires_on ?? null],
    );
    const id = inserted.rows[0]?.id ?? '';
    await this.audit.record({ action: 'document.attached', subjectType: 'document', subjectId: id, details: { case_id: caseId, doc_type: b.doc_type } });
    const view = (await this.get(caseId)).documents.find((d) => d.id === id);
    if (view === undefined) throw new ApiError('internal_error');
    return view;
  }

  // The owner answers a request for more information: the case goes back to the queue (ADR 0008).
  async resubmit(caseId: string): Promise<CaseView> {
    const c = await this.get(caseId);
    if (c.status !== 'needs_info') throw new ApiError('verification_conflict', `Only a case waiting for more information can be resubmitted; this one is ${c.status}.`);
    const done = await currentDb().query<{ ok: boolean }>('SELECT identity.resubmit_case($1) AS ok', [caseId]);
    if (done.rows[0]?.ok !== true) throw new ApiError('not_found');
    await this.audit.record({ action: 'verification_case.resubmitted', subjectType: 'verification_case', subjectId: caseId });
    return this.get(caseId);
  }
}
