# Sprint 5 (Release R1, hardening and the R1 gate)

From Project Plan 4.1: tenant-isolation suite, secrets scan, audit-chain check, ASVS level 2 checklist, defect fixes. Counsel decides the fund-holding model (D2) and the hosting region (D3).
Requirements: NFR-SEC-02, NFR-SEC-04.
Closes with: the R1 gate (Test Plan 4.2), on top of the criteria common to every gate (Test Plan 4.1).
Sources: Test Plan 4.1 and 4.2 (gate criteria), 5 (TC-INT-13, TC-NFR-SEC-01 to 06, TC-NFR-MNT-01); SRS 9 (NFR-SEC-02, NFR-SEC-04, NFR-SEC-05, NFR-MNT-01); Architecture security table (schema validation, CSRF, strict content security policy, scanning, ASVS level 2 per release); DB spec 11 (`GET /staff/products`, `POST /staff/products/{id}/decision`).

No new features: the sprint finishes and proves R1. The one exception is task 1, decided below, because the gate's exit asks for a published listing.

## Engineering tasks
1. **Staff review of a product, so a listing can go live (R1 gate exit; FR-PLT-14).**
   - `GET /staff/products`: products waiting for review, oldest first, with the seller's organisation and verification level.
   - `POST /staff/products/{id}/decision`: approve (Waiting for review → Listed) or send back with a note (→ Sent back); the note is required when sending back and is shown to the seller in the editor. Audited in the request transaction (FR-PLT-45).
   - Only a product waiting for review can be decided; a product of a seller that is not verified, or is suspended, cannot be approved.
   - Screen `/admin/products`: the queue, the product with its variants, prices and photos, and the decision. The console editor shows the note on a product sent back.
   - End-to-end test of the gate's exit: a seller registers, passes verification, sends a product with Kigali demo data and RWF prices for review, staff approve it, and it is listed.
   - Not in this task (Sprint 6, FR-PLT-19): flagging, prohibited-item rules, holding listings automatically, pausing and reactivating.
   - Built: migration 18 (`db/schema/18_product_review.sql`): `reviewed_by` and `reviewed_at` on products, and a trigger that holds for the API's roles. A product starts as a draft; only staff (`app_service`) move it out of review, decided by an admin outside the seller's organisation; a send-back needs a note; nothing else lists a product, sends it back or changes the note, reviewer or time. This closes the gap ADR 0009 noted: a verified seller's own role could set its product active. `db/tests/test_rls.cjs` gains 15 checks (149 to 163), which fail without migration 18.
   - Built: `GET /staff/products` and `POST /staff/products/{id}/decision` (`apps/api/src/catalog/staff-products.*`, admins), and `GET /staff/products/{id}/images/{imageId}` so the reviewer sees photos before they are public (added to `docs/api/additions.json`). `staff-products.test.ts` (7 tests: the queue oldest first with paging and no unit costs; the reviewer's photo, not public until listed; admins only; an admin who belongs to the seller refused and the refusal audited; a send-back needs a note, the seller sees it, edits and sends again, which clears it; approval lists the product, makes its photo public and is audited, and a second decision is a conflict; a suspended seller's product is never listed but can be sent back). The route matrix maps the spec's bare "Staff" to admins; the audit inventory lists the three routes. `verification-lock.test.ts` now expects the database's review rule once the lock lifts, instead of a seller listing its own product.
   - Built: `/admin/products` (the queue, then the product with its details, variants with RWF prices, photos and the decision), linked from the back office and its header. The console's message after sending now says the status shows in the console, since notifications come in Sprint 9. `e2e/review.spec.ts` (2 tests at 360 px with the axe scan): a verified seller in Nyamirambo sends a kitenge priced 12,000 RWF with a photo; an admin in another browser sends it back with a note; the seller changes it and sends it again; the admin lists it; the photo turns public; both decisions are in the audit log; and the screen is for admins only.
2. **ASVS level 2 checklist (NFR-SEC-04; TC-NFR-SEC-04).**
   - `docs/security/ASVS-L2.md`: every level 2 control, each marked Met (with the file, test or CI job that shows it), Not applicable (with the reason) or Gap (with the task that closes it, or the release it is deferred to and who signed).
   - Gaps found here become tasks in this sprint when they are Critical or High (Test Plan 9); others are logged with a severity.
   - Built: `docs/security/ASVS-L2.md`, against ASVS 5.0.0 as OWASP publishes it (the CSV in github.com/OWASP/ASVS; the checklist cites identifiers, not the wording). 253 level 1 and 2 controls: first 121 Met, 78 Not applicable, 54 Gap. No gap is Critical or High under Test Plan 9.1. 21 gaps close in tasks 3 and 6 or in staging; the other 33 form eleven gaps (G1 to G11), six Medium and five Low, each waiting for the product owner's decision or a signed deferral.
   - G2 fixed at the product owner's request (28 December 2026): scrypt raised to N=2^15, r=8, p=3, with older hashes replaced at the next sign-in, and recovery codes stored with scrypt and a random salt. Now 123 Met and 52 Gap; ten gaps stay open. G6 (a second factor for everyone) differs from NFR-SEC-03, which we follow until the product owner decides.
