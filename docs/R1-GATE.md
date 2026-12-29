# R1 Foundation: gate report

- Gate: Test Plan section 4 (4.1, criteria common to every gate, and the R1 row of 4.2), with the R1 test cases of section 5 and the release-blocking rule of 9.3.
- Prepared: 29 December 2026, Sprint 5 task 10. The regression run below is of branch `sprint1/seed-bqvrfp`, the commit that adds this report.
- Status: **draft for the product owner. The gate cannot pass yet:** seven items below block it, and none can be waived (Test Plan 4.2: a Must item or a Critical or High defect cannot be waived).

## What blocks the gate

| # | Blocker | Criterion | Owner | What closes it |
|---|---|---|---|---|
| B1 | No staging environment: no AWS account (ADR 0006: foundation only) | 4.2 R1 entry ("staging running from infrastructure code"); 4.1 deploy and rollback rehearsed; TC-NFR-SEC-01 TLS scan; TC-NFR-SEC-04 dynamic scan of staging; TC-NFR-SEC-05 start from the secret store | Product owner (account), then the team | The AWS account; then the services, load balancer and deploy scripts, a deploy and a rollback rehearsed, the TLS and ZAP scans of staging |
| B2 | One open High vulnerability: CVE-2026-146838 in glibc in both image bases. Debian has no fix yet. Accepted in `.trivyignore.yaml` until 28 January 2027, for builds only | 4.1 "No open critical or high vulnerability" | Team | Debian's fix, and the base image digests bumped in both Dockerfiles. The acceptance lets CI build; it does not satisfy this criterion |
| B3 | No approved Kinyarwanda privacy notice; the English notice, terms and consent texts are drafts awaiting counsel (`apps/web/lib/privacy-notice.ts`, `auth/auth.config.ts`) | TC-NFR-CMP-02; 4.2 R1 exit "Consent and privacy notice shown at sign-up" | Counsel and the product owner; a native-speaking reviewer | The approved texts in both languages, with new version numbers |
| B4 | No field review of the sign-up forms (a document listing each personal field and its use) | TC-NFR-CMP-04 | Product owner, with whoever holds data protection | The written review. Sign-up already refuses fields it does not use (`auth/register.test.ts`, "collects only what sign-up needs"); checkout is R2 |
| B5 | Sprint 5 is not on `main`: its 11 commits are on the branch, so its new CI jobs (images, ZAP) have not run on GitHub | Sprint 5 task 10 ("runs green on `main`"); 4.1 regression | Product owner (review and merge) | A pull request, CI green on it, the merge, and CI green on `main` |
| B6 | Merges are not blocked by failing tests: branch protection on `main` is not turned on | 4.1 and TC-NFR-MNT-01 ("CI blocks merges that fail tests") | Repository admin | Branch protection on `main` with every CI job required (`.github/workflows/ci.yml`) |
| B7 | Medium and Low security gaps (ASVS G1, G3 to G11) are open without a signed deferral | 9.3 (a Medium or Low item ships only with the product owner's signed deferral, release named); TC-NFR-SEC-04 ("the checklist is completed with evidence") | Product owner | Fix, or sign each deferral with its release, in `docs/security/ASVS-L2.md` |

## Regression run (29 December 2026)

Run here as CI runs it (CI uses `pnpm turbo`; this container runs the same scripts with `pnpm -r`). The local environment was PostgreSQL 17, Redis, SeaweedFS and ClamAV from `compose.yaml`.

| Suite | Result |
|---|---|
| Lint (`pnpm lint`, zero warnings) | Pass |
| Build and typecheck, every package | Pass |
| API unit and integration tests (Vitest), with coverage | 41 files: 326 passed, 3 skipped (the object-store contract tests, which need SeaweedFS and ClamAV and run in CI's local-environment job) |
| Shared package tests, with coverage | 4 files: 15 passed |
| Schema checks (`pnpm db:check`) | 184 schema checks, 163 row-level security checks, the node-pg-migrate run on PGlite, the bundle check and 33 seed checks: all passed |
| End-to-end (Playwright, with axe and the CSP violation watch) | 74 passed |
| Dependency scan (`pnpm audit --audit-level high`) | No known vulnerabilities |
| Images (`tooling/images/check.sh`) | API and web: non-root; no `.git`, `.env`, sources or tests; no critical or high finding besides the accepted one (B2); SBOMs written |
| Dynamic scan, local stand-in (`tooling/zap/scan.sh`) | No High finding. One Medium, rule 10202 on five public forms, assessed in `docs/SPRINT-5.md` task 7 |
| Infrastructure (`tofu fmt`, `validate`, module tests) | Not run here (no OpenTofu in this container); `infra/` is unchanged since `main`'s last CI run, where the job passed |
| Secret scan (gitleaks) | `main`'s last run is clean: [CI run 52342567895](https://github.com/Shad-code725/Triple_Axis_-E-Commerce-/actions/runs/52342567895), job "Secret scan". Sprint 5's commits are scanned by CI when they reach a pull request (B5) |

Coverage by Architecture module (lines, statements, functions gated; NFR-MNT-01):

| Module | Lines | Statements | Functions | Threshold |
|---|---|---|---|---|
| Identity and trust | 94.8% | 92.1% | 94.0% | 70%: pass |
| Catalog and stock | 95.5% | 92.4% | 94.7% | 70%: pass |
| Orders | 100% | 100% | 100% | 70%: pass |
| Notifications | 100% | 93.3% | 100% | 70%: pass |
| Admin and audit | 98.2% | 90.1% | 100% | 70%: pass |
| Reporting | 100% | 97.7% | 100% | 70%: pass |
| Payments and ledger, RFQ and auction, AI gateway | not built (R2, R3) | | | 90%, 70%, 70% |

## 4.1 Criteria common to every gate

| Criterion | State | Evidence or blocker |
|---|---|---|
| Every test case for the release's Must requirements passes, and earlier releases' still pass | Not yet | 21 of 30 R1 cases pass in full and 2 pass for everything built so far; 5 are partly done and 2 are blocked (table below). R1 is the first release, so there is no earlier release to regress |
| No open defect of severity Critical or High | None recorded | No defect is open in the team's records. There is no defect tracker with the fields of 9.2, so "defects found per area" and "escapes" (9.3) cannot be reported yet. Owner: the team |
| No open critical or high vulnerability; dependency scanning clean in CI | Not met | Dependencies clean; one High in the image bases (B2) |
| Coverage of 70% on domain modules and 90% on payments and ledger; CI blocks merges that fail tests | Coverage met; blocking not yet | Table above; branch protection (B6) |
| All 78 schema checks pass; the served OpenAPI document matches the implemented routes (TC-INT-13) | Met | 184 schema checks (the spec's 78 among them); `apps/api/src/openapi/openapi.test.ts` |
| Deployment to staging and rollback rehearsed with the production scripts | Blocked | B1 |

## 4.2 The R1 row

| Part | State | Evidence or blocker |
|---|---|---|
| Entry: identity, verification, catalog, seller dashboard, admin tools and audit log built | Met | Sprints 1 to 5 (`docs/SPRINT-1.md` to `SPRINT-5.md`) |
| Entry: staging running from infrastructure code | Blocked | B1. The infrastructure code exists and validates (`infra/`, ADR 0006) |
| Exit: a seller registers, passes verification and publishes a listing on demo data with Kigali locations and RWF amounts | Met in two automated runs | `e2e/verification.spec.ts` (sign-up, documents, an officer's decision, Verified) and `e2e/review.spec.ts` (a verified Kigali seller's product in RWF, admin review, listed). The gate demonstration on the demo world (`db/seed/world.mjs`) is the product owner's to watch |
| Exit: the R1 cases pass, including tenant isolation, the verification lock, the audit chain check and the 360 px run | Those four pass; the rest as below | TC-NFR-SEC-02, TC-PLT-09, TC-PLT-45, TC-INT-01 |
| Exit: consent and privacy notice shown at sign-up | Shown, texts not approved | B3 |
| Exit: secrets scan clean | Clean on `main` | Link above; Sprint 5 commits at B5 |

## The R1 test cases (Test Plan section 5)

Status: **Pass** (every part of the case passes), **Pass for what is built** (the case defers its other parts to the feature's release), **Partial** (part is missing; the gap and owner are given), **Blocked**.

| Case | Status | Evidence | Gap and owner |
|---|---|---|---|
| TC-PLT-01 sign-up, four account types | Pass | `auth/register.test.ts`, `packages/shared/src/phone.test.ts`, `e2e/start.spec.ts`, `e2e/auth.spec.ts` | |
| TC-PLT-02 phone code | Pass | `auth/register.test.ts`, `auth/otp.test.ts` | |
| TC-PLT-03 password reset | Pass | `auth/sign-in.test.ts` | |
| TC-PLT-04 route matrix | Pass | `route-matrix.test.ts` | |
| TC-PLT-07 seller documents and the officer's decision | Pass | `verification/verification.test.ts`, `verification/staff-verification.test.ts`, `e2e/verification.spec.ts`, schema checks | |
| TC-PLT-08 one status, shown to the owner | Pass | `verification/verification.test.ts`, `e2e/verification.spec.ts` | |
| TC-PLT-09 verification lock | Pass for what is built | `verification/verification-lock.test.ts` (publishing, migration 14); bids from verified sellers only (migration 15, schema checks) | Payouts and credit terms come in R2 and RFQ publishing in R3; the case runs each check "when its feature ships" |
| TC-PLT-13 suspend and restore | Pass | `suspension/suspension.test.ts`, `e2e/verification.spec.ts` | |
| TC-PLT-14 a product with variants, images, RWF price, stock, channels | Pass | `catalog/products.test.ts`, `catalog/images.test.ts`, `e2e/console.spec.ts`, schema checks | |
| TC-PLT-16 category tree and required attributes | Pass | `catalog/categories.test.ts`, `catalog/products.test.ts`, `e2e/catalog.spec.ts` | |
| TC-PLT-43 verification queue, oldest first, timers | Pass | `verification/staff-verification.test.ts`, `e2e/verification.spec.ts` | |
| TC-PLT-45 audit rows, chain, retention | Pass | `audit/audit-inventory.test.ts`, `audit/audit.test.ts`, schema checks (no update, delete or truncate; no purge) | |
| TC-SEL-01 seller dashboard | Pass | `reporting/dashboard.seed.test.ts` (hand-computed totals), `reporting/dashboard.test.ts`, `e2e/console.spec.ts` | |
| TC-SEL-02 seller-owned stock value | Pass | `catalog/stock.test.ts`, `e2e/console.spec.ts` | |
| TC-INT-01 every screen at 360 px | Pass | `e2e/auth.spec.ts` (signed-out pages), `e2e/console.spec.ts`, and `e2e/layout.spec.ts`, added in this task: every other signed-in screen as a shopper, a seller's owner, an admin and an officer | Measured on new accounts, so long lists are not exercised |
| TC-INT-13 the OpenAPI document | Pass | `openapi/openapi.test.ts` | Success response bodies are not described yet (`docs/SPRINT-5.md`, task 5); the product owner decides when |
| TC-DAT-01 integer money with a currency | Pass | `packages/shared/src/money.test.ts`, schema checks | |
| TC-DAT-03 UTC stored, Kigali shown | Partial | `packages/shared/src/time.test.ts` (12:00 UTC is 14:00 Kigali) | No screen test shows the converted time. Team, next sprint |
| TC-DAT-04 opaque ids and short references | Pass | uuid keys throughout; schema checks: 100,000 order, RFQ and purchase-order references, all distinct and readable (added in this task) | Invoices come in R2 |
| TC-NFR-SEC-01 TLS, encryption at rest, ID documents | Partial | Documents encrypted with their own keys (`documents/intake.test.ts`); encryption at rest set in `infra/modules/environment` (database, Redis, S3 with KMS) | TLS scan and storage inspection need staging (B1) |
| TC-NFR-SEC-02 tenant isolation | Pass for what is built | `tenant-isolation.test.ts`, `db/tests/test_rls.cjs`; runs in CI on every pull request | Enterprise and bidder routes join when RFQ is built (R3) |
| TC-NFR-SEC-03 lockout, admin second factor | Pass | `auth/password-attempts.test.ts`, `auth/otp.test.ts`, `mfa/mfa.test.ts`, `e2e/auth.spec.ts` | |
| TC-NFR-SEC-04 scans and the ASVS checklist | Partial | Dependency and container scans fail on critical or high in CI (`.github/workflows/ci.yml`); `docs/security/ASVS-L2.md` (133 Met, 78 Not applicable, 42 Gap); local ZAP stand-in | B2, B5, B7; the dynamic scan of staging (B1) |
| TC-NFR-SEC-05 secrets | Partial | gitleaks clean on `main`; `secrets.startup.test.ts` (the API stops without each secret and prints none) | Starting from the secret store needs staging (B1) |
| TC-NFR-SEC-06 audit rows and the chain check | Pass | `audit/audit.test.ts`, schema checks | |
| TC-NFR-MNT-01 coverage by module; failing tests block merges | Partial | `tooling/coverage-report/by-module.mjs` in CI, table above | B6 |
| TC-NFR-CMP-01 consent with version and time; marketing separate and revocable | Pass | `auth/register.test.ts`, `me/me.test.ts` | Consent texts are drafts (B3) |
| TC-NFR-CMP-02 privacy notice in English and Kinyarwanda | Blocked | English draft shown at sign-up (`e2e/auth.spec.ts`) | B3 |
| TC-NFR-CMP-04 field review | Blocked | | B4 |
| TC-NFR-CMP-10 18+ at sign-up | Pass | `auth/register.test.ts` (the 18+ declaration, ADR 0007; a refused sign-up writes nothing) | |

## Open defects and findings by severity

| Severity (Test Plan 9.1) | Open | Items |
|---|---|---|
| Critical | 0 | |
| High | 1 vulnerability | CVE-2026-146838 (B2) |
| Medium | 5 security gaps, 1 scan finding | ASVS G1, G3, G4, G5, G6; ZAP rule 10202 (not exploitable: a form sent without its script reaches only the page, and every change needs the session's CSRF token; to accept in writing) |
| Low | 5 security gaps | ASVS G7 to G11 |

Fixed in Sprint 5, each with a test that fails without the fix: gap G2 (password and recovery-code hashing); every form posts, so a form sent before its script runs puts no password in the address (`e2e/forms.spec.ts`); the API no longer starts in production without its database or Redis address (`secrets.startup.test.ts`); 12 database functions have a fixed search path (schema checks).
