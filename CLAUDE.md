# Mercado Atlas

Asset-light, Kigali-first marketplace with three sides over one catalog, one stock count, one identity/trust system and one ledger:
B2C (shoppers), B2B (wholesale buyers and sellers), B2E (enterprises running RFQ reverse auctions).
Sellers own their stock; the platform never owns goods. Payments are MTN MoMo (RWF). Compliance: Rwanda DPPL.

## Source of truth
The six documents in `docs/SOURCES.md` define what to build. Read the relevant one before changing behaviour.
Requirement IDs (FR-PLT-nn, FR-B2C-nn, FR-B2B-nn, FR-SEL-nn, FR-B2E-nn, FR-INT-nn, FR-DAT-nn, NFR-xxx-nn) come from the SRS.
Test case IDs (TC-<area>-nn, SC-PAY/AUC/STK-nn) come from the Test Plan. Reference both in commits and PRs.

## Stack (Architecture ADR-01, to be confirmed in Sprint 1 as decision D1)
- One TypeScript web app (Next.js, React, Tailwind) with route groups: shop, business, enterprise, console, admin
- Node.js + TypeScript API, modular monolith (NestJS-style modules); nine domain modules
- PostgreSQL (schemas: identity, catalog, orders, payments, rfq, platform), Redis, object storage
- Search: PostgreSQL full-text + trigram at launch
- Modules talk through in-process interfaces and published events, never through each other's tables

## Non-negotiable rules
- Money in integer RWF; every money movement is a balanced ledger entry; ledger tables are append-only
- An order becomes Paid only after the MoMo callback AND a status query agree; use an idempotency key per request
- Stock reservations last 10 minutes; order status, bids and reservations are guarded in the database, do not bypass
- Auctions: supplier identity hidden until award; anti-sniping (last 2 min extends by 2 min, cap 30 min, end time never moves earlier)
- Unverified sellers cannot publish (verification lock); trust score decays
- Role checks in the API on every request, plus RLS by organisation as a second line of defence: every route declares `@Public`, `@SignedIn`, `@Member` or `@Staff`, or `@PublicAuth` on auth routes only (none means 403), and runs in one transaction under the matching database role (ADR 0004)
- Privileged actions call `AuditService.record()` in the request transaction (FR-PLT-45, ADR 0005)
- Personal data handling follows DPPL; the AI assistants only see data the caller may see