3. **Security headers (Architecture security table; ASVS).**
   - A strict content security policy on the web app (no inline script without a nonce), plus HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy` and frame blocking; the API's JSON answers get the same non-HTML headers.
   - From the ASVS checklist: `Cache-Control: no-store` on signed-in API answers and pages (V14.2.2, V14.3.2), a `Content-Disposition` file name on product photos (V5.4.1), and no `X-Powered-By` from the API or the web app.
   - Built: `apps/web/proxy.ts` gives every page a policy with a fresh nonce (`script-src 'self' 'nonce-…' 'strict-dynamic'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'`; `connect-src` adds the upload origin, `UPLOAD_ORIGIN`, local SeaweedFS by default), so every page now renders on request (`app/layout.tsx`). Style attributes stay allowed (`style-src-attr`), as React style props use them. `next.config.ts` adds HSTS (one year, subdomains), `nosniff`, `Referrer-Policy: same-origin`, `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy` and `Permissions-Policy` (no camera, microphone, location, payment or USB), and drops `X-Powered-By`.
   - Built: the API sets HSTS, `nosniff`, `Referrer-Policy: no-referrer`, `default-src 'none'; frame-ancestors 'none'`, `Cross-Origin-Resource-Policy: same-origin` and `Cache-Control: no-store` on every answer, errors included (`common/security-headers.middleware.ts`); file routes keep their own type, cache and sandbox, and photos get a file name. `common/security-headers.test.ts`; `e2e/headers.spec.ts` (pages and API answers, a fresh nonce per page, injected inline code blocked); `e2e/fixtures.ts` makes every e2e test fail on a reported violation, in every browser context it opens. 66 e2e tests pass with no violation. The checklist is now 131 Met and 44 Gap.
   - 'strict-dynamic' lets a script added by the page's own trusted code run (Next.js loads its chunks that way); injected markup with inline code is blocked. Staging must set `UPLOAD_ORIGIN` to the quarantine bucket's origin (listed under "Blocked").
   - Checked by an e2e test that reads the headers, and with no CSP violations reported during the e2e run.
4. **Coverage by module (NFR-MNT-01; TC-NFR-MNT-01).**
   - Vitest coverage for the API and the shared package, reported per domain module in CI, failing under 70% on any domain module. Payments and ledger (90%) start in Sprint 8.
   - That a failing test blocks the merge is a GitHub branch-protection setting on `main`, which the repository owner turns on; the gate report records whether it is on.
   - Built: `pnpm test:coverage` in the API and the shared package (Vitest with `@vitest/coverage-v8`), run by CI's test step instead of `test`, so the tests run once. `tooling/coverage-report/by-module.mjs` adds the files up per Architecture module (section 3: Identity and trust is auth, mfa, me, organisations, documents, verification, suspension and sessions; Catalog and stock is catalog; Notifications is messages; Admin and audit is audit), prints the table to the job summary and fails under 70% (90% for payments and ledger once built). Shared plumbing and the shared package are reported, not gated, as they are not domain modules; a file in no module fails the run.
   - Gated on lines, statements and functions; branches are reported, as the SRS does not name the measure and an unreachable fallback counts as a missed branch (Orders is at 50% of its two branches for that reason). The product owner can ask for branches to be gated as well.
   - On 28 December 2026: Identity and trust 94.9% of lines, Catalog and stock 95.5%, Orders 100%, Notifications 100%, Admin and audit 98.2%, Reporting 100%; the shared package 97.8%. These are the API's tests, most of which run routes against a real database (PGlite), not unit tests in isolation.
