import AxeBuilder from '@axe-core/playwright';
import { type Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { registerByApi, signInAsNewAdmin, signInWithPassword } from './helpers';

// Sprint 4 task 2: the admin's category screen (FR-PLT-16, TC-PLT-16; ADR 0009), at 360 px with the axe scan
// (FR-INT-01). The database is shared between runs, so every name carries the run's timestamp.
const axe = async (page: Page) => {
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
};
const noSidewaysScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

interface Node { slug: string; required_attributes: Array<{ key: string }>; children: Node[] }
const findIn = (nodes: Node[], slug: string): Node | undefined => {
  for (const n of nodes) {
    if (n.slug === slug) return n;
    const below = findIn(n.children, slug);
    if (below !== undefined) return below;
  }
  return undefined;
};

test.describe('categories (FR-PLT-16, TC-PLT-16)', () => {
  test('an admin adds a subcategory with required details, changes it and turns it off', async ({ page, request }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    const run = Date.now();
    const name = `Drills ${run}`;
    const slug = `drills-${run}`;
    await signInAsNewAdmin(page, request, '/admin/categories');
    await expect(page.getByRole('heading', { name: 'Categories', level: 1 })).toBeVisible();
    await expect(page.getByRole('listitem').filter({ hasText: 'power-tools ·' })).toBeVisible();
    await noSidewaysScroll(page);
    await axe(page);

    const add = page.locator('section', { has: page.getByRole('heading', { name: 'Add a category' }) });
    await add.getByLabel('Name', { exact: true }).fill(name);
    await expect(add.getByLabel('Web address name')).toHaveValue(slug);
    await add.getByLabel('Sits under').selectOption({ label: 'Power tools' });
    await add.getByRole('button', { name: 'Add a required detail' }).click();
    await add.getByLabel('Label', { exact: true }).fill('Power source');
    await expect(add.getByLabel('Key', { exact: true })).toHaveValue('power_source');
    await add.getByLabel('Type', { exact: true }).selectOption('choice');
    await add.getByLabel('Choices').fill('Battery, Mains');
    await add.getByRole('button', { name: 'Add category' }).click();
    await expect(page.getByText(`${name} is added.`)).toBeVisible();
    await expect(page.getByText(`${slug} · asks for Power source`)).toBeVisible();
    await noSidewaysScroll(page);
    await axe(page);

    // The public tree shows it under Power tools, with the detail it asks for.
    const tree = (await (await request.get('/api/v1/catalog/categories')).json()) as { data: Node[] };
    const parent = findIn(tree.data, 'power-tools');
    expect(parent?.children.map((c) => c.slug)).toContain(slug);
    expect(findIn(tree.data, slug)?.required_attributes.map((a) => a.key)).toEqual(['power_source']);

    // A slug already used is refused on its field.
    await add.getByLabel('Name', { exact: true }).fill(`Another ${run}`);
    await add.getByLabel('Web address name').fill(slug);
    await add.getByRole('button', { name: 'Add category' }).click();
    await expect(add.getByText('Another category already uses this slug.')).toBeVisible();

    await page.getByRole('button', { name: `Change ${name}` }).click();
    const edit = page.locator('section', { has: page.getByRole('heading', { name: `Change ${name}` }) });
    await edit.getByLabel('Name', { exact: true }).fill(`${name} and drivers`);
    await edit.getByLabel(/Shown to sellers and buyers/).uncheck();
    await axe(page);
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText(`${name} and drivers is updated.`)).toBeVisible();
    const row = page.getByRole('listitem').filter({ hasText: `${name} and drivers` });
    await expect(row.getByText('Turned off')).toBeVisible();
    const after = (await (await request.get('/api/v1/catalog/categories')).json()) as { data: Node[] };
    expect(findIn(after.data, slug)).toBeUndefined();
  });

  test('is for admins only', async ({ page, request }) => {
    const { phone } = await registerByApi(request);
    await signInWithPassword(page, phone, '/admin/categories');
    await expect(page.getByText('Managing categories is for admins.')).toBeVisible();
  });
});
