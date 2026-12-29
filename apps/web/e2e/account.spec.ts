import AxeBuilder from '@axe-core/playwright';
import { type Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { codeSentTo, e164, newPhone, registerByApi, signInAsNewAdmin, signInWithPassword, totp } from './helpers';

const axe = async (page: Page) => {
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
};

test.describe('the signed-in home (FR-PLT-04, FR-PLT-08)', () => {
  test('a signed-out visit asks for sign-in, then shows the organisations with their status', async ({ page, request }) => {
    const name = `Home ${Date.now()} Ltd`;
    const { phone } = await registerByApi(request, 'seller', name);
    await page.goto('/account');
    await page.waitForURL(/\/sign-in\?next=%2Faccount/);
    await page.getByLabel('Mobile number or email').fill(phone);
    await page.getByLabel('Password').fill('end to end password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL((u) => u.pathname === '/account');
    const card = page.locator('section', { has: page.getByRole('heading', { name, exact: true }) });
    await expect(card.getByText('Unverified', { exact: true })).toBeVisible();
    await expect(card.getByText('Seller · Owner')).toBeVisible();
    await expect(card.getByRole('link', { name: 'Get verified' })).toHaveAttribute('href', '/get-verified');
    await axe(page);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.waitForURL((u) => u.pathname === '/sign-in');
    await page.goto('/account');
    await page.waitForURL(/\/sign-in/);
  });

  test('passes at 360 px, and a side home shows the same header', async ({ page, request }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    const { phone } = await registerByApi(request, 'shopper');
    await signInWithPassword(page, phone, '/account');
    await page.waitForURL((u) => u.pathname === '/account');
    await expect(page.getByText('You shop as a person')).toBeVisible();
    await axe(page);
    await page.goto('/shop');
    await expect(page.getByRole('navigation', { name: 'Your account' })).toBeVisible();
    await axe(page);
  });
});

test.describe('the team (FR-PLT-04, FR-B2B-11, ADR 0007)', () => {
  test('an owner invites, the person accepts, the owner changes the role and removes them', async ({ browser, request }) => {
    const orgName = `Team ${Date.now()} Ltd`;
    const owner = await registerByApi(request, 'seller', orgName);
    const staff = await registerByApi(request, 'shopper');
    const ownerPage = await (await browser.newContext()).newPage();
    const staffPage = await (await browser.newContext()).newPage();

    await signInWithPassword(ownerPage, owner.phone, '/account');
    await ownerPage.waitForURL((u) => u.pathname === '/account');
    await ownerPage.getByRole('link', { name: 'Team' }).first().click();
    await expect(ownerPage.getByRole('heading', { name: `${orgName} team` })).toBeVisible();

    // Someone without an account cannot be invited.
    await ownerPage.getByLabel('Their mobile number or email').fill(newPhone());
    await ownerPage.getByRole('button', { name: 'Send invitation' }).click();
    await expect(ownerPage.getByText('No account uses this contact.')).toBeVisible();

    await ownerPage.getByLabel('Their mobile number or email').fill(staff.phone);
    await ownerPage.getByLabel('Role').selectOption('stock_clerk');
    await ownerPage.getByLabel('Spend limit in RWF (optional)').fill('150,000');
    await ownerPage.getByRole('button', { name: 'Send invitation' }).click();
    await expect(ownerPage.getByText('Invitation sent.')).toBeVisible();
    const table = ownerPage.getByRole('table');
    await expect(table.getByRole('row', { name: /Stock clerk.*RWF 150,000.*Invited/ })).toBeVisible();
    await axe(ownerPage);

    await signInWithPassword(staffPage, staff.phone, '/account');
    await staffPage.waitForURL((u) => u.pathname === '/account');
    await expect(staffPage.getByText(orgName, { exact: true })).toBeVisible();
    await staffPage.getByRole('button', { name: 'Accept' }).click();
    await expect(staffPage.getByText(`You joined ${orgName} as stock clerk.`)).toBeVisible();
    await expect(staffPage.locator('section', { has: staffPage.getByRole('heading', { name: orgName, exact: true }) }).getByText('Seller · Stock clerk')).toBeVisible();

    await ownerPage.reload();
    const row = table.getByRole('row', { name: /End To End.*Stock clerk.*Active/ });
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'Change' }).click();
    await ownerPage.getByLabel('Role', { exact: true }).last().selectOption('manager');
    await ownerPage.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(ownerPage.getByText("End To End's membership is updated.")).toBeVisible();
    await expect(table.getByRole('row', { name: /Manager.*Active/ })).toBeVisible();

    // The last owner cannot be removed.
    ownerPage.once('dialog', (d) => void d.accept());
    await table.getByRole('row', { name: /\(you\)/ }).getByRole('button', { name: 'Remove' }).click();
    await expect(ownerPage.getByText('An organisation keeps at least one owner.')).toBeVisible();

    ownerPage.once('dialog', (d) => void d.accept());
    await table.getByRole('row', { name: /Manager/ }).getByRole('button', { name: 'Remove' }).click();
    await expect(ownerPage.getByText('End To End is no longer a member.')).toBeVisible();
    await expect(table.getByRole('row', { name: /Manager/ })).toHaveCount(0);
  });
});