5. **The served OpenAPI document (FR-INT-13; TC-INT-13).**
   - `GET /openapi.json`, built from the routes as they are registered, with their access rule, parameters and problem answers.
   - A contract test validates the document and fails when a route and the document differ; it checks against the route matrix and `docs/api/endpoints.json`.
   - Built: `GET /api/v1/openapi.json` (Public, as DB spec 11 lists it), OpenAPI 3.1 generated at start from the routes as registered (`apps/api/src/openapi`): 65 operations, each with its access rule (`x-access`, and the session cookie it needs), path parameters, the list query (`limit`, `cursor`, filters, sort), named query parameters, the request body from the route's zod schema (34 routes), the headers the conventions require (`X-Organisation-Id`, `X-CSRF-Token`, `If-Match` on PATCH and PUT, `Idempotency-Key`) and the problem answers that follow, with the problem schema and every error code. `/healthz` and `/readyz` are listed outside the version prefix. List routes now declare their query with `@ListParams(spec)` instead of parsing it in the handler, so the document can see it; behaviour is unchanged.
   - Built: `openapi.test.ts` (TC-INT-13): the served document validates as OpenAPI 3.1 (`@apidevtools/swagger-parser`); it holds exactly the routes the app serves, with the access rule each declares; every route is in `endpoints.json` or `additions.json`; and it equals the committed copy `docs/api/openapi.json`, so a route added, removed or changed without `pnpm --filter @mercado-atlas/api openapi` fails the build and the change shows in review. Route discovery moved from `testing/app-routes.ts` to `src/openapi/routes.ts`, shared with the route matrix.
   - Not yet: success response bodies. DB spec 10 also says the build fails if "a response breaks its schema", but the routes return TypeScript types, not schemas, so the document says only "Success." for them. Describing them means a zod schema per answer (65 routes) checked in the tests; this waits for the product owner's decision on when.
6. **Container images and their scan (NFR-SEC-04; TC-NFR-SEC-04).**
   - Dockerfiles for the API and the web app (non-root user, no secrets in layers, no `.git` or test code in the image: V13.4.1, V15.2.3), as ECS Fargate needs (ADR 0006).
   - A software bill of materials for each image, kept with the CI run (V15.1.2).
   - CI builds both images and scans them; a critical or high finding fails the build, as `pnpm audit` already does for dependencies.
7. **Dynamic scan, local stand-in (TC-NFR-SEC-04).**
   - An OWASP ZAP baseline scan against the local environment in CI (web app and API), failing on a high finding. The scan of staging waits for staging (below).
8. **Secrets at start-up (NFR-SEC-05; TC-NFR-SEC-05).**
   - The API refuses to start when a required secret is missing (database, Redis, the document-encryption key, session secret) and says which, without printing values; a test starts it without each one.
   - The secret scan of the repository and its full history already runs in CI (gitleaks, every commit); the gate report links its last clean run.
9. **Database functions with a fixed search path (ASVS; defect fix).**
   - Migration 19 sets `search_path` on the 14 functions the Supabase security advisor names (`function_search_path_mutable`), with a schema check that every function in our schemas has one.
10. **Regression and the gate report.**
    - The full suite (unit, API, schema and RLS checks, e2e at 360 px with axe, tenant isolation, audit chain) runs green on `main`.
    - `docs/R1-GATE.md`: each criterion of Test Plan 4.1 and the R1 row of 4.2 with its evidence (test, CI run or document), or what blocks it and who owns it; open defects by severity.

## Blocked until there is an AWS account (ADR 0006)
These stay open in the gate report, as decided below:
- Staging deploys from the infrastructure code, and the deploy and rollback rehearsal with the production scripts (Test Plan 4.1).
- TLS 1.2 or higher on every public host, and encryption at rest shown in the storage settings (TC-NFR-SEC-01). The application-level encryption of ID documents is already tested.
- The ZAP scan of staging (TC-NFR-SEC-04), and the application starting with its secrets from the secret store (TC-NFR-SEC-05).
- The web app's `UPLOAD_ORIGIN` set to the quarantine bucket's origin, so the content security policy lets the browser upload there (task 3), and HSTS shown taking effect over HTTPS.

## Outside the team (Project Plan 5)
- D2, the fund-holding model, and D3, the production hosting region: product owner and tech lead with counsel, needed by the end of this sprint. Until D3, the shared demo database holds synthetic data only (ADR 0010).

## Decided at sprint start (product owner, 28 December 2026)
- The R1 gate asks for a published listing: Sprint 5 adds only staff approve and send back (task 1); the rest of moderation stays in Sprint 6. This changes ADR 0009's "stops at sent for review" for R1 (recorded there as an amendment).
- Checks that need staging run against the local environment in CI now; the staging versions are listed as gate items blocked by the AWS account.

## Proposed by engineering, confirmed by the product owner, 28 December 2026
- Admins decide products (the staff roles are verification officer, support agent and admin; the spec says only "Staff").
- The checklist follows ASVS 5.0, the current release, rather than 4.0.3.
