import { expect, takeViolations, test } from './fixtures';

// Sprint 5 task 3 (Architecture security table; ASVS V3.4.1 to V3.4.6, V14.3.2; docs/security/ASVS-L2.md).
// The headers on pages and on API answers, and proof that the policy blocks a script without the nonce and
// that the run's violation watch (e2e/fixtures.ts) sees it.
const PAGES = ['/', '/start', '/sign-in', '/sign-up', '/account', '/console', '/admin/products', '/privacy'];

test.describe('security headers (Sprint 5 task 3)', () => {
  test('every page has a nonce-based policy and the fixed headers', async ({ request }) => {
    const nonces = new Set<string>();
    for (const path of PAGES) {
      const res = await request.get(path, { maxRedirects: 0 });
      const h = res.headers();
      const csp = h['content-security-policy'] ?? '';
      expect(csp, path).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]{24}' 'strict-dynamic'(;|$)/);
      for (const directive of ["object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'"]) expect(csp, path).toContain(directive);
      expect(csp, path).not.toContain('unsafe-eval');
      nonces.add(/'nonce-([^']+)'/.exec(csp)?.[1] ?? '');
      expect(h['strict-transport-security'], path).toBe('max-age=31536000; includeSubDomains');
      expect(h['x-content-type-options'], path).toBe('nosniff');
      expect(h['referrer-policy'], path).toBe('same-origin');
      expect(h['x-frame-options'], path).toBe('DENY');
      expect(h['permissions-policy'], path).toContain('camera=()');
      expect(h['cache-control'], path).toContain('no-store');
      expect(h['x-powered-by'], path).toBeUndefined();
    }
    expect(nonces.size, 'a fresh nonce per page').toBe(PAGES.length);
  });

  test('API answers carry their own headers', async ({ request }) => {
    for (const path of ['/api/v1/catalog/categories', '/api/v1/me', '/api/v1/no-such-route']) {
      const h = (await request.get(path)).headers();
      expect(h['content-security-policy'], path).toBe("default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      expect(h['cache-control'], path).toBe('no-store');
      expect(h['x-content-type-options'], path).toBe('nosniff');
      expect(h['referrer-policy'], path).toBe('no-referrer');
      expect(h['x-powered-by'], path).toBeUndefined();
    }
  });

  // Injected markup with inline code, the usual cross-site scripting payload, is blocked. ('strict-dynamic'
  // lets scripts that the page's own trusted code adds run, which Next.js needs to load its chunks.)
  test('injected inline code does not run, and the run notices', async ({ page }) => {
    await page.goto('/sign-in');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    takeViolations();
    const ran = await page.evaluate(async () => {
      const box = document.createElement('div');
      box.innerHTML = '<img src="/no-such-image.png" onerror="window.__injected = true">';
      document.body.appendChild(box);
      await new Promise((r) => setTimeout(r, 500));
      return (window as unknown as { __injected?: boolean }).__injected === true;
    });
    expect(ran).toBe(false);
    await expect.poll(() => takeViolations().length).toBeGreaterThan(0);
  });
});
