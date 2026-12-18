# ADR 0005: Audit log module and a recomputable hash chain

- Status: Accepted
- Date: 2026-12-08
- Implements: FR-PLT-45, NFR-SEC-06; tests TC-PLT-45, TC-NFR-SEC-06; DB spec 8.1 and 11 (admin)
- Code: `db/schema/09_audit_hash.sql`, `apps/api/src/audit`

## Context

DB spec 8.1 chains audit rows: each row stores the previous row's hash, and its own hash covers that value plus its content. `audit_first_break()` then only compared each row's `prev_hash` with the row before it. Sprint 1 task 7 showed, on PGlite, that a row whose content is changed behind the append-only trigger (by the table owner, or anyone with direct database access) still passes that check. TC-NFR-SEC-06 requires the opposite: "Changing one row breaks the hash chain check, and the check names the first broken row."

The 06 hash could not simply be recomputed either:
- It read `occurred_at` as text in the session's time zone, so the same row hashed differently under UTC and Africa/Kigali.
- It joined fields without separators.
- It left `actor_org_id` out.

The product team chose a new migration on 2026-12-08.

## Decision

1. **Migration 09 replaces the hash.** `platform.audit_row_hash()` hashes a versioned, length-prefixed list of every column but `id` and `row_hash`. Time is written in UTC to the microsecond, and jsonb details print in their canonical form. The trigger sets `occurred_at` to `now()`, so a caller cannot backdate a row.
2. **The check recomputes.** `audit_first_break()` returns the first row whose link or whose own hash does not match, or NULL. No audit rows exist outside tests yet, so nothing needs re-hashing.
3. **Recording.** Modules call `AuditService.record({ action, subjectType, subjectId, details })` inside the request transaction. The row commits or rolls back with the change it describes.
   - The actor is the signed-in caller, and the organisation is the one `X-Organisation-Id` chose.
   - `details.request_id` carries the correlation ID (DB spec 10.1, Tracing).
   - Actions read `<subject>.<verb>`, for example `organisation.verified`.
   - Details refer to people by id only, never by name, phone or email (DPPL).
   - Anonymous callers cannot write audit rows, since `app_public` has no grant.
4. **Staff routes** (admin only, run as `app_service`):
   - `GET /staff/audit-log` filters by `subject_type`, `subject_id`, `action`, `actor_user_id`, `actor_org_id`, `occurred_from` (inclusive) and `occurred_to` (exclusive), newest first, with cursor pages. Times are ISO 8601 UTC with a trailing Z.
   - `GET /staff/audit-log/integrity` returns `intact`, `first_broken_id`, `rows_checked` and `checked_at`.

## Limits

- The chain has no secret key. Someone with write access to the database who rewrites a row and every hash after it, or deletes the newest rows, leaves no break. Closing that needs the latest hash anchored outside the database, for example in the nightly check's log or in object storage. This is planned with the nightly job, which needs the worker.
- The nightly job that runs the check and alerts (DB spec 8.1) needs the worker, so it is not in Sprint 1.
- Retention: nothing deletes audit rows, so the 24-month minimum (SRS 9.3) holds. A purge for rows older than that would need an exception to the append-only trigger, and is decided when retention jobs are built.
- Retention, checked (Sprint 3 task 9, migration 16): row triggers do not fire on `TRUNCATE`, and the table owner held it, so a statement trigger now refuses `TRUNCATE` for every role. The schema checks refuse deleting a 23-month-old row and truncating as the owner, and find no application role with `DELETE` or `TRUNCATE` and no database function that deletes or truncates audit rows. Someone who can alter the table can still disable the triggers; the chain check catches a changed row but not removed newest rows (above).
- Coverage (Sprint 3 task 9): `docs/api/audit-inventory.json` lists every route that changes something and every staff route, with the actions it writes or why it writes none. `apps/api/src/audit/audit-inventory.test.ts` fails when a served route is missing from it, and calls each Sprint 3 route to check it writes exactly those actions, as the caller, with the request id and without names or phone numbers.
- Export (FR-B2E-18) is R4.
