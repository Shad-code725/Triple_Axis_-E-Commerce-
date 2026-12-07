import { defineConfig } from 'vitest/config';

// Suites that start PGlite load all migrations in beforeAll, which takes well over 10 s on a slow
// laptop when two suites start at once.
export default defineConfig({
  test: {
    hookTimeout: 120_000,
    testTimeout: 30_000,
  },
});
