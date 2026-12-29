import { defineConfig } from 'vitest/config';

// Coverage is reported for the shared package too (NFR-MNT-01; tooling/coverage-report/by-module.mjs).
export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
      reporter: ['text-summary', 'json-summary'],
    },
  },
});