## Repository layout
- `db/schema/` node-pg-migrate SQL migrations in load order (01-06 the published schema, 07 RLS, 08 idempotency keys, 09 recomputable audit hashes, 10 accounts: 18+ consent purpose and MFA factors, 11 a changed phone loses its verification, 12 organisations: creation, invitations, roles that fit the organisation, owner-only member changes, 13 verification: case state machine, document check state, suspension of organisations and people, 14 the verification lock on publishing for every role, 15 the product owner's decisions: no officer decides their own organisation's case, a suspended seller's listings are hidden, bids from verified sellers only, 16 the audit log cannot be truncated, 17 catalogue: required-attribute shape, a category tree without loops changed by admins only, the submit rule (required attributes and a price per channel), unit costs only the seller sees, product images up to the configured number, 18 staff review of a product: a seller's product starts as a draft and only an admin outside the seller lists it or sends it back with a note); `db/tests/` schema, RLS and migration checks on PGlite
- `docs/` pointers and the sprint backlogs (`SPRINT-1.md` to `SPRINT-5.md`); `docs/security/ASVS-L2.md` the ASVS 5.0 level 2 checklist (NFR-SEC-04, TC-NFR-SEC-04): every control Met, Not applicable or Gap, with evidence; `docs/api/endpoints.json` the spec's endpoint catalogue and `docs/api/additions.json` routes added by decisions and `docs/api/verified-only.json` the routes the verification lock closes, all read by the route matrix test (TC-PLT-04); `docs/api/audit-inventory.json` what each route that changes something, and each staff route, writes to the audit log, read by the audit inventory test (TC-PLT-45)
- `infra/` OpenTofu: `bootstrap` (state bucket), `modules/environment` (network, PostgreSQL, Redis, S3, secrets, ECR, ECS Fargate cluster), `staging` root in af-south-1 placeholder; see `infra/README.md`
- `compose.yaml` and `infra/local/` the local environment (API login role `mercado_api` owns nothing; `db/setup-local.mjs` migrates, grants and seeds)
- `tooling/lint` the shared ESLint config (pins TypeScript 6.0 for typescript-eslint only); `.github/workflows/ci.yml` CI
- `apps/web` (Next.js, route groups per side; `/` the landing page, `/start` step 1 of sign-up (account type), `/get-verified` where an unverified owner lands after sign-in and runs their verification case; `(account)` the signed-in person's own pages: `/account` home (organisations, invitations), `/account/profile` (details, phone check, privacy choices), `/account/security` (authenticator app, sign out everywhere), `/account/team` an organisation's members and invitations; the side homes (`/shop`, `/business`, `/enterprise`) are placeholders with the signed-in header; `(console)` the Business Console: `/console` the seller dashboard, `/console/products` the products by status, `/console/products/new` and `/console/products/{id}` the editor (variants, prices, stock, unit cost, photos, send for review), `/console/stock` stock levels and stock you own; `(admin)` the back office: `/admin/verification` the officer's queue, case and decision, `/admin/suspension` suspend and restore, `/admin/audit` the audit log search and tamper check, `/admin/categories` the category tree and required details, `/admin/products` product review (list or send back with a note); `(auth)` sign-up step 2, phone check, sign-in and reset screens; `components/ui` the design components; `components/site` the headers and the signed-in shell; `lib/account-types.ts` the four account types and their documents; `lib/privacy-notice.ts` the notice text and version; `lib/verification.ts` the case types, required items and document upload; `lib/categories.ts` the category tree and required-attribute types; `lib/console.ts` the console's types, RWF and Kigali time formatting and the photo upload; `e2e/` Playwright tests), `apps/api` (NestJS core API; `src/common` conventions, `src/db` per-request transaction, `src/audit` audit log, `src/sessions` Redis sessions and CSRF, `src/auth` auth routes, one-time codes and password lockout, `src/mfa` authenticator-app second factor and recovery codes, `src/me` profile and consents, `src/organisations` organisations, members and invitations, `src/documents` KYB uploads and product photo checks, checks (ClamAV, image re-encoding), envelope encryption and the officer's view, plus field-level encryption of ID and TIN numbers and the background checker, `src/verification` the owner's verification cases and the officer's queue and decisions, `src/suspension` suspend and restore of organisations and people, `src/catalog` the category tree (public read, admin changes) and the seller's products and variants (draft, price per channel, opening stock, unit cost, photos through the upload checks, submit for review), staff review of products for admins (`/staff/products`), the public photo route, and stock levels with the value of seller-owned stock, `src/orders` the Orders module's read interface for a seller's orders, `src/reporting` the seller dashboard, `src/tenant-isolation.test.ts` the tenant-isolation suite (TC-NFR-SEC-02: every route that reaches an organisation, called with another tenant's identifiers and a changed `X-Organisation-Id`), `src/rate-limit` per-IP and per-session buckets, `src/messages` SMS and email sender, dev only until the gateway is chosen), `packages/shared` (money, ids, time, Rwandan mobile numbers, password length)
- `docs/adr/` decisions: 0001 stack (D1 accepted), 0002 tooling (pnpm + Turborepo, node-pg-migrate, OpenTofu, AWS af-south-1 placeholder), 0003 row-level security (roles app_user, app_public, app_service), 0004 API conventions (problem+json, cursors, request IDs, Idempotency-Key, fail-closed access rules), 0005 audit log (recomputable hash chain; `AuditService.record()` for privileged actions), 0006 staging infrastructure (ECS Fargate, foundation only, CI validates without an AWS account), 0007 accounts and sign-in (password plus OTP, organisation at sign-up, 18+ declaration, TOTP; backlog in `docs/SPRINT-2.md`), 0008 verification (levels, suspension of organisations and people, application-level document encryption; backlog in `docs/SPRINT-3.md`), 0009 catalogue and console (unit cost, dashboard on seeded orders, images, category administration; backlog in `docs/SPRINT-4.md`), 0010 shared demo database (proposed: Supabase, Frankfurt, synthetic data only; not the Architecture's ADR-10, which D3 decides)

## Commands
- Install: `pnpm install` (pnpm workspaces; Node 22+)
- Everything: `pnpm lint && pnpm turbo run build typecheck test`
- Lint: `pnpm lint` (zero warnings allowed); dependency scan: `pnpm audit`
- CI (GitHub Actions) on every PR and on main: lint, build, typecheck, tests, `pnpm db:check`, local environment with end-to-end tests, OpenTofu checks, `pnpm audit --audit-level high`, gitleaks
- Schema checks: `pnpm db:check` (177 schema checks, 163 RLS checks, node-pg-migrate run on PGlite, bundle up to date, 33 seed checks)
- End-to-end: with the local environment up, the API on 3001 and the web app on 3000, `WEB_URL=http://localhost:3000 API_LOG=<api log> pnpm --filter @mercado-atlas/web e2e` (see `apps/web/e2e/README.md`)
- Local environment: `cp .env.example .env && pnpm local:up && pnpm local:setup` (docker compose: PostgreSQL 17, Redis, SeaweedFS for S3, ClamAV; see `infra/local/README.md`); `pnpm local:reset` starts empty
- Infrastructure checks: `tofu fmt -check -recursive infra`, `tofu validate` per root, `tofu -chdir=infra/modules/environment test` (mocked AWS)
- Shared demo database: `docs/SHARED-DATABASE.md` (Supabase project `mercado-atlas`, migrations 01-17 applied, synthetic data only; never real personal data before D3)
- Try it by hand: `docs/TRY-IT-LOCALLY.md`; with the API running, `pnpm local:demo-accounts` makes one sign-in account per role (local only)
- Demo data: `DATABASE_URL=... pnpm db:seed` on a freshly migrated database (Kigali world from `db/seed/world.mjs`, synthetic, same every run; sample orders marked `DEMO-` for the seller dashboard, no payments)
- New migration: next numbered file in `db/schema/`, enable RLS and add policies for any new table (ADR 0003), then `pnpm --filter @mercado-atlas/db bundle`
- TypeScript is 7.x: `@types/*` load only when named in `types` (set to node in `tsconfig.base.json`)

## Working style
- Small PRs tied to a requirement ID and a test case
- Definition of done is in the Project Plan section 8
- Where a document is silent or contradicts another, stop and ask; do not invent behaviour. Open decisions are D1 to D12 in Project Plan section 6
