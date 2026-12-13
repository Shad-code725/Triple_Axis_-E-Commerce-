import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { isUuid } from '@mercado-atlas/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { Member, ORGANISATION_HEADER, SignedIn } from '../common/access';
import { email, oneContact, phone } from '../common/contact-fields';
import { ApiError } from '../common/errors';
import { assertIfMatch, etagOf } from '../common/etag';
import { parseListQuery } from '../common/pagination';
import type { ApiRequest } from '../common/request-context';
import type { MemberRole } from '../common/session';
import { ZodBodyPipe } from '../common/validation';
import { type MemberView, OrganisationsService } from './organisations.service';

const ROLES = ['owner', 'manager', 'stock_clerk', 'finance', 'buyer', 'accountant', 'requester', 'approver', 'procurement_officer', 'finance_viewer'] as const satisfies readonly MemberRole[];

const text = (max: number) => z.string().trim().min(1).max(max);
// Integer RWF (CLAUDE.md), no more than JSON numbers carry exactly.
const spendLimit = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable();

const profile = {
  legal_name: text(200),
  trade_name: text(200).nullable(),
  district: text(60).nullable(),
  sector: text(60).nullable(),
  address_note: text(300).nullable(),
};

const CreateBody = z
  .object({
    kind: z.enum(['business', 'enterprise']),
    legal_name: profile.legal_name,
    trade_name: profile.trade_name.optional(),
    district: profile.district.optional(),
    sector: profile.sector.optional(),
    address_note: profile.address_note.optional(),
  })
  .strict();

const PatchBody = z
  .object({
    legal_name: profile.legal_name.optional(),
    trade_name: profile.trade_name.optional(),
    district: profile.district.optional(),
    sector: profile.sector.optional(),
    address_note: profile.address_note.optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'Send at least one field to change.' });

const InviteBody = z
  .object({ phone: phone.optional(), email: email.optional(), role: z.enum(ROLES), spend_limit: spendLimit.optional() })
  .strict()
  .superRefine(oneContact);

const PatchMemberBody = z
  .object({ role: z.enum(ROLES).optional(), spend_limit: spendLimit.optional() })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'Send at least one field to change.' });

// The organisation in the path must be the one X-Organisation-Id chose, so the guard's role check and
// row-level security apply to the organisation the route acts on.
function sameOrganisation(req: ApiRequest, id: string): string {
  if (!isUuid(id) || id.toLowerCase() !== req.orgId) {
    throw new ApiError('forbidden', `The path names a different organisation from ${ORGANISATION_HEADER}.`);
  }
  return req.orgId;
}

function membershipId(id: string): string {
  if (!isUuid(id)) throw new ApiError('not_found');
  return id.toLowerCase();
}

// Each member in the list carries the ETag that PATCH needs in If-Match, as there is no single-member read.
const withEtag = (m: MemberView) => ({ ...m, etag: etagOf(m) });

// DB spec 11.1: organisations and members. Callers as in the spec's Caller column.
@Controller('organisations')
export class OrganisationsController {
  constructor(private readonly organisations: OrganisationsService) {}

  // A business or enterprise organisation; the creator becomes its owner. It starts unverified.
  @Post() @SignedIn() @HttpCode(201)
  async create(@Res({ passthrough: true }) res: Response, @Body(new ZodBodyPipe(CreateBody)) b: z.infer<typeof CreateBody>) {
    const org = await this.organisations.create(b.kind, b);
    res.setHeader('ETag', etagOf(org));
    return org;
  }

  @Get(':id') @Member(['owner', 'manager', 'stock_clerk', 'finance', 'buyer', 'accountant', 'requester', 'approver', 'procurement_officer', 'finance_viewer'])
  async get(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response, @Param('id') id: string) {
    const org = await this.organisations.get(sameOrganisation(req, id));
    res.setHeader('ETag', etagOf(org));
    return org;
  }

  @Patch(':id') @Member(['owner', 'manager'])
  async patch(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response, @Param('id') id: string, @Body(new ZodBodyPipe(PatchBody)) b: z.infer<typeof PatchBody>) {
    const orgId = sameOrganisation(req, id);
    assertIfMatch(req, etagOf(await this.organisations.get(orgId, true)));
    const org = await this.organisations.update(orgId, b);
    res.setHeader('ETag', etagOf(org));
    return org;
  }

  @Get(':id/members') @Member(['owner', 'manager'])
  async members(@Req() req: ApiRequest, @Param('id') id: string, @Query() query: Record<string, unknown>) {
    const orgId = sameOrganisation(req, id);
    const list = parseListQuery(query);
    const page = await this.organisations.members(orgId, list.limit, list.cursor);
    return { ...page, data: page.data.map(withEtag) };
  }

  // Invites an existing account; the membership is 'invited' until that person accepts it (ADR 0007).
  @Post(':id/members') @Member(['owner']) @HttpCode(201)
  async invite(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response, @Param('id') id: string, @Body(new ZodBodyPipe(InviteBody)) b: z.infer<typeof InviteBody>) {
    const member = await this.organisations.invite(sameOrganisation(req, id), b, b.role, b.spend_limit ?? null);
    res.setHeader('ETag', etagOf(member));
    return withEtag(member);
  }

  @Patch(':id/members/:membershipId') @Member(['owner'])
  async changeMember(
    @Req() req: ApiRequest,
    @Res({ passthrough: true }) res: Response,
    @Param('id') id: string,
    @Param('membershipId') mid: string,
    @Body(new ZodBodyPipe(PatchMemberBody)) b: z.infer<typeof PatchMemberBody>,
  ) {
    const member = await this.organisations.change(sameOrganisation(req, id), membershipId(mid), (current) => assertIfMatch(req, etagOf(current)), b);
    res.setHeader('ETag', etagOf(member));
    return withEtag(member);
  }

  @Delete(':id/members/:membershipId') @Member(['owner']) @HttpCode(204)
  async removeMember(@Req() req: ApiRequest, @Param('id') id: string, @Param('membershipId') mid: string): Promise<void> {
    await this.organisations.remove(sameOrganisation(req, id), membershipId(mid));
  }
}

// The signed-in user's open invitations (ADR 0007; not in the DB spec's catalogue, added with invitations).
@Controller('me/invitations')
export class InvitationsController {
  constructor(private readonly organisations: OrganisationsService) {}

  @Get() @SignedIn()
  async list(@Query() query: Record<string, unknown>) {
    const list = parseListQuery(query);
    return this.organisations.invitations(list.limit, list.cursor);
  }

  @Post(':membershipId/accept') @SignedIn() @HttpCode(200)
  async accept(@Param('membershipId') mid: string) {
    const id = membershipId(mid);
    return { membership_id: id, organisation_id: await this.organisations.answer(id, true), status: 'active' };
  }

  @Post(':membershipId/decline') @SignedIn() @HttpCode(200)
  async decline(@Param('membershipId') mid: string) {
    const id = membershipId(mid);
    return { membership_id: id, organisation_id: await this.organisations.answer(id, false), status: 'removed' };
  }
}
