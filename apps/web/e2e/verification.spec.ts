import AxeBuilder from '@axe-core/playwright';
import { type Browser, type Locator, type Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { registerByApi, signInAsNewAdmin, signInAsNewOfficer, signInWithPassword, withDb } from './helpers';

// Sprint 3 task 8 (ADR 0008): the owner's verification case, the officer's queue and decision, and an
// admin's suspend and restore, through the screens. FR-PLT-07, FR-PLT-08, FR-PLT-43, FR-PLT-44;
// TC-PLT-07, TC-PLT-08, TC-PLT-43, TC-PLT-44; FR-INT-01.

const wcag = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const axe = async (page: Page) =>
  (await new AxeBuilder({ page }).withTags(wcag).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
const noSidewaysScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

// A small file each check accepts, and one that is not what it claims to be.
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
const NOT_A_PDF = Buffer.from('This is a text file, not a PDF.\n');

const STATUSES = ['Unverified', 'Pending', 'Verified', 'Rejected', 'Suspended'];
let n = 0;
const orgName = (what: string) => `${what} ${Date.now().toString(36)}${(n += 1)} Ltd`;

// A second person in their own browser, with their own session.
async function another(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ baseURL: process.env.WEB_URL ?? 'http://localhost:3000' });
  return context.newPage();
}

const card = (page: Page, name: string) => page.locator('section', { has: page.getByRole('heading', { name, exact: true }) });

// FR-PLT-08: exactly one status, the one given.
async function expectStatus(org: Locator, status: string) {
  await expect(org.getByText(status, { exact: true })).toBeVisible();
  for (const other of STATUSES.filter((s) => s !== status)) await expect(org.getByText(other, { exact: true })).toHaveCount(0);
}

async function send(page: Page, item: string, file: { name: string; mimeType: string; buffer: Buffer }) {
  const row = page.getByRole('listitem', { name: item });
  // The open case's row, with its status, not the list shown before the check starts.
  await expect(row.getByText(/^(Not sent yet|Not accepted)$/)).toBeVisible();
  await row.locator('input[type=file]').setInputFiles(file);
  await row.getByRole('button', { name: 'Send' }).click();
  return row;
}

// Older cases (the seed's, earlier runs') can fill the first page: show more until this one is listed.
async function openCase(officer: Page, name: string) {
  const button = officer.getByRole('button', { name: `Open the case for ${name}` });
  await expect(officer.getByRole('heading', { name: 'Verification queue' })).toBeVisible();
  while ((await button.count()) === 0) {
    const more = officer.getByRole('button', { name: 'Show more cases' });
    if ((await more.count()) === 0) break;
    const before = await officer.getByRole('row').count();
    await more.click();
    await expect.poll(() => officer.getByRole('row').count()).toBeGreaterThan(before);
  }
  await button.click();
  await expect(officer.getByRole('heading', { name, level: 1 })).toBeVisible();
}

async function showAll(officer: Page) {
  const more = officer.getByRole('button', { name: 'Show more cases' });
  while ((await more.count()) > 0) {
    const before = await officer.getByRole('row').count();
    await more.click();
    await expect.poll(() => officer.getByRole('row').count()).toBeGreaterThan(before);
  }
}

async function caseIdOf(org: string): Promise<{ orgId: string; caseId: string }> {
  return withDb(async (db) => {
    const r = await db.query<{ org_id: string; case_id: string }>(
      `SELECT o.id AS org_id, c.id AS case_id FROM identity.organisations o JOIN identity.verification_cases c ON c.organisation_id = o.id
        WHERE o.legal_name = $1 ORDER BY c.submitted_at DESC LIMIT 1`,
      [org],
    );
    return { orgId: r.rows[0]?.org_id ?? '', caseId: r.rows[0]?.case_id ?? '' };
  });
}

