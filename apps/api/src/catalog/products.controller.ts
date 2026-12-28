import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req, Res, StreamableFile } from '@nestjs/common';
import { isUuid } from '@mercado-atlas/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { Member, Public } from '../common/access';
import { ApiError } from '../common/errors';
import { assertIfMatch, etagOf } from '../common/etag';
import { parseListQuery } from '../common/pagination';
import type { ApiRequest } from '../common/request-context';
import type { MemberRole } from '../common/session';
import { ZodBodyPipe } from '../common/validation';
import { EXTENSION } from '../documents/file-type';
import { ImagesService } from './images.service';
import { StockService } from './stock.service';
import { CHANNELS, type ProductStatus, ProductsService, type ProductView } from './products.service';

// The Caller column "Seller" (DB spec 11): owner, manager, stock_clerk or finance of a seller organisation.
// Its buyer and accountant (ADR 0007) are not sellers.
export const SELLER: readonly MemberRole[] = ['owner', 'manager', 'stock_clerk', 'finance'];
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

const Sha256 = z.string().regex(/^[0-9a-fA-F]{64}$/, 'The SHA-256 of the file, in hex.');
const AltText = z.string().trim().max(200, 'At most 200 characters.');
const ImageBody = z.object({ storage_key: z.string().min(1).max(200), sha256: Sha256, alt_text: AltText.optional() }).strict();
const ImagePatchBody = z
  .object({ alt_text: AltText.optional(), sort_order: z.number().int().min(0).max(1000).optional() })
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'Send at least one field to change.');

// A product photo, shown and never run. The file name is made here from the checked type, never taken from
// the upload (ASVS V5.4.1, V5.4.2).
export const sendFile = (res: Response, file: { body: Buffer; contentType: string }, cache: string) => {
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Disposition', `inline; filename="photo.${EXTENSION[file.contentType as keyof typeof EXTENSION] ?? 'bin'}"`);
  res.setHeader('Cache-Control', cache);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; frame-ancestors 'none'");
  return new StreamableFile(file.body);
};

// A product's photos (FR-PLT-14; ADR 0009). Not in the spec's catalogue; listed in docs/api/additions.json.
// The photo is uploaded first through POST /uploads with purpose product_image, then attached here, which
// runs the checks of ADR 0008. A photo can be described, moved in the order and removed while the product
// is a draft or rejected.
@Controller('seller/products/:id/images')
export class SellerProductImagesController {
  constructor(private readonly images: ImagesService) {}

  @Post() @Member(SELLER, { seller: true }) @HttpCode(201)
  async add(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response, @Param('id') pid: string, @Body(new ZodBodyPipe(ImageBody)) b: z.infer<typeof ImageBody>) {
    return send(res, await this.images.add(org(req), id(pid), user(req), b));
  }

  // The seller's own view of a photo, drafts included; the console reads it with the organisation header.
  @Get(':imageId') @Member(SELLER, { seller: true })
  async file(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response, @Param('id') pid: string, @Param('imageId') iid: string) {
    const image = await this.images.image(org(req), id(pid), id(iid));
    return sendFile(res, await this.images.file(image.id, id(pid)), 'private, no-store');
  }

  @Patch(':imageId') @Member(SELLER, { seller: true })
  async patch(
    @Req() req: ApiRequest,
    @Res({ passthrough: true }) res: Response,
    @Param('id') pid: string,
    @Param('imageId') iid: string,
    @Body(new ZodBodyPipe(ImagePatchBody)) b: z.infer<typeof ImagePatchBody>,
  ) {
    assertIfMatch(req, (await this.images.image(org(req), id(pid), id(iid))).etag);
    return send(res, await this.images.update(org(req), id(pid), id(iid), b));
  }

  @Delete(':imageId') @Member(SELLER, { seller: true }) @HttpCode(204)
  async remove(@Req() req: ApiRequest, @Param('id') pid: string, @Param('imageId') iid: string): Promise<void> {
    await this.images.remove(org(req), id(pid), id(iid));
  }
}

// A listed product's photo, for anyone (ADR 0009: listing photos are public). It answers only while the
// product is one the caller may see (RLS on catalog.products, migration 15); otherwise 404.
@Controller('catalog/images')
export class CatalogImagesController {
  constructor(private readonly images: ImagesService) {}

  @Get(':id') @Public()
  async file(@Res({ passthrough: true }) res: Response, @Param('id') iid: string) {
    // Kept briefly, since a listing can be hidden (a suspended seller, migration 15).
    return sendFile(res, await this.images.file(id(iid)), 'public, max-age=300');
  }
}

// DB spec 11.2: GET /seller/stock, "Stock levels with low-stock flags" (Seller), with the value of the stock
// the seller owns (FR-SEL-02, TC-SEL-02). ?low=true lists only variants at or under their reorder point.
// Movements (POST and GET /seller/stock/{variant_id}/movements, FR-SEL-04) come in Release 2.
@Controller('seller/stock')
export class SellerStockController {
  constructor(private readonly stock: StockService) {}

  @Get() @Member(SELLER, { seller: true })
  list(@Req() req: ApiRequest, @Query() query: Record<string, unknown>) {
    const q = parseListQuery(query, { filters: ['low'] });
    const low = q.filters.low;
    if (low !== undefined && low !== 'true' && low !== 'false') {
      throw new ApiError('invalid_query', undefined, [{ field: 'low', code: 'invalid', message: 'low is true or false.' }]);
    }
    return this.stock.list(org(req), q.limit, q.cursor, low === 'true');
  }
}
