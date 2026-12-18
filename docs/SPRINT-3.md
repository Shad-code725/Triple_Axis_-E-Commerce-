# Sprint 3 (Release R1, verification)

From Project Plan 4.1: KYB upload with encrypted documents, officer queue, statuses, verification lock, suspend and restore. This sprint also lays the web design foundation that later screens build on.
Requirements: FR-PLT-07 to 09, FR-PLT-13, FR-PLT-43, FR-PLT-45, NFR-SEC-01, NFR-SEC-06; for the design foundation FR-INT-01 and FR-INT-02 (restrained console palette).
Closes with: TC-PLT-07 to 09, 13, 43 and 45 passing.
Sources: SRS 3.2 and 3.8; Architecture 4.3 and 5.1 (uploads, storage, data access table); DB spec 3.3 and 11.1; Test Plan 5.1.
Decisions: ADR 0008 (levels, suspension of organisations and people, application-level document encryption). The look of the design foundation is proposed for approval in task 1.

## Engineering tasks
1. **Design foundation.** Design tokens in Tailwind 4 `@theme`: colour, including status colours as the only strong accents (FR-INT-02); type scale; spacing; radius; focus ring. Shared components in `apps/web/components/ui`: button, field, select, checkbox, alert, card, badge, status pill, table, page header and empty state. A component reference page, and the sign-up, sign-in and reset screens restyled on them.
   - Light theme only; dark is an R2 Should.
   - English only; translation is FR-PLT-06, R2.
   - The e2e checks gain an automated accessibility scan (axe) alongside the 360 px and 44 px checks.
   - The look is shown for approval before it is built.
   - Added after task 1 at the product owner's request: a landing page at `/` and a two-step sign-up. Step 1 (`/start`) chooses the account type (FR-PLT-01), step 2 (`/sign-up?type=…`) creates the account. After sign-in, an owner whose organisation is not verified lands on `/get-verified`, which lists the documents for that type (ADR 0008); everyone else goes to the home of their side. The shop placeholder moves to `/shop`. Upload on `/get-verified` arrives with tasks 4 and 8.
2. **Migration 13, verification.**
   - Document scan state: quarantined, clean or refused.
   - The organisation status follows the case: submit makes it pending, approve verified, reject rejected.
   - Suspension and restore with reason, by and at, keeping the status to restore to.
   - Definer functions for submit, decide, suspend and restore.
   - RLS: owners see their own cases and documents. Verification officers see cases and documents, as nobody else does (Architecture data access table).
   - Schema and RLS checks.
3. **Document storage (NFR-SEC-01; TC-NFR-SEC-01 storage part).**
   - A signed upload URL to a quarantine bucket (DB spec 10.1 "File uploads").
   - Type and size checks, a malware scan, and image re-encoding that strips location metadata (Architecture 5.1 "Uploads").
   - Encryption with an application key before the file reaches the private documents bucket.
   - Officers read documents through the API.
   - The TIN and ID numbers are encrypted at field level with a keyed hash for lookup (DB spec `_enc` and `_hash`).
   - Built as `apps/api/src/documents`: `POST /uploads` and `GET /staff/documents/{id}/file` (accepted in ADR 0008), ClamAV and the two buckets in `compose.yaml` and the staging module, and contract tests against SeaweedFS and ClamAV in CI. Attaching a checked file to a case is task 4.
4. **Owner routes (FR-PLT-07, 08; TC-PLT-07, 08).**
   - `POST /organisations/{id}/verification-cases`, `GET /verification-cases/{id}` and `POST /verification-cases/{id}/documents`.
   - The status shows on `GET /organisations/{id}` and `GET /me` memberships.
   - Built as `apps/api/src/verification` with `POST /verification-cases/{id}/resubmit` (ADR 0008), and the background checker in `apps/api/src/documents/checker.ts`. Capturing the TIN and ID numbers on a case is not built: the documents do not say when or how the owner enters them.
5. **Officer queue and decisions (FR-PLT-07, 43; TC-PLT-07, 43).**
   - `GET /staff/verification-cases` lists cases oldest due first, with age, time left against the SLA (`verification.sla_hours`) and an overdue flag.
   - `POST /staff/verification-cases/{id}/decision` approves, rejects with a required reason, or asks for more information. The decision stores the officer and the time.
   - Decisions are audited and publish `verification.decided` to the outbox.
   - Built as `apps/api/src/verification/staff-verification.*` (ADR 0008). The queue entry carries the documents, missing items and history, since the spec lists no staff route for one case. The outbox publisher is not built yet.
6. **Suspend and restore (FR-PLT-13; TC-PLT-13).**
   - `POST /staff/organisations/{id}/suspension`, admin only, with a reason.
   - A suspended account cannot sign in or act.
   - Both actions are audited.
   - Built as `apps/api/src/suspension` with `POST /staff/users/{id}/suspension` for people (ADR 0008). What a suspended organisation can no longer do comes with the verification lock (task 7).
7. **Verification lock (FR-PLT-09; TC-PLT-09).**
   - One API policy check that answers `verification_required`, behind the database rule that already blocks publishing.
   - Tests for the locked actions that exist now. Payouts, credit terms, RFQs and bids add theirs when they ship, as TC-PLT-09 allows.
   - Built: migration 14 (the publishing lock holds for staff writes too), the route matrix's `Seller: verified` mapping, and the TC-PLT-09 publishing test in `apps/api/src/verification/verification-lock.test.ts` (ADR 0008).
8. **Web screens on the foundation:**
   - for the organisation owner: verification status, upload and case
   - for the officer: the queue in the console, and the case with its documents and the decision
   - for the admin: suspend and restore
   - with e2e tests, TC-PLT-08 and 43 among them
   - Built: `/get-verified` runs the owner's case, `/admin/verification` the officer's queue, case and decision, `/admin/suspension` suspend and restore, with `e2e/verification.spec.ts` (ADR 0008, "Where the person meets it"). Admins enter an organisation's or person's ID to suspend or restore; a search by name was left for later (product owner, 18 December 2026).
9. **Audit (FR-PLT-45, NFR-SEC-06; TC-PLT-45, TC-NFR-SEC-06).**
   - Check every privileged action added this sprint writes an audit row.
   - Add the 24-month retention check: no purge path for younger rows.
   - Built: `docs/api/audit-inventory.json` and its test (every changing route and every staff route classified; each Sprint 3 route called and its rows checked), and migration 16, which closes the one purge path found, `TRUNCATE` by the table owner (ADR 0005).

## Decided at sprint start (ADR 0008)
- Levels: `full` for sellers and enterprises, `basic` for business buyers.
- Suspension: both organisations (the spec route) and people (an added route), each with a reason.
- Documents: encrypted by the application after the checks; officers view them through the API only.
- Design: proposed by engineering, approved before it is built.
- ADR 0008 lists smaller points as proposed until they are confirmed: the SLA clock, resubmission, restore, owner access to files, expiry and ClamAV.

## Decided on 18 December 2026 (ADR 0008, migration 15)
- An officer cannot decide a case for an organisation they belong to; the refusal is audited.
- A suspended seller's live listings are hidden from buyers and shown again on restore, unchanged.
- The lock applies when a seller sends a draft for review; the database rule at approval stays as the backstop.
- Bidding is verified-only (FR-PLT-09).

## Waiting on others
- Verification officers recruited by Sprint 3 (Project Plan risk register).
- Usability participants recruited two sprints ahead of the Sprint 3 test.
- Privacy notice and terms texts from counsel (carried over from Sprint 2).
