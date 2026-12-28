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
2. **ASVS level 2 checklist (NFR-SEC-04; TC-NFR-SEC-04).**
   - `docs/security/ASVS-L2.md`: every level 2 control, each marked Met (with the file, test or CI job that shows it), Not applicable (with the reason) or Gap (with the task that closes it, or the release it is deferred to and who signed).
   - Gaps found here become tasks in this sprint when they are Critical or High (Test Plan 9); others are logged with a severity.
3. **Security headers (Architecture security table; ASVS).**
   - A strict content security policy on the web app (no inline script without a nonce), plus HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy` and frame blocking; the API's JSON answers get the same non-HTML headers.
   - Checked by an e2e test that reads the headers, and with no CSP violations reported during the e2e run.
4. **Coverage by module (NFR-MNT-01; TC-NFR-MNT-01).**
   - Vitest coverage for the API and the shared package, reported per domain module in CI, failing under 70% on any domain module. Payments and ledger (90%) start in Sprint 8.
   - That a failing test blocks the merge is a GitHub branch-protection setting on `main`, which the repository owner turns on; the gate report records whether it is on.
5. **The served OpenAPI document (FR-INT-13; TC-INT-13).**
   - `GET /openapi.json`, built from the routes as they are registered, with their access rule, parameters and problem answers.
   - A contract test validates the document and fails when a route and the document differ; it checks against the route matrix and `docs/api/endpoints.json`.
6. **Container images and their scan (NFR-SEC-04; TC-NFR-SEC-04).**
   - Dockerfiles for the API and the web app (non-root user, no secrets in layers), as ECS Fargate needs (ADR 0006).
   - CI builds both images and scans them; a critical or high finding fails the build, as `pnpm audit` already does for dependencies.
7. **Dynamic scan, local stand-in (TC-NFR-SEC-04).**
   - An OWASP ZAP baseline scan against the local environment in CI (web app and API), failing on a high finding. The scan of staging waits for staging (below).
8. **Secrets at start-up (NFR-SEC-05; TC-NFR-SEC-05).**
   - The API refuses to start when a required secret is missing (database, Redis, the document-encryption key, session secret) and says which, without printing values; a test starts it without each one.
   - The secret scan of the repository and its full history already runs in CI (gitleaks, every commit); the gate report links its last clean run.
9. **Database functions with a fixed search path (ASVS; defect fix).**
   - Migration 18 sets `search_path` on the 14 functions the Supabase security advisor names (`function_search_path_mutable`), with a schema check that every function in our schemas has one.
10. **Regression and the gate report.**
    - The full suite (unit, API, schema and RLS checks, e2e at 360 px with axe, tenant isolation, audit chain) runs green on `main`.
    - `docs/R1-GATE.md`: each criterion of Test Plan 4.1 and the R1 row of 4.2 with its evidence (test, CI run or document), or what blocks it and who owns it; open defects by severity.

## Blocked until there is an AWS account (ADR 0006)
These stay open in the gate report, as decided below:
- Staging deploys from the infrastructure code, and the deploy and rollback rehearsal with the production scripts (Test Plan 4.1).
- TLS 1.2 or higher on every public host, and encryption at rest shown in the storage settings (TC-NFR-SEC-01). The application-level encryption of ID documents is already tested.
- The ZAP scan of staging (TC-NFR-SEC-04), and the application starting with its secrets from the secret store (TC-NFR-SEC-05).

## Outside the team (Project Plan 5)
- D2, the fund-holding model, and D3, the production hosting region: product owner and tech lead with counsel, needed by the end of this sprint. Until D3, the shared demo database holds synthetic data only (ADR 0010).

## Decided at sprint start (product owner, 28 December 2026)
- The R1 gate asks for a published listing: Sprint 5 adds only staff approve and send back (task 1); the rest of moderation stays in Sprint 6. This changes ADR 0009's "stops at sent for review" for R1.
- Checks that need staging run against the local environment in CI now; the staging versions are listed as gate items blocked by the AWS account.

## Proposed, to confirm
- Admins decide products (the staff roles are verification officer, support agent and admin; the spec says only "Staff").
- The checklist follows ASVS 5.0, the current release, rather than 4.0.3.
