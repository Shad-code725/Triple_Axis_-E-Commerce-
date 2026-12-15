import { Injectable } from '@nestjs/common';
import { isUuid } from '@mercado-atlas/shared';
import { AuditService } from '../audit/audit.service';
import { ApiError, type FieldError } from '../common/errors';
import { type Cursor, type Page, toPage } from '../common/pagination';
import type { MemberRole } from '../common/session';
import { currentDb } from '../db/database.service';

// Organisations and their members (DB spec 11.1, FR-PLT-04, ADR 0007). Every query runs as app_user under
// row-level security; the definer functions of 12_organisations.sql do what app_user may not: create an
// organisation, look an invitee up by contact, and let an invitee answer.
export type OrganisationKind = 'business' | 'enterprise';

export interface OrganisationView {
  id: string;
  kind: OrganisationKind;
  is_seller: boolean;
  seller_tier: string | null;
  legal_name: string;
  trade_name: string | null;
  district: string | null;
  sector: string | null;
  address_note: string | null;
  verification_status: string;
  verified_at: string | null;
  // Set while the organisation is suspended, so its members see when and why (ADR 0008).
  suspended_at: string | null;
  suspension_reason: string | null;
  // The latest verification case. Only the owner sees it (row-level security); other members get null.
  verification_case: { id: string; status: string } | null;
  created_at: string;
}

export interface ProfileFields {
  legal_name?: string | undefined;
  trade_name?: string | null | undefined;
  district?: string | null | undefined;
  sector?: string | null | undefined;
  address_note?: string | null | undefined;
}

export interface MemberView {
  membership_id: string;
  user_id: string;
  full_name: string;
  role: MemberRole;
  spend_limit: number | null;
  status: 'invited' | 'active';
  created_at: string;
}

export interface InvitationView {
  membership_id: string;
  organisation_id: string;
  organisation_name: string;
  kind: OrganisationKind;
  is_seller: boolean;
  role: MemberRole;
  spend_limit: number | null;
  invited_at: string;
}

// Mirrors identity.role_fits in 12_organisations.sql, so a misfit is a field error, not a database refusal.
export function rolesFor(kind: OrganisationKind, isSeller: boolean): readonly MemberRole[] {
  if (kind === 'enterprise') return ['owner', 'requester', 'approver', 'procurement_officer', 'finance_viewer'];
  if (isSeller) return ['owner', 'manager', 'stock_clerk', 'finance', 'buyer', 'accountant'];
  return ['owner', 'buyer', 'accountant'];
}

const ISO = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const ORGANISATION_COLUMNS = `id, kind, is_seller, seller_tier, legal_name, trade_name, district, sector, address_note,
  verification_status, ${ISO('verified_at')} AS verified_at, ${ISO('suspended_at')} AS suspended_at, suspension_reason,
  ${ISO('created_at')} AS created_at,
  (SELECT jsonb_build_object('id', c.id, 'status', c.status) FROM identity.verification_cases c
    WHERE c.organisation_id = organisations.id ORDER BY c.submitted_at DESC, c.id DESC LIMIT 1) AS verification_case`;

const MEMBER_COLUMNS = `m.id AS membership_id, m.user_id, u.full_name, m.role, m.spend_limit::float8 AS spend_limit, m.status,
  ${ISO('m.created_at')} AS created_at`;

// A cursor of (created_at, id) as this API issues it; anything else is refused before it reaches SQL.
function timeCursor(cursor: Cursor | null): { at: string; id: string } | null {
  if (cursor === null) return null;
  const { at, id } = cursor;
  if (typeof at !== 'string' || typeof id !== 'string' || !isUuid(id) || Number.isNaN(Date.parse(at))) {
    throw new ApiError('invalid_query', undefined, [{ field: 'cursor', code: 'malformed', message: 'cursor is not one this API issued.' }]);
  }
  return { at, id };
}

const roleError = (kind: OrganisationKind, isSeller: boolean): FieldError => ({
  field: 'role',
  code: 'role_not_allowed',
  message: `This organisation's roles are ${rolesFor(kind, isSeller).join(', ')}.`,
});

@Injectable()
export class OrganisationsService {
  constructor(private readonly audit: AuditService) {}

