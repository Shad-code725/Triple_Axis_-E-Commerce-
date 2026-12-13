import { defineConfig, devices } from '@playwright/test';

// End-to-end runs against a running web app and API on the local environment (CI job "Local environment";
// e2e/README.md). WEB_URL is the web app; API_LOG is the API's output, where the development message sender
// writes the codes it would have sent; MIGRATION_DATABASE_URL lets a test grant the admin role.
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: process.env.CI === undefined ? 'list' : [['list'], ['github']],
  use: {
    baseURL: process.env.WEB_URL ?? 'http://localhost:3000',
    trace: 'off',
    ...devices['Desktop Chrome'],
  },
});
