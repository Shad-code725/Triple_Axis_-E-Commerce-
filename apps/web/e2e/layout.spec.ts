import { type Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { registerByApi, signInAsNewAdmin, signInAsNewOfficer, signInWithPassword } from './helpers';

// TC-INT-01 (FR-INT-01): "Every screen renders at 360 px wide with no horizontal scroll and touch targets of
// at least 44 px." The signed-out pages are measured in auth.spec.ts and the Business Console in
// console.spec.ts; this measures every other signed-in screen the same way (Sprint 5 task 10), as the
// person who sees it: a shopper, a seller's owner, an admin and a verification officer. Links inside a sentence are exempt (WCAG 2.5.8).
async function problemsAt360(page: Page): Promise<string[]> {
  // A heading, or a status line where the screen is not for this person (the officer's queue for an admin).
  await expect(page.locator('main').locator('h1, [role=status]').first()).toBeVisible();
  return page.evaluate(() => {
    const out: string[] = [];
    const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    if (overflow > 0) out.push(`scrolls sideways by ${overflow} px`);
    for (const el of document.querySelectorAll('button, input:not([type=checkbox]):not([type=radio]):not([type=hidden]), select, textarea, label:has(input[type=checkbox]), label:has(input[type=radio]), a:not(p a):not(label a):not(li > p a)')) {
      const h = el.getBoundingClientRect().height;
      if (h > 0 && h < 44) out.push(`${Math.round(h)} px: ${el.outerHTML.slice(0, 90)}`);
    }
    return out;
  });
}

async function measure(page: Page, paths: readonly string[]) {
  const found: Record<string, string[]> = {};
  for (const path of paths) {
    await page.goto(path);
    await page.waitForURL((u) => u.pathname === path.split('?')[0]);
    const problems = await problemsAt360(page);
    if (problems.length > 0) found[path] = problems;
  }
  expect(found).toEqual({});
}

test.describe('every signed-in screen at 360 px (FR-INT-01, TC-INT-01)', () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test('a shopper: account, profile, security and the side homes', async ({ page, request }) => {
    const { phone } = await registerByApi(request, 'shopper');
    await signInWithPassword(page, phone, '/account');
    await page.waitForURL((u) => u.pathname === '/account');
    await measure(page, ['/account', '/account/profile', '/account/security', '/shop', '/business', '/enterprise']);
  });

  test("a seller's owner: the team and getting verified", async ({ page, request }) => {
    const { phone } = await registerByApi(request, 'seller', `Layout ${Date.now()} Ltd`);
    await signInWithPassword(page, phone, '/account');
    await page.waitForURL((u) => u.pathname === '/get-verified' || u.pathname === '/account');
    await page.goto('/account');
    await page.getByRole('link', { name: 'Team' }).first().click();
    await page.waitForURL((u) => u.pathname === '/account/team');
    const team = page.url().replace(/^https?:\/\/[^/]+/, '');
    await measure(page, [team, '/get-verified']);
  });

  test('an admin: every back-office screen', async ({ page, request }) => {
    await signInAsNewAdmin(page, request, '/admin');
    await measure(page, ['/admin', '/admin/verification', '/admin/suspension', '/admin/audit', '/admin/categories', '/admin/products']);
  });

  test("a verification officer: the queue", async ({ page, request }) => {
    await signInAsNewOfficer(page, request, '/admin/verification');
    await measure(page, ['/admin/verification']);
  });
});