  async create(kind: OrganisationKind, fields: ProfileFields & { legal_name: string }): Promise<OrganisationView> {
    const rows = await currentDb().query<{ id: string }>(
      `SELECT identity.create_organisation($1, $2, $3, $4, $5, $6) AS id`,
      [kind, fields.legal_name, fields.trade_name ?? null, fields.district ?? null, fields.sector ?? null, fields.address_note ?? null],
    );
    const id = (rows.rows[0] as { id: string }).id;
    await this.audit.record({ action: 'organisation.created', subjectType: 'organisation', subjectId: id, details: { kind } });
    // The new organisation is not the request's organisation, so RLS shows it through the owner membership.
    return this.get(id);
  }

  async get(id: string, lock = false): Promise<OrganisationView> {
    const rows = await currentDb().query<OrganisationView>(
      `SELECT ${ORGANISATION_COLUMNS} FROM identity.organisations WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    const row = rows.rows[0];
    if (row === undefined) throw new ApiError('not_found');
    return row;
  }

  async update(id: string, fields: ProfileFields): Promise<OrganisationView> {
    const before = await this.get(id);
    await currentDb().query(
      `UPDATE identity.organisations
          SET legal_name = $2, trade_name = $3, district = $4, sector = $5, address_note = $6, updated_at = now()
        WHERE id = $1`,
      [
        id,
        fields.legal_name ?? before.legal_name,
        fields.trade_name === undefined ? before.trade_name : fields.trade_name,
        fields.district === undefined ? before.district : fields.district,
        fields.sector === undefined ? before.sector : fields.sector,
        fields.address_note === undefined ? before.address_note : fields.address_note,
      ],
    );
    await this.audit.record({ action: 'organisation.profile_changed', subjectType: 'organisation', subjectId: id, details: { fields: Object.keys(fields).sort() } });
    return this.get(id);
  }

  // Active and invited members; removed ones are history and stay out of the list.
  async members(orgId: string, limit: number, cursor: Cursor | null): Promise<Page<MemberView>> {
    const after = timeCursor(cursor);
    const rows = await currentDb().query<MemberView>(
      `SELECT ${MEMBER_COLUMNS}
         FROM identity.memberships m JOIN identity.users u ON u.id = m.user_id
        WHERE m.organisation_id = $1 AND m.status IN ('invited', 'active')
          AND ($2::timestamptz IS NULL OR (m.created_at, m.id) > ($2::timestamptz, $3::uuid))
        ORDER BY m.created_at, m.id
        LIMIT $4`,
      [orgId, after?.at ?? null, after?.id ?? null, limit + 1],
    );
    return toPage(rows.rows, limit, (last) => ({ at: last.created_at, id: last.membership_id }));
  }

  async member(orgId: string, membershipId: string): Promise<MemberView> {
    const rows = await currentDb().query<MemberView>(
      `SELECT ${MEMBER_COLUMNS}
         FROM identity.memberships m JOIN identity.users u ON u.id = m.user_id
        WHERE m.organisation_id = $1 AND m.id = $2 AND m.status IN ('invited', 'active')`,
      [orgId, membershipId],
    );
    const row = rows.rows[0];
    if (row === undefined) throw new ApiError('not_found');
    return row;
  }

  async invite(orgId: string, contact: { phone?: string | undefined; email?: string | undefined }, role: MemberRole, spendLimit: number | null): Promise<MemberView> {
    const org = await this.get(orgId, true);
    if (!rolesFor(org.kind, org.is_seller).includes(role)) throw new ApiError('validation_failed', undefined, [roleError(org.kind, org.is_seller)]);
    const rows = await currentDb().query<{ membership_id: string | null; problem: 'no_account' | 'already_member' | null }>(
      `SELECT membership_id, problem FROM identity.invite_member($1, $2, $3, $4)`,
      [contact.phone ?? null, contact.email ?? null, role, spendLimit],
    );
    const result = rows.rows[0];
    const field = contact.phone !== undefined ? 'phone' : 'email';
    if (result?.problem === 'no_account') {
      throw new ApiError('validation_failed', undefined, [{ field, code: 'no_account', message: 'No account uses this contact. Ask them to sign up first, then invite them.' }]);
    }
    if (result?.problem === 'already_member' || result === undefined || result.membership_id === null) {
      throw new ApiError('validation_failed', undefined, [{ field: 'role', code: 'already_member', message: 'This person already holds or has been offered this role here.' }]);
    }
    const member = await this.member(orgId, result.membership_id);
    await this.audit.record({
      action: 'membership.invited',
      subjectType: 'membership',
      subjectId: member.membership_id,
      details: { user_id: member.user_id, role, spend_limit: spendLimit },
    });
    return member;
  }

  // Role or spend limit. The organisation row is locked first, so member changes in one organisation run
  // one at a time and the last owner check below cannot race.
  async change(orgId: string, membershipId: string, assertCurrent: (m: MemberView) => void, change: { role?: MemberRole | undefined; spend_limit?: number | null | undefined }): Promise<MemberView> {
    const org = await this.get(orgId, true);
    const before = await this.member(orgId, membershipId);
    assertCurrent(before);
    const role = change.role ?? before.role;
    if (!rolesFor(org.kind, org.is_seller).includes(role)) throw new ApiError('validation_failed', undefined, [roleError(org.kind, org.is_seller)]);
    if (before.role === 'owner' && role !== 'owner') await this.keepAnOwner(orgId, before);
    await currentDb()
      .query(`UPDATE identity.memberships SET role = $3, spend_limit = $4 WHERE organisation_id = $1 AND id = $2`, [
        orgId,
        membershipId,
        role,
        change.spend_limit === undefined ? before.spend_limit : change.spend_limit,
      ])
      .catch((e: unknown) => {
        if ((e as { code?: string }).code === '23505') {
          throw new ApiError('validation_failed', undefined, [{ field: 'role', code: 'already_member', message: 'This person already holds this role here.' }]);
        }
        throw e;
      });
    const after = await this.member(orgId, membershipId);
    await this.audit.record({
      action: 'membership.changed',
      subjectType: 'membership',
      subjectId: membershipId,
      details: { user_id: after.user_id, from: { role: before.role, spend_limit: before.spend_limit }, to: { role: after.role, spend_limit: after.spend_limit } },
    });
    return after;
  }

  // Sets the status to removed (DB spec 11.1); the row stays as history. An open invitation is withdrawn.
  async remove(orgId: string, membershipId: string): Promise<void> {
    await this.get(orgId, true);
    const before = await this.member(orgId, membershipId);
    if (before.role === 'owner') await this.keepAnOwner(orgId, before);
    await currentDb().query(`UPDATE identity.memberships SET status = 'removed' WHERE organisation_id = $1 AND id = $2`, [orgId, membershipId]);
    await this.audit.record({
      action: 'membership.removed',
      subjectType: 'membership',
      subjectId: membershipId,
      details: { user_id: before.user_id, role: before.role, was: before.status },
    });
  }

  // An organisation keeps at least one active owner, or nobody could manage its members again.
  private async keepAnOwner(orgId: string, leaving: MemberView): Promise<void> {
    if (leaving.status !== 'active') return;
    const rows = await currentDb().query<{ n: number }>(
      `SELECT count(*)::int AS n FROM identity.memberships WHERE organisation_id = $1 AND role = 'owner' AND status = 'active'`,
      [orgId],
    );
    if ((rows.rows[0]?.n ?? 0) <= 1) throw new ApiError('forbidden', 'An organisation keeps at least one owner. Make someone else owner first.');
  }

  async invitations(limit: number, cursor: Cursor | null): Promise<Page<InvitationView>> {
    const before = timeCursor(cursor);
    const rows = await currentDb().query<InvitationView>(
      `SELECT membership_id, organisation_id, organisation_name, kind, is_seller, role, spend_limit::float8 AS spend_limit,
              ${ISO('invited_at')} AS invited_at
         FROM identity.my_invitations($1, $2, $3)`,
      [before?.at ?? null, before?.id ?? null, limit + 1],
    );
    return toPage(rows.rows, limit, (last) => ({ at: last.invited_at, id: last.membership_id }));
  }

  // FR-PLT-04: nobody joins an organisation without agreeing. Returns the organisation joined or declined.
  async answer(membershipId: string, accept: boolean): Promise<string> {
    const rows = await currentDb().query<{ org: string | null }>(`SELECT identity.answer_invitation($1, $2) AS org`, [membershipId, accept]);
    const org = rows.rows[0]?.org ?? null;
    if (org === null) throw new ApiError('not_found');
    await this.audit.record({
      action: accept ? 'membership.accepted' : 'membership.declined',
      subjectType: 'membership',
      subjectId: membershipId,
      details: { organisation_id: org },
    });
    return org;
  }
}
