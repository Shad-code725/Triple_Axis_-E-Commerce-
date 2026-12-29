import { expect, test } from './fixtures';

// Sprint 5 task 7 (ZAP baseline, rule 10024 "Sensitive Information in URL"; ASVS V14.2.1). Before the page's
// script runs, or without it, a form falls back to the browser's own submission. Every form says
// method="post", so what was typed (a password, a code, a phone number) goes in the body and never in the
// address, where history, logs and the Referer header would keep it.
const PAGES = ['/sign-in', '/sign-up', '/reset-password', '/start'];
const TYPED = 'typed-value-7';

test.describe('forms without JavaScript (Sprint 5 task 7)', () => {
  test.use({ javaScriptEnabled: false });

  for (const path of PAGES) {
    test(`${path} never puts what was typed in the address`, async ({ page }) => {
      await page.goto(path);
      const form = page.locator('form').first();
      await expect(form).toHaveAttribute('method', 'post');
      for (const input of await form.locator('input:not([type=radio]):not([type=checkbox]):not([type=hidden])').all()) await input.fill(TYPED);
      const radio = form.locator('input[type=radio]').first();
      if ((await radio.count()) > 0) await radio.check();
      const sent = page.waitForRequest((r) => r.isNavigationRequest() && r.frame() === page.mainFrame());
      await form.locator('button[type=submit], button:not([type])').first().click();
      const request = await sent;
      expect(request.method()).toBe('POST');
      expect(request.url()).not.toContain('?');
      expect(request.url()).not.toContain(TYPED);
    });
  }
});
