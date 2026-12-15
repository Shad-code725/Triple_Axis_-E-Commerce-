import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { ApiError } from '../common/errors';
import { currentDb } from '../db/database.service';
import { SessionService } from '../sessions/session.service';

export type SuspensionAction = 'suspend' | 'restore';

export interface SuspensionView {
  id: string;
  // The organisation's verification status or the person's account status after the change.
  status: string;
  suspended_at: string | null;
  suspension_reason: string | null;
}

const ISO = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const SUBJECTS = {
  organisation: {
    table: 'identity.organisations',
    status: 'verification_status',
    suspend: 'identity.suspend_organisation',
    restore: 'identity.restore_organisation',
    already: 'This organisation is already suspended.',
    notSuspended: 'This organisation is not suspended.',
  },
  user: {
    table: 'identity.users',
    status: 'status',
    suspend: 'identity.suspend_user',
    restore: 'identity.restore_user',
    already: 'This account is already suspended.',
    notSuspended: 'This account is not suspended.',
  },
} as const;

type Subject = keyof typeof SUBJECTS;

// Suspend and restore (FR-PLT-13, TC-PLT-13; ADR 0008). Staff routes run as app_service; the definer
// functions of migration 13 check again that the actor is an admin and that there is a reason, keep the
// status an organisation returns to, and append each step to identity.suspensions.
@Injectable()
export class SuspensionService {
  constructor(
    private readonly audit: AuditService,
    private readonly sessions: SessionService,
  ) {}

  async change(subject: Subject, id: string, adminId: string, action: SuspensionAction, reason: string): Promise<SuspensionView> {
    const s = SUBJECTS[subject];
    if (subject === 'user' && action === 'suspend' && id === adminId) {
      throw new ApiError('forbidden', 'You cannot suspend your own account.');
    }
    const db = currentDb();
    const found = await db.query(`SELECT 1 FROM ${s.table} WHERE id = $1 FOR UPDATE`, [id]);
    if ((found.rowCount ?? 0) === 0) throw new ApiError('not_found');
    const done = await db.query<{ ok: boolean }>(`SELECT ${action === 'suspend' ? s.suspend : s.restore}($1, $2, $3) AS ok`, [id, reason, adminId]);
    if (done.rows[0]?.ok !== true) throw new ApiError('suspension_conflict', action === 'suspend' ? s.already : s.notSuspended);
    await this.audit.record({
      action: `${subject}.${action === 'suspend' ? 'suspended' : 'restored'}`,
      subjectType: subject,
      subjectId: id,
      details: { reason },
    });
    // A suspended person is signed out everywhere at once (ADR 0007); the session check refuses them anyway.
    if (subject === 'user' && action === 'suspend') await this.sessions.endAll(id);
    const rows = await db.query<SuspensionView>(
      `SELECT id, ${s.status} AS status, ${ISO('suspended_at')} AS suspended_at, suspension_reason FROM ${s.table} WHERE id = $1`,
      [id],
    );
    const view = rows.rows[0];
    if (view === undefined) throw new ApiError('internal_error');
    return view;
  }
}
