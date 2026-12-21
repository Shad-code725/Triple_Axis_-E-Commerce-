import { Controller, Get, Query, Req } from '@nestjs/common';
import { Member } from '../common/access';
import { ApiError } from '../common/errors';
import type { ApiRequest } from '../common/request-context';
import type { MemberRole } from '../common/session';
import { DashboardService } from './dashboard.service';

// ADR 0009: any member of the seller organisation, its buyer and accountant included (unlike the routes
// whose Caller is "Seller", DB spec 11).
const SELLER_ORGANISATION: readonly MemberRole[] = ['owner', 'manager', 'stock_clerk', 'finance', 'buyer', 'accountant'];
export const MAX_DAYS = 90;

// GET /seller/dashboard?days=30 (FR-SEL-01, TC-SEL-01; ADR 0009). Not in the spec's catalogue; listed in
// docs/api/additions.json. Read only.
@Controller('seller/dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get() @Member(SELLER_ORGANISATION, { seller: true })
  get(@Req() req: ApiRequest, @Query('days') raw?: string) {
    const days = raw === undefined ? 30 : Number(raw);
    if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) {
      throw new ApiError('invalid_query', undefined, [{ field: 'days', code: 'invalid', message: `days is a whole number from 1 to ${MAX_DAYS}.` }]);
    }
    return this.dashboard.forSeller(req.orgId ?? '', days);
  }
}
