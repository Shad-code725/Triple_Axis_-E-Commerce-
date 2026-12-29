import AxeBuilder from '@axe-core/playwright';
import { type Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { registerByApi, signInWithPassword } from './helpers';

// Sprint 3 task 1b: the landing page, the two-step sign-up (choose the account type, then the details) and
// the verification page each account type is sent to (FR-PLT-01, FR-PLT-08, FR-PLT-09, ADR 0008).

const wcag = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const axe = async (page: Page) =>
  (await new AxeBuilder({ page }).withTags(wcag).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);

test.describe('landing and step 1 (FR-PLT-01)', () => {
  test('the landing page leads to the account choice, and the choice to step 2', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    // The four account types, each with how it is checked.
    for (const label of ['Shopper', 'Business buyer', 'Seller', 'Enterprise']) await expect(page.getByRole('heading', { name: label, exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Get started' }).first().click();
    await expect(page).toHaveURL(/\/start$/);

    await expect(page.getByText('Step 1 of 2')).toBeVisible();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText('Choose the account that fits how you trade.')).toBeVisible();
    await expect(page).toHaveURL(/\/start$/);

    await page.getByRole('radio', { name: /^Seller/ }).check();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(/\/sign-up\?type=seller$/);
    await expect(page.getByText('Step 2 of 2')).toBeVisible();
    await expect(page.getByText('Account type: Seller')).toBeVisible();
    await expect(page.getByLabel('Business or organisation name')).toBeVisible();

    await page.getByRole('link', { name: /Change account type/ }).click();
    await expect(page).toHaveURL(/\/start$/);
    await page.getByRole('radio', { name: /^Shopper/ }).check();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(/\/sign-up\?type=shopper$/);
    await expect(page.getByLabel('Business or organisation name')).toHaveCount(0);
  });

  test('sign-up without a known account type goes back to step 1', async ({ page }) => {
    await page.goto('/sign-up');
    await expect(page).toHaveURL(/\/start$/);
    await page.goto('/sign-up?type=staff');
    await expect(page).toHaveURL(/\/start$/);
  });

  test('sign-in offers the account choice to someone new', async ({ page }) => {
    await page.goto('/sign-in');
    await page.getByRole('link', { name: 'Create an account' }).click();
    await expect(page).toHaveURL(/\/start$/);
  });
});

test.describe('after sign-in, verification by account type (FR-PLT-08, ADR 0008)', () => {
  test('a signed-out visit asks for sign-in first, then returns', async ({ page, request }) => {
    await page.goto('/get-verified');
    await expect(page).toHaveURL(/\/sign-in\?next=\/get-verified$/);
    const { phone } = await registerByApi(request);
    await page.getByLabel('Mobile number or email').fill(phone);
    await page.getByLabel('Password').fill('end to end password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/get-verified$/);
    // A shopper needs no business documents.
    await expect(page.getByRole('heading', { name: 'No business checks needed' })).toBeVisible();
  });

  for (const [type, docs, home] of [
    ['seller', ['Business registration certificate', 'TIN certificate', "Owner's ID", 'Photo of your premises'], /\/console$/],
    ['enterprise', ['Business registration certificate', 'TIN certificate', "Authorised signatory's ID", 'Authorisation letter'], /\/enterprise$/],
    ['business_buyer', ['Business registration certificate', 'TIN certificate'], /\/business$/],
  ] as const) {
    test(`a ${type} owner lands on the verification page with what to send`, async ({ page, request }) => {
      const { phone } = await registerByApi(request, type);
      await signInWithPassword(page, phone);
      await expect(page).toHaveURL(/\/get-verified$/);
      const org = page.getByRole('region', { name: 'End To End Ltd' }).or(page.locator('section', { has: page.getByRole('heading', { name: 'End To End Ltd' }) }));
      await expect(org.getByText('Unverified')).toBeVisible();
      for (const d of docs) await expect(org.getByText(d, { exact: true })).toBeVisible();
      // Nothing to upload into until the owner starts the check (task 8; e2e/verification.spec.ts goes on from here).
      await expect(org.getByRole('button', { name: 'Start verification' })).toBeVisible();
      await expect(page.locator('input[type=file]')).toHaveCount(0);
      expect(await axe(page)).toEqual([]);
      await org.getByRole('link', { name: /^Continue to your/ }).click();
      await expect(page).toHaveURL(home);
    });
  }

  test('the verification page passes at 360 px', async ({ page, request }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    const { phone } = await registerByApi(request, 'seller');
    await signInWithPassword(page, phone);
    await expect(page).toHaveURL(/\/get-verified$/);
    await expect(page.getByRole('heading', { name: 'Get verified' })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    expect(await axe(page)).toEqual([]);
  });
});
