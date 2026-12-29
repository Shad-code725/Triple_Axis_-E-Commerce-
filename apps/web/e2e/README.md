# End-to-end tests

Playwright tests that drive the landing page, the two-step sign-up, the phone check, sign-in, reset and verification screens in Chromium against a running API and web app (Sprint 2 task 8, ADR 0007 "Web screens").

| Test | Covers |
|---|---|
| sign-up | the privacy notice and its version (NFR-CMP-02), the consent rows written (NFR-CMP-01), marketing only when ticked (NFR-CMP-10), only the fields each account type needs (NFR-CMP-04), phone check (FR-PLT-02) |
| sign-in | wrong password, `next` limited to this site, the authenticator and recovery-code steps, an admin's first authenticator (NFR-SEC-03, TC-NFR-SEC-03) |
| password reset | a code by SMS sets a new password and the old one stops working (FR-PLT-03) |
| landing and two-step sign-up | `/` leads to the account choice, a choice is required, step 2 carries the type and can change it, sign-up without a known type returns to step 1 (FR-PLT-01) |
| verification page | after sign-in an unverified seller, enterprise or business buyer owner lands on `/get-verified` with the documents for its type and **Start verification**; a shopper goes to `/shop`; signed out, it asks for sign-in and returns (FR-PLT-08, ADR 0008) |
| verification case | the owner starts a check, sends files and sees each checked or refused with the reason, saves the shop location; a case goes from a request for more information to approval, then the organisation is suspended and restored and a person suspended and restored, each in the audit log; a rejected owner sees the reason and starts again (FR-PLT-07, FR-PLT-08, FR-PLT-44; TC-PLT-07, TC-PLT-08, TC-PLT-44) |
| verification queue | cases due soonest first with time waited and left, the late one flagged; officers only (FR-PLT-43, TC-PLT-43) |
| account | the signed-in home with each organisation's status, sign out; an owner invites (not an unknown contact), the person accepts, the owner changes the role and removes them, the last owner stays; profile, a new number confirmed by SMS, marketing choices; the authenticator turned on and off, sign out of all devices; the audit log's tamper check and search, admins only (FR-PLT-02, FR-PLT-04, FR-PLT-05, FR-PLT-45, NFR-SEC-03, NFR-CMP-03) |
| Business Console | a new seller's draft with a category's required detail, a variant with price, opening stock and unit cost, a photo; the verification lock with the link to `/get-verified`, then sent for review once verified and read-only after; the list by status; stock you own computed from the unit cost, without the phrase platform-held; the seeded Ikaze Hardware's dashboard against its orders in the database; a seller organisation's buyer sees only the dashboard; someone with no seller organisation is told the console is for sellers, all at 360 px (FR-PLT-14, FR-PLT-16, FR-SEL-01, FR-SEL-02, FR-INT-01; TC-SEL-01, TC-SEL-02, TC-INT-01) |
| security headers | every page has a content security policy with a fresh nonce and the fixed headers (HSTS, nosniff, referrer, framing, permissions, no-store); API answers carry their own; injected inline code is blocked. Every spec imports `test` from `fixtures.ts`, which fails a test on any reported policy violation in any browser context (Sprint 5 task 3) |
| product review | the R1 gate's exit: a verified Kigali seller sends a product priced in RWF with a photo; an admin sends it back with a note, the seller changes it and sends it again, the admin lists it; the photo turns public and both decisions are in the audit log; the screen is for admins only, at 360 px with the axe scan (Sprint 5 task 1) |
| accessibility | an axe WCAG 2.1 A and AA scan of every public screen at 1280 and 360 px, of the verification page with a case open, and of the queue, the case and the suspend screen |
| 360 px layout | no sideways scroll and controls at least 44 px tall on every screen (TC-INT-01) |

## Running

1. Start the local environment: `cp .env.example .env && pnpm local:up && pnpm local:setup`.
2. Build and start the API with a higher auth limit (every test signs up from one address) and its output in a file, which is where the development sender writes the codes:
   `pnpm --filter @mercado-atlas/shared --filter @mercado-atlas/api build`
   `NO_COLOR=1 RATE_LIMIT_AUTH_PER_MINUTE=1000 pnpm --filter @mercado-atlas/api start > /tmp/api.log 2>&1 &`
3. Build and start the web app: `pnpm --filter @mercado-atlas/web build`, then `API_URL=http://localhost:3001 pnpm --filter @mercado-atlas/web exec next start -p 3000 &`. The content security policy lets pages upload to `UPLOAD_ORIGIN`, which defaults to the local SeaweedFS (`http://127.0.0.1:8333`).
4. Run: `WEB_URL=http://localhost:3000 API_LOG=/tmp/api.log pnpm --filter @mercado-atlas/web e2e`.

The staff tests grant the admin and verification officer roles, and one backdates a case, directly in the database with `MIGRATION_DATABASE_URL` (default: the local owner role). If Chromium is missing, run `pnpm --filter @mercado-atlas/web exec playwright install chromium`.
