import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { ApiError } from '../common/errors';
import { currentDb } from '../db/database.service';

// The shape of a required attribute (ADR 0009); migration 17 checks the same shape.
export type RequiredAttribute =
  | { key: string; label: string; type: 'text' | 'number' }
  | { key: string; label: string; type: 'choice'; options: string[] };

export interface CategoryView {
  id: string;
  parent_id: string | null;
  slug: string;
  name: string;
  sort_order: number;
  required_attributes: RequiredAttribute[];
  active: boolean;
}

export interface CategoryNode extends Omit<CategoryView, 'active' | 'parent_id'> {
  children: CategoryNode[];
}

export interface NewCategory {
  slug: string;
  name: string;
  parent_id?: string | null | undefined;
  sort_order?: number | undefined;
  required_attributes?: RequiredAttribute[] | undefined;
}

export interface CategoryChange {
  name?: string | undefined;
  parent_id?: string | null | undefined;
  sort_order?: number | undefined;
  required_attributes?: RequiredAttribute[] | undefined;
  active?: boolean | undefined;
}

const COLUMNS = 'id, parent_id, slug, name, sort_order, required_attributes, active';
const ORDER = 'ORDER BY sort_order, name, id';

interface PgError {
  code?: string;
  message?: string;
  constraint?: string;
}

// Category tree (FR-PLT-16, TC-PLT-16; ADR 0009). Anyone reads the active tree. Admins create and change
// categories through the definer functions of migration 17, which check the admin role again; each change
// is audited in the request transaction (FR-PLT-45).
@Injectable()
export class CategoriesService {
  constructor(private readonly audit: AuditService) {}

  // The active tree: a turned-off category is left out with everything under it.
  async tree(): Promise<CategoryNode[]> {
    const rows = (await currentDb().query<CategoryView>(`SELECT ${COLUMNS} FROM catalog.categories WHERE active ${ORDER}`)).rows;
    const nodes = new Map<string, CategoryNode & { parent_id: string | null }>();
    for (const r of rows) {
      nodes.set(r.id, { id: r.id, parent_id: r.parent_id, slug: r.slug, name: r.name, sort_order: r.sort_order, required_attributes: r.required_attributes, children: [] });
    }
    const roots: CategoryNode[] = [];
    for (const n of nodes.values()) {
      if (n.parent_id === null) roots.push(n);
      else nodes.get(n.parent_id)?.children.push(n);
    }
    const strip = (n: CategoryNode & { parent_id?: string | null }): CategoryNode => ({
      id: n.id, slug: n.slug, name: n.name, sort_order: n.sort_order, required_attributes: n.required_attributes, children: n.children.map(strip),
    });
    return roots.map(strip);
  }

  // Every category, turned off ones included, for the admin screen.
  async all(): Promise<CategoryView[]> {
    return (await currentDb().query<CategoryView>(`SELECT ${COLUMNS} FROM catalog.categories ${ORDER}`)).rows;
  }

  async get(id: string, lock = false): Promise<CategoryView> {
    const row = (await currentDb().query<CategoryView>(`SELECT ${COLUMNS} FROM catalog.categories WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id])).rows[0];
    if (row === undefined) throw new ApiError('not_found');
    return row;
  }

  async create(adminId: string, c: NewCategory): Promise<CategoryView> {
    await this.assertParent(c.parent_id ?? null);
    const id = await this.guarded(async () =>
      (await currentDb().query<{ id: string }>('SELECT catalog.create_category($1, $2, $3, $4, $5, $6::jsonb) AS id', [
        adminId, c.slug, c.name, c.parent_id ?? null, c.sort_order ?? 0, JSON.stringify(c.required_attributes ?? []),
      ])).rows[0]?.id,
    );
    if (id === undefined) throw new ApiError('internal_error');
    const view = await this.get(id);
    await this.audit.record({ action: 'category.created', subjectType: 'category', subjectId: id, details: { slug: view.slug, name: view.name, parent_id: view.parent_id } });
    return view;
  }

  async update(adminId: string, id: string, c: CategoryChange): Promise<CategoryView> {
    const before = await this.get(id, true);
    if (c.parent_id !== undefined && c.parent_id !== null) await this.assertParent(c.parent_id);
    await this.guarded(() =>
      currentDb().query('SELECT catalog.update_category($1, $2, $3, $4, $5, $6, $7::jsonb, $8)', [
        adminId, id, c.name ?? null, c.parent_id ?? null, c.parent_id === null, c.sort_order ?? null,
        c.required_attributes === undefined ? null : JSON.stringify(c.required_attributes), c.active ?? null,
      ]),
    );
    const after = await this.get(id);
    const changed = (Object.keys(c) as Array<keyof CategoryChange>).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
    if (changed.length > 0) {
      await this.audit.record({
        action: 'category.updated',
        subjectType: 'category',
        subjectId: id,
        details: { changed, before: Object.fromEntries(changed.map((k) => [k, before[k]])), after: Object.fromEntries(changed.map((k) => [k, after[k]])) },
      });
    }
    return after;
  }

  private async assertParent(parentId: string | null): Promise<void> {
    if (parentId === null) return;
    const found = await currentDb().query('SELECT 1 FROM catalog.categories WHERE id = $1', [parentId]);
    if ((found.rowCount ?? 0) === 0) throw new ApiError('validation_failed', undefined, [{ field: 'parent_id', code: 'not_found', message: 'No category has this ID.' }]);
  }

  // The database's own refusals, as field errors. The body schema catches these first; this is the backstop.
  private async guarded<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (e) {
      const err = e as PgError;
      if (err.code === '23505' && err.constraint === 'categories_slug_key') {
        throw new ApiError('validation_failed', undefined, [{ field: 'slug', code: 'taken', message: 'Another category already uses this slug.' }]);
      }
      if (err.code === '23514' && /cannot sit under itself/.test(err.message ?? '')) {
        throw new ApiError('validation_failed', undefined, [{ field: 'parent_id', code: 'loop', message: 'A category cannot sit under itself or one of its own subcategories.' }]);
      }
      if (err.code === '23514' && err.constraint !== undefined) {
        const field = err.constraint.replace(/^categories_/, '').replace(/_(shape|format|given)$/, '');
        throw new ApiError('validation_failed', undefined, [{ field, code: 'invalid', message: 'This value is not allowed.' }]);
      }
      throw e;
    }
  }
}
