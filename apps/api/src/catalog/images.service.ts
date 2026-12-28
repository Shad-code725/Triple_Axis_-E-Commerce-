import { Injectable, Logger } from '@nestjs/common';
import { ApiError } from '../common/errors';
import { currentDb } from '../db/database.service';
import { DocumentIntake } from '../documents/intake.service';
import { ProductsService, type ImageView, type ProductView } from './products.service';

interface StoredImage {
  id: string;
  product_id: string;
  storage_key: string;
  content_type: ImageView['content_type'];
}

// A product's photos (FR-PLT-14; ADR 0009): up to the configured number, in order, each a file that passed
// the upload checks of ADR 0008 (type from its bytes, size, malware scan, re-encoding that drops location
// and device metadata). Like the product itself, photos change only while it is a draft or rejected.
@Injectable()
export class ImagesService {
  private readonly log = new Logger('ProductImages');

  constructor(
    private readonly products: ProductsService,
    private readonly intake: DocumentIntake,
  ) {}

  async add(orgId: string, productId: string, userId: string, b: { storage_key: string; sha256: string; alt_text?: string | undefined }): Promise<ProductView> {
    const product = await this.products.get(productId, orgId, true);
    this.products.assertEditable(product);
    const db = currentDb();
    const max = (await db.query<{ n: number }>(`SELECT (setting_value #>> '{}')::int AS n FROM platform.settings WHERE setting_key = 'catalog.max_images_per_product'`)).rows[0]?.n ?? 0;
    // Counted before the file is checked, so a full product never costs a scan; the database counts again.
    if (product.images.length >= max) throw new ApiError('product_conflict', `A product has at most ${max} photos. Remove one first.`);

    const result = await this.intake.admitImage(userId, b.storage_key, b.sha256);
    if (result.status === 'missing') {
      throw new ApiError('validation_failed', undefined, [{ field: 'storage_key', code: 'not_found', message: 'No upload was found under this key. Upload the photo again.' }]);
    }
    if (result.status === 'refused') throw new ApiError('validation_failed', undefined, [{ field: 'storage_key', code: 'refused', message: result.detail }]);

    const next = product.images.reduce((m, i) => Math.max(m, i.sort_order + 1), 0);
    try {
      await db.query(
        `INSERT INTO catalog.product_images (product_id, storage_key, sha256, content_type, size_bytes, width, height, alt_text, sort_order, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [productId, result.storageKey, result.sha256, result.contentType, result.sizeBytes, result.width, result.height, b.alt_text ?? '', next, userId],
      );
    } catch (e) {
      // The checked file is already in the store; without its row nobody can reach it, so take it away.
      await this.intake.deleteImage(result.storageKey).catch(() => this.log.warn(`could not remove unattached photo ${result.storageKey}`));
      if ((e as { code?: string }).code === '23514') throw new ApiError('product_conflict', `A product has at most ${max} photos. Remove one first.`);
      throw e;
    }
    await this.products.touch(productId);
    return this.products.get(productId, orgId);
  }

  // The image as it appears in the seller's product, for If-Match.
  async image(orgId: string, productId: string, imageId: string): Promise<ImageView> {
    const image = (await this.products.get(productId, orgId)).images.find((i) => i.id === imageId);
    if (image === undefined) throw new ApiError('not_found');
    return image;
  }

  async update(orgId: string, productId: string, imageId: string, change: { alt_text?: string | undefined; sort_order?: number | undefined }): Promise<ProductView> {
    const product = await this.products.get(productId, orgId, true);
    this.products.assertEditable(product);
    const before = product.images.find((i) => i.id === imageId);
    if (before === undefined) throw new ApiError('not_found');
    const db = currentDb();
    if (change.alt_text !== undefined) await db.query('UPDATE catalog.product_images SET alt_text = $2 WHERE id = $1', [imageId, change.alt_text]);
    if (change.sort_order !== undefined) {
      // sort_order is the place the photo moves to, counted from 0; the others close up around it.
      const order = product.images.map((i) => i.id).filter((i) => i !== imageId);
      order.splice(Math.min(change.sort_order, order.length), 0, imageId);
      await db.query(
        `UPDATE catalog.product_images i SET sort_order = o.place - 1
           FROM unnest($2::uuid[]) WITH ORDINALITY AS o(id, place) WHERE i.id = o.id AND i.product_id = $1`,
        [productId, order],
      );
    }
    await this.products.touch(productId);
    return this.products.get(productId, orgId);
  }

  async remove(orgId: string, productId: string, imageId: string): Promise<void> {
    const product = await this.products.get(productId, orgId, true);
    this.products.assertEditable(product);
    const row = (
      await currentDb().query<{ storage_key: string }>('DELETE FROM catalog.product_images WHERE id = $1 AND product_id = $2 RETURNING storage_key', [imageId, productId])
    ).rows[0];
    if (row === undefined) throw new ApiError('not_found');
    await this.products.touch(productId);
    // The file goes with its row. Should the store be unreachable the request fails and the row stays.
    await this.intake.deleteImage(row.storage_key);
  }

  // The file of a photo the caller may see: RLS on catalog.product_images follows the product, so the public
  // sees photos of listed products only and a seller also sees its own drafts.
  async file(imageId: string, productId?: string): Promise<{ body: Buffer; contentType: ImageView['content_type'] }> {
    const row = (
      await currentDb().query<StoredImage>(
        `SELECT id, product_id, storage_key, content_type FROM catalog.product_images WHERE id = $1${productId === undefined ? '' : ' AND product_id = $2'}`,
        productId === undefined ? [imageId] : [imageId, productId],
      )
    ).rows[0];
    if (row === undefined) throw new ApiError('not_found');
    const body = await this.intake.readImage(row.storage_key);
    if (body === null) {
      this.log.error(`stored photo ${row.storage_key} is missing`);
      throw new ApiError('not_found');
    }
    return { body, contentType: row.content_type };
  }
}