test.describe('profile and privacy choices (FR-PLT-02, NFR-CMP-03)', () => {
  test('changes the name, confirms a new number by SMS and changes a marketing choice', async ({ page, request }) => {
    const { phone } = await registerByApi(request, 'shopper');
    await signInWithPassword(page, phone, '/account/profile');
    await page.waitForURL((u) => u.pathname === '/account/profile');
    await page.getByLabel('Full name').fill('Renamed Person');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Saved.', { exact: true })).toBeVisible();

    const fresh = newPhone();
    await page.getByLabel('Mobile number', { exact: true }).fill(fresh);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Saved. Confirm your new number below.')).toBeVisible();
    await expect(page.getByText('Not confirmed', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Send me a code' }).click();
    await page.getByLabel('Code', { exact: true }).fill(await codeSentTo(e164(fresh), 'otp_verify_phone'));
    await page.getByRole('button', { name: 'Confirm number' }).click();
    await expect(page.getByText('Confirmed', { exact: true })).toBeVisible();

    await expect(page.getByText(/Accepted .*version draft/).first()).toBeVisible();
    await page.getByLabel('Send me offers by SMS.').check();
    await page.getByRole('button', { name: 'Save choices' }).click();
    await expect(page.getByText('Your choices are saved.')).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('Send me offers by SMS.')).toBeChecked();
    await expect(page.getByLabel('Send me offers by email.')).not.toBeChecked();
    await axe(page);
  });
});

test.describe('security (NFR-SEC-03, FR-PLT-05)', () => {
  test('a seller owner turns the authenticator on and off, and signs out of all devices', async ({ browser, page, request }) => {
    const { phone } = await registerByApi(request, 'seller', `Secure ${Date.now()} Ltd`);
    await signInWithPassword(page, phone, '/account/security');
    await page.waitForURL((u) => u.pathname === '/account/security');
    await page.getByRole('button', { name: 'Set up an authenticator app' }).click();
    const key = (await page.getByTestId('setup-key').textContent()) ?? '';
    await page.getByLabel('Code from your app').fill(totp(key));
    await page.getByRole('button', { name: 'Turn on' }).click();
    await expect(page.getByTestId('recovery-codes').locator('li')).toHaveCount(10);
    const recovery = (await page.getByTestId('recovery-codes').locator('li').first().textContent()) ?? '';
    await page.getByRole('button', { name: 'I have saved them' }).click();
    await expect(page.getByText('On', { exact: true })).toBeVisible();
    await expect(page.getByText(/10 recovery codes left/)).toBeVisible();
    await axe(page);

    await page.getByRole('button', { name: 'Turn off' }).click();
    await page.getByLabel('Code from your app or a recovery code').fill(recovery);
    await page.getByRole('button', { name: 'Turn off' }).click();
    await expect(page.getByText('The authenticator app is turned off.')).toBeVisible();

    const other = await (await browser.newContext()).newPage();
    await signInWithPassword(other, phone, '/account');
    await other.waitForURL((u) => u.pathname === '/account');
    await page.getByRole('button', { name: 'Sign out of all devices' }).click();
    await page.waitForURL(/signed_out=everywhere/);
    await expect(page.getByText('You are signed out on every device.')).toBeVisible();
    await other.goto('/account/profile');
    await other.waitForURL(/\/sign-in/);
  });
});

test.describe('the audit log (FR-PLT-45, NFR-SEC-06)', () => {
  test('an admin sees the tamper check and finds a suspension by its action', async ({ page, request }) => {
    const target = await registerByApi(request, 'shopper');
    await signInAsNewAdmin(page, request, '/admin/suspension');
    await page.getByRole('radio', { name: /A person/ }).check();
    await page.getByLabel('Person ID').fill(target.userId);
    await page.getByRole('textbox', { name: 'Reason' }).fill('End to end audit check');
    await page.getByRole('button', { name: 'Suspend the person' }).click();
    await expect(page.getByText('Person suspended')).toBeVisible();

    await page.getByRole('link', { name: 'Audit log' }).click();
    await expect(page.getByText('Intact', { exact: true })).toBeVisible();
    await expect(page.getByText(/All [\d,]+ rows match/)).toBeVisible();
    await page.getByLabel('Action').fill('user.suspended');
    await page.getByLabel('Subject ID').fill(target.userId);
    await page.getByRole('button', { name: 'Search' }).click();
    const rows = page.getByRole('table').getByRole('row');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(1)).toContainText('user.suspended');
    await axe(page);
  });

  test('is for admins only', async ({ page, request }) => {
    const { phone } = await registerByApi(request, 'shopper');
    await signInWithPassword(page, phone, '/admin/audit');
    await expect(page.getByText('The audit log is for admins.')).toBeVisible();
  });
});
