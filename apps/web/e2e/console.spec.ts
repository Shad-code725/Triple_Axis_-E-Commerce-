import AxeBuilder from '@axe-core/playwright';
import { type Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { registerByApi, signInWithPassword, withDb } from './helpers';

// Sprint 4 task 6: the Business Console (FR-PLT-14, FR-PLT-16, FR-SEL-01, FR-SEL-02, FR-INT-01; TC-PLT-14,
// TC-PLT-16, TC-SEL-01, TC-SEL-02, TC-INT-01; ADR 0009), at 360 px with the axe scan.
const axe = async (page: Page) => {
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
};
// TC-INT-01: nothing scrolls sideways, and every control is at least 44 px tall (links inside a sentence exempt).
const fitsAt360 = async (page: Page) => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  const small = await page.evaluate(() =>
    [...document.querySelectorAll('button, input:not([type=checkbox]):not([type=radio]), select, label:has(input[type=checkbox]), a:not(p a):not(label a)')]
      .map((el) => ({ el: el.outerHTML.slice(0, 80), h: el.getBoundingClientRect().height }))
      .filter((x) => x.h > 0 && x.h < 44),
  );
  expect(small).toEqual([]);
};
const card = (page: Page, name: string) => page.locator('section', { has: page.getByRole('heading', { name, exact: true }) });
// A real 2 × 2 PNG, which the photo checks decode and re-encode.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');
const PHRASE = /platform[\s-]*(held|owned)|held by the platform|owned by the platform/i;

async function newSeller(page: Page, request: Parameters<typeof registerByApi>[0], name: string): Promise<{ org: string; userId: string }> {
  const { phone, userId } = await registerByApi(request, 'seller', name);
  const org = await withDb(async (db) => (await db.query<{ id: string }>(`SELECT organisation_id AS id FROM identity.memberships WHERE user_id = $1`, [userId])).rows[0]?.id ?? '');
  await signInWithPassword(page, phone);
  await page.waitForURL(/\/get-verified$/);
  return { org, userId };
}

