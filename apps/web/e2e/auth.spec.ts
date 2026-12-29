import { type Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { codeSentTo, e164, grantAdmin, newPhone, PASSWORD, registerByApi, signInWithPassword, totp } from './helpers';

// Sprint 2 task 8 (ADR 0007): sign-up, phone check, sign-in with and without a second factor, and password
// reset, through the screens. NFR-CMP-01, 02, 04, 10; FR-PLT-01 to 03; NFR-SEC-03; FR-INT-01.

// The form's own error box; Next's route announcer is also role="alert".
const alertOn = (page: Page) => page.locator('[role=alert]:not(#__next-route-announcer__)');

// Step 2 of sign-up, for the account type chosen in step 1.
async function fillSignUp(page: Page, phone: string, accountType: 'shopper' | 'seller' = 'shopper') {
  await page.goto(`/sign-up?type=${accountType}`);
  await page.getByLabel('Your name').fill('Aline Mukamana');
  if (accountType !== 'shopper') await page.getByLabel('Business or organisation name').fill('Duka Ltd');
  await page.getByLabel('Mobile number', { exact: true }).fill(phone);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
}

test.describe('sign-up (NFR-CMP-01, NFR-CMP-02, NFR-CMP-10)', () => {
  test('shows the privacy notice, records the consents, and checks the phone', async ({ page }) => {
    await page.goto('/sign-up?type=shopper');
    const notice = page.getByRole('region', { name: 'Privacy notice' });
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('Version draft');
    await expect(notice).toContainText('We do not ask for your date of birth.');
    // NFR-CMP-02: Kinyarwanda is offered; until the approved text arrives the screen says so.
    await notice.getByRole('button', { name: 'Kinyarwanda' }).click();
    await expect(notice).toContainText('will appear here once it is approved');
    await notice.getByRole('button', { name: 'English' }).click();

    const phone = newPhone();
    await fillSignUp(page, phone);
    await expect(page.getByText('Account type: Shopper')).toBeVisible();
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText('You need to accept the terms and the privacy notice')).toBeVisible();
    await expect(page.getByText('Accounts are for people aged 18 and over.')).toBeVisible();

    await page.getByLabel(/I accept the/).check();
    await page.getByLabel('I am 18 or older.').check();
    await page.getByRole('button', { name: 'Create account' }).click();

    await expect(page).toHaveURL(/\/verify-phone$/);
    await expect(page.getByLabel('Mobile number', { exact: true })).toHaveValue(phone);
    await page.getByLabel('Code').fill('000000');
    await page.getByRole('button', { name: 'Check code' }).click();
    await expect(page.getByText('The code is wrong or has expired.')).toBeVisible();
    await page.getByLabel('Code').fill(await codeSentTo(e164(phone), 'otp_verify_phone'));
    await page.getByRole('button', { name: 'Check code' }).click();
    await expect(page.getByText('Your mobile number is checked.')).toBeVisible();

    await page.getByRole('link', { name: 'Sign in' }).click();
    await signInWithPassword(page, phone);
    // A shopper has no business checks and lands in the shop.
    await expect(page).toHaveURL(/\/shop$/);
    // NFR-CMP-01: terms, privacy and the 18+ declaration at the version shown; no marketing row, as none
    // was chosen.
    const consents = await page.request.get('/api/v1/me/consents');
    expect(consents.status()).toBe(200);
    const rows = ((await consents.json()) as { data: Array<{ purpose: string; policy_version: string; granted: boolean }> }).data;
    expect(rows.map((r) => r.purpose).sort()).toEqual(['age_18', 'privacy', 'terms']);
    expect(rows.every((r) => r.policy_version === 'draft' && r.granted)).toBe(true);
    const me = (await (await page.request.get('/api/v1/me')).json()) as { phone_verified: boolean };
    expect(me.phone_verified).toBe(true);
  });

  test('asks only for what the account type needs (NFR-CMP-04)', async ({ page }) => {
    await page.goto('/sign-up?type=shopper');
    await expect(page.getByLabel('Your name')).toBeVisible();
    await expect(page.getByLabel('Business or organisation name')).toHaveCount(0);
    await page.goto('/sign-up?type=seller');
    await expect(page.getByLabel('Business or organisation name')).toBeVisible();
    // No date of birth, address or ID number: the 18+ declaration is a tick box.
    await expect(page.getByLabel(/birth|address|national id/i)).toHaveCount(0);
    await expect(page.locator('input:not([type=checkbox])')).toHaveCount(5);
  });

  test('records a marketing choice only when one is made, and refuses a number already in use', async ({ page }) => {
    const phone = newPhone();
    await fillSignUp(page, phone, 'seller');
    await page.getByLabel(/I accept the/).check();
    await page.getByLabel('I am 18 or older.').check();
    await page.getByLabel('Send me offers by SMS.').check();
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page).toHaveURL(/\/verify-phone$/);
    await signInWithPassword(page, phone);
    // The owner of a seller that is not verified yet goes to the verification page (ADR 0008).
    await expect(page).toHaveURL(/\/get-verified$/);
    const rows = ((await (await page.request.get('/api/v1/me/consents')).json()) as { data: Array<{ purpose: string }> }).data;
    expect(rows.map((r) => r.purpose).sort()).toEqual(['age_18', 'marketing_sms', 'privacy', 'terms']);

    await fillSignUp(page, phone);
    await page.getByLabel(/I accept the/).check();
    await page.getByLabel('I am 18 or older.').check();
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText('An account already uses this phone number.')).toBeVisible();
  });
});

