import { type Browser, type BrowserContext, test as base, expect } from '@playwright/test';

// Every spec imports test from here (Sprint 5 task 3): a browser context, whether the test's own or one it
// opens for a second person, reports content security policy violations, and a test that caused one fails.
// Chromium reports a blocked script, style, image or request as a console error naming the policy.
const watched = new WeakSet<BrowserContext>();
let violations: string[] = [];

const watch = (context: BrowserContext) => {
  if (watched.has(context)) return;
  watched.add(context);
  context.on('console', (message) => {
    if (message.type() === 'error' && /Content Security Policy/i.test(message.text())) violations.push(message.text());
  });
  context.on('weberror', (error) => {
    if (/Content Security Policy/i.test(error.error().message)) violations.push(error.error().message);
  });
};

export const test = base.extend<{ cspViolations: void }, { watchContexts: void }>({
  watchContexts: [
    async ({ browser }: { browser: Browser }, provide: () => Promise<void>) => {
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async (...args) => {
        const context = await newContext(...args);
        watch(context);
        return context;
      };
      await provide();
    },
    { scope: 'worker', auto: true },
  ],
  context: async ({ context }, provide) => {
    watch(context);
    await provide(context);
  },
  cspViolations: [
    // Playwright needs the object pattern even when the fixture uses no other fixture.
    // eslint-disable-next-line no-empty-pattern
    async ({}, provide) => {
      violations = [];
      await provide();
      expect(violations, 'content security policy violations').toEqual([]);
    },
    { auto: true },
  ],
});

// For the one test that causes a violation on purpose: returns what was reported and clears it.
export const takeViolations = (): string[] => {
  const seen = violations;
  violations = [];
  return seen;
};

export { expect };