test.describe('Business Console (FR-PLT-14, FR-SEL-01, FR-SEL-02)', () => {
  test.use({ viewport: { width: 360, height: 800 } });

  test('a seller prepares a draft, adds a variant and a photo, gets verified and sends it for review', async ({ page, request }) => {
    const run = Date.now().toString(36);
    const { org } = await newSeller(page, request, `Console Shop ${run} Ltd`);
    const category = `Console drills ${run}`;
    await withDb((db) =>
      db.query(`INSERT INTO catalog.categories (slug, name, required_attributes) VALUES ($1, $2, '[{"key":"power_source","label":"Power source","type":"choice","options":["Battery","Mains"]}]')`, [
        `console-drills-${run}`,
        category,
      ]),
    );

    await page.goto('/console/products/new');
    await expect(page.getByRole('heading', { name: 'Add a product', level: 1 })).toBeVisible();
    await fitsAt360(page);
    await axe(page);
    await page.getByRole('button', { name: 'Save the draft' }).click();
    await expect(page.getByText('Choose the category the product belongs to.')).toBeVisible();
    await page.getByLabel('Category').selectOption({ label: category });
    await page.getByLabel('Title').fill('Cordless drill 18 V');
    await page.getByLabel('Businesses (B2B)').check();
    await page.getByRole('button', { name: 'Save the draft' }).click();

    // The editor: what blocks review, and the verification lock with the way to lift it.
    await expect(page.getByRole('heading', { name: 'Cordless drill 18 V', level: 1 })).toBeVisible();
    await expect(page.getByText('The draft is saved. Add a variant with its price next.')).toBeVisible();
    const review = card(page, 'Send for review');
    await expect(review.getByText('Add at least one variant with its price.')).toBeVisible();
    await expect(review.getByText('Give the Power source.')).toBeVisible();
    await expect(review.getByText('Get verified to send products for review')).toBeVisible();
    await expect(review.getByRole('link', { name: 'Get verified' })).toHaveAttribute('href', '/get-verified');
    await expect(review.getByRole('button', { name: 'Send for review' })).toHaveCount(0);
    await fitsAt360(page);
    await axe(page);

    // A variant with its price, opening stock and unit cost.
    const variants = card(page, 'Variants');
    await variants.getByLabel('Stock code (SKU)').fill('DRILL-18');
    await variants.getByLabel('Price (RWF)').fill('68,000');
    await variants.getByLabel('Stock you have now').fill('12');
    await variants.getByLabel('Reorder at').fill('3');
    await variants.getByLabel('Unit cost (RWF)').fill('52000');
    await variants.getByRole('button', { name: 'Add the variant' }).click();
    await expect(page.getByText('DRILL-18 is added.')).toBeVisible();
    await expect(variants.getByText('68,000 RWF').filter({ visible: true }).first()).toBeVisible();
    await expect(variants.getByText('52,000 RWF').filter({ visible: true }).first()).toBeVisible();
    await expect(review.getByText('Add at least one variant with its price.')).toHaveCount(0);

    // The detail the category asks for.
    const details = card(page, 'Details');
    await details.getByLabel('Power source').selectOption('Battery');
    await details.getByRole('button', { name: 'Save the details' }).click();
    await expect(page.getByText('The details are saved.')).toBeVisible();
    await expect(review.getByText('Everything review needs is here.')).toBeVisible();

    // A photo, through the checks, shown back from the seller's own photo route.
    const photos = card(page, 'Photos');
    await photos.getByLabel('Photo', { exact: true }).setInputFiles({ name: 'drill.png', mimeType: 'image/png', buffer: PNG });
    await photos.getByLabel('Describe the photo').fill('The drill from the side');
    await photos.getByRole('button', { name: 'Add the photo' }).click();
    await expect(page.getByText('The photo is added.')).toBeVisible();
    await expect(photos.getByRole('img', { name: 'The drill from the side' })).toBeVisible();
    await fitsAt360(page);
    await axe(page);

    // Verified, the seller can send it; once sent it no longer changes.
    await withDb((db) => db.query(`UPDATE identity.organisations SET verification_status = 'verified' WHERE id = $1`, [org]));
    await page.reload();
    await review.getByRole('button', { name: 'Send for review' }).click();
    await expect(page.getByText('Sent for review. Its status shows here once it is listed or sent back.')).toBeVisible();
    await expect(page.getByText('Waiting for review', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save the details' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add a variant' })).toHaveCount(0);
    await axe(page);

    // The list shows it under its status.
    await page.goto('/console/products');
    await page.getByRole('button', { name: 'Waiting for review' }).click();
    await expect(page.getByRole('link', { name: 'Cordless drill 18 V' }).filter({ visible: true }).first()).toBeVisible();
    await fitsAt360(page);
    await axe(page);

    // Stock: the value of the stock the seller owns, 12 × 52 000.
    await page.goto('/console/stock');
    await expect(page.getByRole('heading', { name: 'Stock you own' })).toBeVisible();
    await expect(page.getByTestId('stock-you-own')).toHaveText('624,000 RWF');
    expect(await page.locator('body').innerText()).not.toMatch(PHRASE);
    await fitsAt360(page);
    await axe(page);
  });

  test('the dashboard of a seeded seller matches its sample orders, and a buyer member sees only the dashboard', async ({ page, request }) => {
    // A new person joins the seeded Ikaze Hardware, first as finance, then as its buyer.
    const { phone, userId } = await registerByApi(request);
    const ikaze = await withDb(async (db) => {
      const id = (await db.query<{ id: string }>(`SELECT id FROM identity.organisations WHERE legal_name = 'Ikaze Hardware Ltd'`)).rows[0]?.id ?? '';
      await db.query(`INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES ($1, $2, 'finance')`, [id, userId]);
      return id;
    });
    const expected = await withDb(async (db) =>
      Number(
        (
          await db.query<{ total: string }>(
            `SELECT coalesce(sum(total), 0)::text AS total FROM orders.orders
              WHERE seller_org_id = $1 AND paid_at IS NOT NULL AND status NOT IN ('cancelled', 'refunded')
                AND (paid_at AT TIME ZONE 'Africa/Kigali')::date > (now() AT TIME ZONE 'Africa/Kigali')::date - 30`,
            [ikaze],
          )
        ).rows[0]?.total,
      ),
    );
    expect(expected).toBeGreaterThan(0);
    await signInWithPassword(page, phone, '/console');
    await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
    const revenue = card(page, 'Revenue');
    await expect(revenue.getByText(`${new Intl.NumberFormat('en-RW').format(expected)} RWF`, { exact: true })).toBeVisible();
    await expect(page.getByText('Until checkout opens, the figures come from sample orders')).toBeVisible();
    for (const title of ['Orders', 'Channel mix', 'Top products', 'Low stock', 'Order queue']) await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(card(page, 'Order queue').getByText(/^DEMO-/).filter({ visible: true }).first()).toBeVisible();
    await revenue.getByText('Revenue by day as a table').click();
    await expect(revenue.getByRole('table', { name: 'Revenue by day' })).toBeVisible();
    await fitsAt360(page);
    await axe(page);

    // As the organisation's buyer: the dashboard, but products and stock are for its sellers (DB spec 11).
    await withDb((db) => db.query(`UPDATE identity.memberships SET role = 'buyer' WHERE organisation_id = $1 AND user_id = $2`, [ikaze, userId]));
    await page.goto('/console/products');
    await expect(page.getByText("This page is for the shop's sellers")).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Business Console' }).getByRole('link', { name: 'Products' })).toHaveCount(0);
    await axe(page);
    await page.goto('/console');
    await expect(revenue.getByText(`${new Intl.NumberFormat('en-RW').format(expected)} RWF`, { exact: true })).toBeVisible();
  });

  test('someone with no seller organisation is told the console is for sellers', async ({ page, request }) => {
    const { phone } = await registerByApi(request);
    await signInWithPassword(page, phone, '/console');
    await expect(page.getByText('The Business Console is for sellers')).toBeVisible();
    await fitsAt360(page);
    await axe(page);
  });
});