test.describe('the owner sends their documents (FR-PLT-07, FR-PLT-08)', () => {
  test('a seller starts the check, sends files, sees each check and saves the shop location', async ({ page, request }) => {
    const name = orgName('Duka');
    const { phone } = await registerByApi(request, 'seller', name);
    await signInWithPassword(page, phone);
    await expect(page).toHaveURL(/\/get-verified$/);
    const org = card(page, name);
    await expectStatus(org, 'Unverified');
    await org.getByRole('button', { name: 'Start verification' }).click();
    await expectStatus(org, 'Pending');

    // A file the checks accept: quarantined while checked, then counted.
    const registration = await send(page, 'Business registration certificate', { name: 'registration.pdf', mimeType: 'application/pdf', buffer: PDF });
    await expect(registration.getByText(/^(Being checked|Checked)$/)).toBeVisible();
    await expect(registration.getByText('Checked', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(registration.locator('input[type=file]')).toHaveCount(0);

    // One that claims to be a PDF and is not: refused with the reason, and the owner can send another.
    const tin = await send(page, 'TIN certificate', { name: 'tin.pdf', mimeType: 'application/pdf', buffer: NOT_A_PDF });
    await expect(tin.getByText('Not accepted', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(tin.getByText(/not a PDF, JPEG or PNG/)).toBeVisible();
    await expect(tin.locator('input[type=file]')).toHaveCount(1);

    // A file type the checks never take is stopped before it is sent.
    await send(page, "Owner's ID", { name: 'id.txt', mimeType: 'text/plain', buffer: NOT_A_PDF });
    await expect(page.getByRole('listitem', { name: "Owner's ID" }).getByText('Choose a PDF, JPEG or PNG file.')).toBeVisible();

    // The shop location is not a file: it is saved on the organisation.
    const location = page.getByRole('listitem', { name: "Your shop's district and sector" });
    await location.getByLabel('District').fill('Gasabo');
    await location.getByLabel('Sector').fill('Kimironko');
    await location.getByRole('button', { name: 'Save location' }).click();
    await expect(location.getByText('Saved', { exact: true })).toBeVisible();

    await expect(org.getByText('Sent for checking')).toBeVisible();
    expect(await axe(page)).toEqual([]);
  });

  test('the open case passes at 360 px', async ({ page, request }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    const name = orgName('Narrow');
    const { phone } = await registerByApi(request, 'seller', name);
    await signInWithPassword(page, phone);
    await card(page, name).getByRole('button', { name: 'Start verification' }).click();
    await expect(page.getByRole('listitem', { name: 'TIN certificate' })).toBeVisible();
    await noSidewaysScroll(page);
    expect(await axe(page)).toEqual([]);
  });
});

test.describe('the verification queue (FR-PLT-43, TC-PLT-43)', () => {
  test('lists cases due soonest first with how long each waited and has left, and flags the late ones', async ({ page, request, browser }) => {
    const late = orgName('Late');
    const fresh = orgName('Fresh');
    // The fresh case is started on the owner's screen.
    const { phone } = await registerByApi(request, 'business_buyer', fresh);
    const owner = await another(browser);
    await signInWithPassword(owner, phone);
    await card(owner, fresh).getByRole('button', { name: 'Start verification' }).click();
    await expect(card(owner, fresh).getByText('Pending', { exact: true })).toBeVisible();
    await owner.context().close();
    // The late one was sent 30 hours ago, past the 24-hour time to decide (verification.sla_hours).
    await registerByApi(request, 'business_buyer', late);
    await withDb((db) =>
      db.query(
        `INSERT INTO identity.verification_cases (organisation_id, level, submitted_at)
         SELECT id, 'basic', now() - interval '30 hours' FROM identity.organisations WHERE legal_name = $1`,
        [late],
      ),
    );

    await signInAsNewOfficer(page, request, '/admin');
    await page.getByRole('link', { name: 'Open the queue' }).click();
    await expect(page).toHaveURL(/\/admin\/verification$/);
    await expect(page.getByRole('heading', { name: 'Verification queue' })).toBeVisible();
    await showAll(page);

    const rows = page.getByRole('row');
    const lateRow = rows.filter({ hasText: late });
    const freshRow = rows.filter({ hasText: fresh });
    await expect(lateRow).toBeVisible();
    await expect(freshRow).toBeVisible();
    await expect(lateRow.getByText(/^Overdue by 6 h/)).toBeVisible();
    await expect(lateRow.getByText(/^1 day 6 h$/)).toBeVisible();
    await expect(freshRow.getByText(/^Overdue/)).toHaveCount(0);
    await expect(freshRow.getByText(/^2[34] h/)).toBeVisible();
    // Due soonest first: the late case comes before the fresh one.
    const names = await rows.allInnerTexts();
    expect(names.findIndex((t) => t.includes(late))).toBeLessThan(names.findIndex((t) => t.includes(fresh)));
    expect(await axe(page)).toEqual([]);

    await page.setViewportSize({ width: 360, height: 740 });
    await expect(page.getByRole('list', { name: 'Cases waiting for an officer' })).toBeVisible();
    await noSidewaysScroll(page);
    expect(await axe(page)).toEqual([]);
  });

  test('is for verification officers only', async ({ page, request }) => {
    const { phone } = await registerByApi(request);
    await signInWithPassword(page, phone, '/admin/verification');
    await expect(page.getByText('The verification queue is for verification officers.')).toBeVisible();
  });
});

test.describe('a case from start to verified, then suspended and restored (TC-PLT-07, TC-PLT-08, TC-PLT-44)', () => {
  test('the officer asks for more, the owner answers, the officer approves, an admin suspends and restores', async ({ page, request, browser }) => {
    test.setTimeout(120_000);
    const name = orgName('Journey');
    const { phone, userId: ownerId } = await registerByApi(request, 'business_buyer', name);
    await signInWithPassword(page, phone);
    const org = card(page, name);
    await org.getByRole('button', { name: 'Start verification' }).click();
    const reg = await send(page, 'Business registration certificate', { name: 'registration.pdf', mimeType: 'application/pdf', buffer: PDF });
    await expect(reg.getByText('Checked', { exact: true })).toBeVisible({ timeout: 30_000 });

    // The officer: approval waits for every item; ask for the TIN certificate instead.
    const officer = await another(browser);
    await signInAsNewOfficer(officer, request);
    await openCase(officer, name);
    await expect(officer.getByRole('radio', { name: /^Approve/ })).toBeDisabled();
    await expect(officer.getByRole('link', { name: /^Open business registration certificate/ })).toHaveAttribute('href', /\/api\/v1\/staff\/documents\/.+\/file$/);
    expect(await axe(officer)).toEqual([]);
    await officer.getByRole('radio', { name: /^Ask for more information/ }).check();
    await officer.getByRole('button', { name: 'Record the decision' }).click();
    await expect(officer.getByText('Say what the owner needs to send.')).toBeVisible();
    await officer.getByRole('textbox', { name: 'Reason' }).fill('Send your TIN certificate as a PDF.');
    await officer.getByRole('button', { name: 'Record the decision' }).click();
    await expect(officer.getByText(`${name} has been asked for more information.`)).toBeVisible();
    await expect(officer.getByRole('row').filter({ hasText: name })).toHaveCount(0);

    // The owner reads the request, sends the TIN and sends the case back.
    await page.reload();
    await expect(org.getByText('Send your TIN certificate as a PDF.').first()).toBeVisible();
    const tin = await send(page, 'TIN certificate', { name: 'tin.pdf', mimeType: 'application/pdf', buffer: PDF });
    await expect(tin.getByText('Checked', { exact: true })).toBeVisible({ timeout: 30_000 });
    await org.getByRole('button', { name: 'Send back for checking' }).click();
    await expect(org.getByText('Sent back for checking')).toBeVisible();
    await expectStatus(org, 'Pending');

    // The officer approves.
    await officer.reload();
    await openCase(officer, name);
    await officer.getByRole('radio', { name: /^Approve/ }).check();
    await officer.getByRole('button', { name: 'Record the decision' }).click();
    await expect(officer.getByText(`${name} is verified.`)).toBeVisible();

    await page.reload();
    await expectStatus(org, 'Verified');
    await expect(org.getByText('Your business is verified.')).toBeVisible();

    // An admin suspends the organisation with a reason; the owner sees it.
    const { orgId, caseId } = await caseIdOf(name);
    const admin = await another(browser);
    await signInAsNewAdmin(admin, request, `/admin/suspension?organisation=${orgId}`);
    await expect(admin.getByLabel('Organisation ID')).toHaveValue(orgId);
    await admin.getByRole('button', { name: 'Suspend the organisation' }).click();
    await expect(admin.getByText('Give a reason.')).toBeVisible();
    await admin.getByRole('textbox', { name: 'Reason' }).fill('Reported for selling counterfeit goods; under review.');
    await admin.getByRole('button', { name: 'Suspend the organisation' }).click();
    await expect(admin.getByText('Organisation suspended')).toBeVisible();
    expect(await axe(admin)).toEqual([]);
    await page.reload();
    await expectStatus(org, 'Suspended');
    await expect(org.getByText('Reported for selling counterfeit goods; under review.')).toBeVisible();

    // Suspending again is refused; restoring brings back the status it had.
    await admin.getByRole('button', { name: 'Suspend the organisation' }).click();
    await expect(admin.getByRole('alert').filter({ hasText: /already suspended/i })).toBeVisible();
    await admin.getByRole('radio', { name: /^Restore/ }).check();
    await admin.getByRole('button', { name: 'Restore the organisation' }).click();
    await expect(admin.getByText('Organisation restored')).toBeVisible();
    await page.reload();
    await expectStatus(org, 'Verified');

    // A suspended person is signed out and cannot sign in until restored.
    await admin.getByRole('radio', { name: /^A person/ }).check();
    await admin.getByLabel('Person ID').fill(ownerId);
    await admin.getByRole('radio', { name: /^Suspend/ }).check();
    await admin.getByRole('textbox', { name: 'Reason' }).fill('Account takeover suspected; the owner asked us to lock it.');
    await admin.getByRole('button', { name: 'Suspend the person' }).click();
    await expect(admin.getByText('Their sessions have ended')).toBeVisible();
    await page.reload();
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fget-verified$|\/sign-in\?next=\/get-verified$/);
    await page.getByLabel('Mobile number or email').fill(phone);
    await page.getByLabel('Password').fill('end to end password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.locator('[role=alert]:not(#__next-route-announcer__)')).toBeVisible();
    await admin.getByRole('radio', { name: /^Restore/ }).check();
    await admin.getByRole('button', { name: 'Restore the person' }).click();
    await expect(admin.getByText('Person restored')).toBeVisible();
    await signInWithPassword(page, phone);
    await expect(page).not.toHaveURL(/\/sign-in/);

    // Every step is in the audit log (FR-PLT-45).
    const actions = await withDb(async (db) =>
      (
        await db.query<{ action: string }>(
          `SELECT action FROM platform.audit_log WHERE subject_id::text IN ($1, $2, $3) ORDER BY id`,
          [orgId, ownerId, caseId],
        )
      ).rows.map((r) => r.action),
    );
    for (const a of ['verification_case.submitted', 'verification_case.decided', 'verification_case.resubmitted', 'organisation.suspended', 'organisation.restored', 'user.suspended', 'user.restored']) {
      expect(actions).toContain(a);
    }
  });

  test('a rejected owner sees the reason and can start a new check', async ({ page, request, browser }) => {
    const name = orgName('Rejected');
    const { phone } = await registerByApi(request, 'business_buyer', name);
    await signInWithPassword(page, phone);
    const org = card(page, name);
    await org.getByRole('button', { name: 'Start verification' }).click();
    await expectStatus(org, 'Pending');

    const officer = await another(browser);
    await signInAsNewOfficer(officer, request);
    await openCase(officer, name);
    await officer.getByRole('radio', { name: /^Reject/ }).check();
    await officer.getByRole('textbox', { name: 'Reason' }).fill('The business is not registered in Rwanda.');
    await officer.getByRole('button', { name: 'Record the decision' }).click();
    await expect(officer.getByText(`The case for ${name} is rejected.`)).toBeVisible();

    await page.reload();
    await expectStatus(org, 'Rejected');
    await expect(org.getByText('The business is not registered in Rwanda.').first()).toBeVisible();
    await org.getByRole('button', { name: 'Start a new check' }).click();
    await expectStatus(org, 'Pending');
  });
});

test.describe('suspend and restore (FR-PLT-44)', () => {
  test('is for admins only, and checks the ID before sending', async ({ page, request, browser }) => {
    const officer = await another(browser);
    await signInAsNewOfficer(officer, request, '/admin/suspension');
    await expect(officer.getByText('Suspending and restoring is for admins.')).toBeVisible();

    await signInAsNewAdmin(page, request, '/admin/suspension');
    await page.getByLabel('Organisation ID').fill('not an id');
    await page.getByRole('textbox', { name: 'Reason' }).fill('Checking the form.');
    await page.getByRole('button', { name: 'Suspend the organisation' }).click();
    await expect(page.getByText(/Enter the organisation's ID/)).toBeVisible();
    await page.getByLabel('Organisation ID').fill('00000000-0000-4000-8000-000000000000');
    await page.getByRole('button', { name: 'Suspend the organisation' }).click();
    await expect(page.locator('[role=alert]:not(#__next-route-announcer__)')).toBeVisible();

    await page.setViewportSize({ width: 360, height: 740 });
    await noSidewaysScroll(page);
    expect(await axe(page)).toEqual([]);
  });
});
