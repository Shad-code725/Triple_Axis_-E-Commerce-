import { Body, Controller, Get, HttpCode, Param, Patch, Post, Req, Res } from '@nestjs/common';
import { isUuid } from '@mercado-atlas/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { Public, Staff } from '../common/access';
import { ApiError } from '../common/errors';
import { assertIfMatch, etagOf } from '../common/etag';
import type { ApiRequest } from '../common/request-context';
import { ZodBodyPipe } from '../common/validation';
import { CategoriesService, type CategoryView } from './categories.service';

// A required attribute (ADR 0009): a key in lower case, a label, and a type; a choice lists its options.
const Attribute = z.discriminatedUnion('type', [
  z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Lower-case letters, digits and _, starting with a letter.'), label: z.string().trim().min(1).max(80), type: z.enum(['text', 'number']) }).strict(),
  z.object({
    key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Lower-case letters, digits and _, starting with a letter.'),
    label: z.string().trim().min(1).max(80),
    type: z.literal('choice'),
    options: z.array(z.string().trim().min(1).max(80)).min(1).max(50),
  }).strict(),
]);
const Attributes = z
  .array(Attribute)
  .max(30)
  .refine((list) => new Set(list.map((a) => a.key)).size === list.length, 'Each attribute needs its own key.');

const Uuid = z.string().refine(isUuid, 'Not a category ID.').transform((s) => s.toLowerCase());

const CreateBody = z
  .object({
    slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Lower-case words joined by hyphens, for example power-tools.').max(60),
    name: z.string().trim().min(1, 'Give a name.').max(80),
    parent_id: Uuid.nullable().optional(),
    sort_order: z.number().int().min(0).max(100000).optional(),
    required_attributes: Attributes.optional(),
  })
  .strict();

const PatchBody = z
  .object({
    name: z.string().trim().min(1, 'Give a name.').max(80).optional(),
    parent_id: Uuid.nullable().optional(),
    sort_order: z.number().int().min(0).max(100000).optional(),
    required_attributes: Attributes.optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'Send at least one field to change.');

function categoryId(id: string): string {
  if (!isUuid(id)) throw new ApiError('not_found');
  return id.toLowerCase();
}

// Each category in the admin list carries the ETag that PATCH needs in If-Match (ADR 0004).
const withEtag = (c: CategoryView) => ({ ...c, etag: etagOf(c) });

// DB spec 11.1: GET /catalog/categories, "Category tree" (Public).
@Controller('catalog/categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get() @Public()
  async tree() {
    return { data: await this.categories.tree() };
  }
}

// ADR 0009 (added routes, docs/api/additions.json): admins manage the category tree and the attributes each
// category requires (FR-PLT-16). A category is turned off with active: false, never deleted.
@Controller('staff/categories')
@Staff(['admin'])
export class StaffCategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get()
  async all() {
    return { data: (await this.categories.all()).map(withEtag) };
  }

  @Post() @HttpCode(201)
  async create(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response, @Body(new ZodBodyPipe(CreateBody)) b: z.infer<typeof CreateBody>) {
    const c = await this.categories.create(req.principal?.userId ?? '', b);
    res.setHeader('ETag', etagOf(c));
    return withEtag(c);
  }

  @Patch(':id')
  async patch(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response, @Param('id') id: string, @Body(new ZodBodyPipe(PatchBody)) b: z.infer<typeof PatchBody>) {
    const cid = categoryId(id);
    assertIfMatch(req, etagOf(await this.categories.get(cid, true)));
    const c = await this.categories.update(req.principal?.userId ?? '', cid, b);
    res.setHeader('ETag', etagOf(c));
    return withEtag(c);
  }
}