test.describe('sign-in', () => {
  test('explains a wrong password, and goes to the page asked for, on this site only', async ({ page, request }) => {
    const { phone } = await registerByApi(request);
    await page.goto('/sign-in');
    await page.getByLabel('Mobile number or email').fill(phone);
    await page.getByLabel('Password').fill('not the password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(alertOn(page)).toHaveText('The phone, email or password is wrong.');

    await signInWithPassword(page, phone, '/console');
    await expect(page).toHaveURL(/\/console$/);
    await page.context().clearCookies();
    await signInWithPassword(page, phone, '//evil.example/');
    await expect(page).toHaveURL(/^http:\/\/localhost:\d+\/shop$/);
  });

  test('asks for the authenticator code, or a recovery code, once one is set up (NFR-SEC-03)', async ({ page, request }) => {
    const { phone } = await registerByApi(request, 'seller');
    // Set up the authenticator through the API as the signed-in user.
    const login = await request.post('/api/v1/auth/login', { data: { phone, password: PASSWORD } });
    const csrf = ((await login.json()) as { csrf_token: string }).csrf_token;
    const setup = (await (await request.post('/api/v1/me/mfa/setup', { headers: { 'X-CSRF-Token': csrf } })).json()) as { secret: string };
    const confirm = await request.post('/api/v1/me/mfa/confirm', { headers: { 'X-CSRF-Token': csrf }, data: { code: totp(setup.secret, -1) } });
    expect(confirm.status()).toBe(200);
    const recovery = ((await confirm.json()) as { recovery_codes: string[] }).recovery_codes;

    await signInWithPassword(page, phone);
    await expect(page.getByText('Open your authenticator app')).toBeVisible();
    await page.getByLabel('Code from your app').fill('000000');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(alertOn(page)).toHaveText('The code is wrong.');
    await page.getByLabel('Code from your app').fill(totp(setup.secret));
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(/\/get-verified$/);

    await page.context().clearCookies();
    await signInWithPassword(page, phone);
    await page.getByRole('button', { name: 'Use a recovery code instead' }).click();
    await page.getByLabel('Recovery code').fill(recovery[0] ?? '');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(/\/get-verified$/);
  });

  test('an admin with no authenticator sets one up before getting in (TC-NFR-SEC-03)', async ({ page, request }) => {
    const { phone, userId } = await registerByApi(request);
    await grantAdmin(userId);
    await signInWithPassword(page, phone, '/admin');
    await expect(page.getByRole('heading', { name: 'Set up an authenticator app' })).toBeVisible();
    const key = (await page.getByTestId('setup-key').textContent()) ?? '';
    expect(key.replace(/\s/g, '')).toMatch(/^[A-Z2-7]{32}$/);
    // No session yet: the password alone gives an admin nothing.
    expect((await page.request.get('/api/v1/me')).status()).toBe(401);
    await page.getByLabel('Code from your app').fill(totp(key));
    await page.getByRole('button', { name: 'Finish setting up' }).click();
    await expect(page.getByTestId('recovery-codes').locator('li')).toHaveCount(10);
    await page.getByRole('button', { name: 'I have saved them, continue' }).click();
    await expect(page).toHaveURL(/\/admin$/);
    expect((await page.request.get('/api/v1/staff/audit-log')).status()).toBe(200);
  });
});

test.describe('password reset (FR-PLT-03)', () => {
  test('a code by SMS sets a new password', async ({ page, request }) => {
    const { phone } = await registerByApi(request);
    await page.goto('/reset-password');
    await page.getByLabel('Mobile number or email').fill(phone);
    await page.getByRole('button', { name: 'Send a code' }).click();
    await expect(page.getByText('If an account uses this number')).toBeVisible();
    await page.getByLabel('Code').fill(await codeSentTo(e164(phone), 'otp_reset_password'));
    await page.getByLabel('New password').fill('a brand new password');
    await page.getByRole('button', { name: 'Set new password' }).click();
    await expect(page.getByText('Your password is changed')).toBeVisible();

    await page.getByRole('link', { name: 'Sign in' }).click();
    await page.getByLabel('Mobile number or email').fill(phone);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(alertOn(page)).toHaveText('The phone, email or password is wrong.');
    await page.getByLabel('Password').fill('a brand new password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/shop$/);
  });
});

// TC-INT-01: at 360 px nothing scrolls sideways and every control is at least 44 px tall. Links inside a
// sentence (the terms link in the consent label) are exempt, as in WCAG 2.5.8. These are the signed-out
// pages; the signed-in screens run the same check in their own tests (account, verification, admin, and
// the Business Console in console.spec.ts).
test.describe('360 px layout (FR-INT-01, TC-INT-01)', () => {
  test.use({ viewport: { width: 360, height: 740 } });
  for (const path of ['/', '/start', '/sign-up?type=seller', '/sign-in', '/reset-password', '/verify-phone', '/privacy', '/terms']) {
    test(path, async ({ page }) => {
      await page.goto(path);
      await expect(page.locator('h1, h2').first()).toBeAttached();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      const small = await page.evaluate(() =>
        [...document.querySelectorAll('button, input:not([type=checkbox]):not([type=radio]), select, label:has(input[type=checkbox]), label:has(input[type=radio]), a:not(p a):not(label a)')]
          .map((el) => ({ el: el.outerHTML.slice(0, 80), h: el.getBoundingClientRect().height }))
          .filter((x) => x.h > 0 && x.h < 44),
      );
      expect(small).toEqual([]);
    });
  }
});
