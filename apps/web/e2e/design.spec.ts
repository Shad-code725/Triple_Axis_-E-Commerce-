import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// Sprint 3 task 1: the design foundation. An automated WCAG 2.1 A and AA scan (colour contrast, labels,
// names, landmarks) of the design reference and every screen built on it, at desktop width and at 360 px
// (FR-INT-01; a step towards NFR-USE-02). The reference page is served where DESIGN_REFERENCE=1.
const pages = ['/design', '/', '/start', '/sign-up?type=seller', '/sign-in', '/reset-password', '/verify-phone', '/privacy', '/terms'];

for (const width of [1280, 360]) {
  test.describe(`accessibility at ${width} px`, () => {
    test.use({ viewport: { width, height: 800 } });
    for (const path of pages) {
      test(path, async ({ page }) => {
        await page.goto(path);
        const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
        expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
      });
    }
  });
}

test('the Kinyarwanda notice state passes too', async ({ page }) => {
  await page.goto('/sign-up?type=shopper');
  await page.getByRole('button', { name: 'Kinyarwanda' }).click();
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(result.violations.map((v) => v.id)).toEqual([]);
});
