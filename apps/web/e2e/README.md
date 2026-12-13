# End-to-end tests

Playwright tests that drive the sign-up, phone check, sign-in and reset screens in Chromium against a running API and web app (Sprint 2 task 8, ADR 0007 "Web screens").

| Test | Covers |
|---|---|
| sign-up | the privacy notice and its version (NFR-CMP-02), the consent rows written (NFR-CMP-01), marketing only when ticked (NFR-CMP-10), only the fields each account type needs (NFR-CMP-04), phone check (FR-PLT-02) |
| sign-in | wrong password, `next` limited to this site, the authenticator and recovery-code steps, an admin's first authenticator (NFR-SEC-03, TC-NFR-SEC-03) |
| password reset | a code by SMS sets a new password and the old one stops working (FR-PLT-03) |
| 360 px layout | no sideways scroll and controls at least 44 px tall on every screen (TC-INT-01) |

## Running

1. Start the local environment: `cp .env.example .env && pnpm local:up && pnpm local:setup`.
2. Build and start the API with a higher auth limit (every test signs up from one address) and its output in a file, which is where the development sender writes the codes:
   `pnpm --filter @mercado-atlas/shared --filter @mercado-atlas/api build`
   `NO_COLOR=1 RATE_LIMIT_AUTH_PER_MINUTE=1000 pnpm --filter @mercado-atlas/api start > /tmp/api.log 2>&1 &`
3. Build and start the web app: `pnpm --filter @mercado-atlas/web build`, then `API_URL=http://localhost:3001 pnpm --filter @mercado-atlas/web exec next start -p 3000 &`.
4. Run: `WEB_URL=http://localhost:3000 API_LOG=/tmp/api.log pnpm --filter @mercado-atlas/web e2e`.

The admin test grants the role directly in the database with `MIGRATION_DATABASE_URL` (default: the local owner role). If Chromium is missing, run `pnpm --filter @mercado-atlas/web exec playwright install chromium`.
