import AxeBuilder from '@axe-core/playwright';
import { type Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { registerByApi, signInAsNewAdmin, signInWithPassword, withDb } from './helpers';

// Sprint 5 task 1: the R1 gate's exit (Test Plan 4.2): a seller registers, is verified and publishes a listing
// on demo data with Kigali locations and RWF amounts. Publishing goes through staff review (DB spec 11:
// GET /staff/products, POST /staff/products/{id}/decision; admins decide, product owner 28 December 2026).
// The verification leg itself, an officer deciding a case with checked documents, is driven through its
// screens in verification.spec.ts; here the organisation is marked verified in the database.
const axe = async (page: Page) => {
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
};
const fitsAt360 = async (page: Page) => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
};
const card = (page: Page, name: string) => page.locator('section', { has: page.getByRole('heading', { name, exact: true }) });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');

test.describe('the R1 gate: a seller publishes a listing through review', () => {
  test.use({ viewport: { width: 360, height: 800 } });

  test('a verified Kigali seller sends a product, an admin sends it back, then lists it', async ({ browser, page, request }) => {
    const run = Date.now().toString(36);
    const title = `Kitenge print cotton ${run}`;

    // The seller: a Kigali shop, verified, with a product priced in RWF and a photo.
    const { phone, userId } = await registerByApi(request, 'seller', `Nyamirambo Fabrics ${run} Ltd`);
    const org = await withDb(async (db) => {
      const id = (await db.query<{ id: string }>(`SELECT organisation_id AS id FROM identity.memberships WHERE user_id = $1`, [userId])).rows[0]?.id ?? '';
      await db.query(`UPDATE identity.organisations SET verification_status = 'verified', district = 'Nyarugenge', sector = 'Nyamirambo' WHERE id = $1`, [id]);
      return id;
    });
    const category = (await withDb((db) => db.query<{ name: string }>(`SELECT name FROM catalog.categories WHERE slug = 'fabrics'`))).rows[0]?.name ?? 'Fabrics';
    await signInWithPassword(page, phone, '/console/products/new');
    await page.waitForURL(/\/console\/products\/new$/);
    await page.getByLabel('Category').selectOption({ label: category });
    await page.getByLabel('Title').fill(title);
    await page.getByRole('button', { name: 'Save the draft' }).click();
    await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
    const variants = card(page, 'Variants');
    await variants.getByLabel('Stock code (SKU)').fill(`KITENGE-${run}`.slice(0, 40).toUpperCase());
    await variants.getByLabel('Price (RWF)').fill('12,000');
    await variants.getByLabel('Stock you have now').fill('30');
    await variants.getByRole('button', { name: 'Add the variant' }).click();
    await expect(variants.getByText('12,000 RWF').filter({ visible: true }).first()).toBeVisible();
    const photos = card(page, 'Photos');
    await photos.getByLabel('Photo', { exact: true }).setInputFiles({ name: 'kitenge.png', mimeType: 'image/png', buffer: PNG });
    await photos.getByLabel('Describe the photo').fill('The kitenge folded, front');
    await photos.getByRole('button', { name: 'Add the photo' }).click();
    await expect(page.getByText('The photo is added.')).toBeVisible();
    await card(page, 'Send for review').getByRole('button', { name: 'Send for review' }).click();
    await expect(page.getByText('Waiting for review', { exact: true })).toBeVisible();
    const productUrl = page.url();
    const productId = new URL(productUrl).pathname.split('/').pop() ?? '';

    // The admin, in another browser: the queue, the product, a send-back that needs a note.
    const adminContext = await browser.newContext({ viewport: { width: 360, height: 800 } });
    const admin = await adminContext.newPage();
    await signInAsNewAdmin(admin, request, '/admin/products');
    await expect(admin.getByRole('heading', { name: 'Product review', level: 1 })).toBeVisible();
    await fitsAt360(admin);
    await axe(admin);
    await admin.getByRole('button', { name: `Review ${title}` }).click();
    await expect(admin.getByRole('heading', { name: title, level: 1 })).toBeVisible();
    await expect(admin.getByText(`${category}, from Nyamirambo Fabrics ${run} Ltd`)).toBeVisible();
    await expect(card(admin, 'Variants').getByText('12,000 RWF').filter({ visible: true }).first()).toBeVisible();
    const photo = card(admin, 'Photos').getByRole('img', { name: 'The kitenge folded, front' });
    await expect(photo).toBeVisible();
    expect(await photo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await fitsAt360(admin);
    await axe(admin);

    const decision = card(admin, 'Decision');
    await decision.getByLabel('Send it back').check();
    await decision.getByRole('button', { name: 'Record the decision' }).click();
    await expect(decision.getByText('Say what the seller needs to change.')).toBeVisible();
    await decision.getByLabel('Note to the seller').fill('Say the length in the title, for example 6 yards.');
    await decision.getByRole('button', { name: 'Record the decision' }).click();
    await expect(admin.getByText(`${title} is sent back to Nyamirambo Fabrics ${run} Ltd.`)).toBeVisible();
    await expect(admin.getByRole('button', { name: `Review ${title}` })).toHaveCount(0);

    // The seller reads the note, changes the title and sends it again.
    await page.reload();
    await expect(page.getByText('Sent back', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Say the length in the title, for example 6 yards.')).toBeVisible();
    const listedTitle = `${title}, 6 yards`;
    const details = card(page, 'Details');
    await details.getByLabel('Title').fill(listedTitle);
    await details.getByRole('button', { name: 'Save the details' }).click();
    await expect(page.getByText('The details are saved.')).toBeVisible();
    await card(page, 'Send for review').getByRole('button', { name: 'Send for review' }).click();
    await expect(page.getByText('Waiting for review', { exact: true })).toBeVisible();

    // The admin lists it.
    await admin.reload();
    await admin.getByRole('button', { name: `Review ${listedTitle}` }).click();
    await card(admin, 'Decision').getByLabel('List it').check();
    await card(admin, 'Decision').getByRole('button', { name: 'Record the decision' }).click();
    await expect(admin.getByText(`${listedTitle} is listed.`)).toBeVisible();

    // Listed: the seller sees it, its photo is public, and both decisions are in the audit log.
    await page.reload();
    await expect(page.getByText('Listed', { exact: true }).first()).toBeVisible();
    const imageId = await withDb(async (db) => (await db.query<{ id: string }>('SELECT id FROM catalog.product_images WHERE product_id = $1', [productId])).rows[0]?.id ?? '');
    expect((await request.get(`/api/v1/catalog/images/${imageId}`)).status()).toBe(200);
    const decided = await withDb(async (db) =>
      (await db.query<{ decision: string }>(`SELECT details->>'decision' AS decision FROM platform.audit_log WHERE action = 'product.decided' AND subject_id = $1 ORDER BY id`, [productId])).rows,
    );
    expect(decided.map((d) => d.decision)).toEqual(['rejected', 'approved']);
    expect(org).not.toBe('');
    await adminContext.close();
  });

  test('the review screen is for admins only', async ({ page, request }) => {
    const { phone } = await registerByApi(request);
    await signInWithPassword(page, phone, '/admin/products');
    await page.waitForURL(/\/admin\/products$/);
    await expect(page.getByText('Product review is for admins.')).toBeVisible();
  });
});
