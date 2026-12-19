import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { isUuid } from '@mercado-atlas/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { Member } from '../common/access';
import { ApiError } from '../common/errors';
import { assertIfMatch, etagOf } from '../common/etag';
import { parseListQuery } from '../common/pagination';
import type { ApiRequest } from '../common/request-context';
import type { MemberRole } from '../common/session';
import { ZodBodyPipe } from '../common/validation';
import { CHANNELS, type ProductStatus, ProductsService, type ProductView } from './products.service';

// The Caller column "Seller": any member of a seller organisation (DB spec 11.1).
const SELLER: readonly MemberRole[] = ['owner', 'manager', 'stock_clerk', 'finance', 'buyer', 'accountant'];
const STATUSES: readonly ProductStatus[] = ['draft', 'pending_review', 'active', 'paused', 'rejected'];

const Rwf = z.number().int('Whole Rwandan francs.').min(0).max(1_000_000_000);
const Channels = z
  .array(z.enum(CHANNELS as [string, ...string[]], { message: 'Each channel is b2c, b2b or b2e.' }))
  .min(1, 'Show the product in at least one channel.')
  .refine((c) => new Set(c).size === c.length, 'Name each channel once.');
const Attributes = z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), z.string().max(200)).refine((a) => Object.keys(a).length <= 30, 'Too many details.');
const OptionValues = z.record(z.string().trim().min(1).max(40), z.string().trim().min(1).max(80)).refine((o) => Object.keys(o).length <= 5, 'At most 5 options.');
const Uuid = z.string().refine(isUuid, 'Not an ID.').transform((s) => s.toLowerCase());
const Title = z.string().trim().min(3, 'Give a title of at least 3 characters.').max(150);
const Description = z.string().trim().max(5000);

const CreateBody = z.object({ category_id: Uuid, title: Title, description: Description.optional(), channels: Channels, attributes: Attributes.optional() }).strict();
const PatchBody = z
  .object({ category_id: Uuid.optional(), title: Title.optional(), description: Description.optional(), channels: Channels.optional(), attributes: Attributes.optional() })
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'Send at least one field to change.');

const Sku = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/, 'Letters, digits, dot, dash or underscore, up to 40.');
const Unit = z.string().trim().min(1, 'Give the unit of sale, for example piece or kg.').max(20);
const VariantBody = z
  .object({
    sku: Sku,
    option_values: OptionValues.optional(),
    unit: Unit,
    pack_size: z.number().int().min(1).max(100000).optional(),
    min_order_qty: z.number().int().min(1).max(1000000).optional(),
    price: Rwf.refine((n) => n > 0, 'Give a price above zero.'),
    opening_stock: z.number().int().min(0).max(10_000_000).optional(),
    reorder_point: z.number().int().min(0).max(10_000_000).optional(),
    unit_cost: Rwf.optional(),
  })
  .strict();
const VariantPatchBody = z
  .object({
    sku: Sku.optional(),
    option_values: OptionValues.optional(),
    unit: Unit.optional(),
    pack_size: z.number().int().min(1).max(100000).optional(),
    min_order_qty: z.number().int().min(1).max(1000000).optional(),
    active: z.boolean().optional(),
    price: Rwf.refine((n) => n > 0, 'Give a price above zero.').optional(),
    reorder_point: z.number().int().min(0).max(10_000_000).optional(),
    unit_cost: Rwf.optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'Send at least one field to change.');

const id = (raw: string): string => {
  if (!isUuid(raw)) throw new ApiError('not_found');
  return raw.toLowerCase();
};
const org = (req: ApiRequest): string => req.orgId ?? '';
const user = (req: ApiRequest): string => req.principal?.userId ?? '';
const send = (res: Response, p: ProductView) => {
  res.setHeader('ETag', etagOf(p));
  return p;
};

// DB spec 11.1: the seller's products (FR-PLT-14, TC-PLT-14; ADR 0009). Only drafts and rejected products
// change until the moderation hold settles review (Sprint 6).
@Controller('seller/products')
export class SellerProductsController {
  constructor(private readonly products: ProductsService) {}

  @Get() @Member(SELLER, { seller: true })
  list(@Req() req: ApiRequest, @Query() query: Record<string, unknown>) {
    const q = parseListQuery(query, { filters: ['status'] });
    const status = q.filters.status;
    if (status !== undefined && !(STATUSES as readonly string[]).includes(status)) {
      throw new ApiError('invalid_query', undefined, [{ field: 'status', code: 'unknown', message: `status is one of ${STATUSES.join(', ')}.` }]);
    }
    return this.products.list(status as ProductStatus | undefined, q.limit, q.cursor, org(req));
  }

  @Post() @Member(SELLER, { seller: true }) @HttpCode(201)
  async create(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response, @Body(new ZodBodyPipe(CreateBody)) b: z.infer<typeof CreateBody>) {
    return send(res, await this.products.create(org(req), { ...b, channels: b.channels as ProductView['channels'] }));
  }

  // Not in the spec's catalogue as a separate row, but GET on the product is what PATCH's If-Match needs:
  // the product, its variants and what still blocks review. See docs/api/additions.json (ADR 0009).
  @Get(':id') @Member(SELLER, { seller: true })
  async get(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response, @Param('id') pid: string) {
    return send(res, await this.products.get(id(pid), org(req)));
  }

  @Patch(':id') @Member(SELLER, { seller: true })
  async patch(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response, @Param('id') pid: string, @Body(new ZodBodyPipe(PatchBody)) b: z.infer<typeof PatchBody>) {
    const productId = id(pid);
    assertIfMatch(req, etagOf(await this.products.get(productId, org(req), true)));
    const change = { ...b, channels: b.channels as ProductView['channels'] | undefined };
    return send(res, await this.products.update(org(req), productId, change));
  }

  // Verified-only (docs/api/verified-only.json; ADR 0008): an unverified seller gets verification_required.
  @Post(':id/submit') @Member(SELLER, { seller: true, verified: true }) @HttpCode(200)
  async submit(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response, @Param('id') pid: string) {
    return send(res, await this.products.submit(org(req), id(pid)));
  }

  @Post(':id/variants') @Member(SELLER, { seller: true }) @HttpCode(201)
  async addVariant(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response, @Param('id') pid: string, @Body(new ZodBodyPipe(VariantBody)) b: z.infer<typeof VariantBody>) {
    return send(res, await this.products.addVariant(org(req), id(pid), b, user(req)));
  }
}

// DB spec 11.1: PATCH /seller/variants/{id}, "Edit a variant" (Seller). The ETag is the variant's, as it
// appears in the product (ADR 0004: an item read inside another resource).
@Controller('seller/variants')
export class SellerVariantsController {
  constructor(private readonly products: ProductsService) {}

  @Patch(':id') @Member(SELLER, { seller: true })
  async patch(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response, @Param('id') vid: string, @Body(new ZodBodyPipe(VariantPatchBody)) b: z.infer<typeof VariantPatchBody>) {
    const variantId = id(vid);
    assertIfMatch(req, (await this.products.variant(variantId, org(req))).etag);
    return send(res, await this.products.updateVariant(org(req), variantId, b, user(req)));
  }
}
