import { defineConfig } from 'vitest/config';

// Suites that start PGlite load all migrations in beforeAll, which takes well over 10 s on a slow
// laptop when two suites start at once.
export default defineConfig({
  test: {
    hookTimeout: 120_000,
    testTimeout: 30_000,
    // Coverage by module (NFR-MNT-01; tooling/coverage-report/by-module.mjs). Only with --coverage (pnpm test:coverage).
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/testing/**', 'src/main.ts'],
      reporter: ['text-summary', 'json-summary'],
    },
  },
});
