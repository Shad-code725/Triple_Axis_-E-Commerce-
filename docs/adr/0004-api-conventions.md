# ADR 0004: API conventions where the spec is open

- Status: Accepted
- Date: 2026-12-07
- Implements: DB spec 10.1 and 10.2, Architecture 5.1 (authorisation on every request), FR-INT-13
- Code: `apps/api/src/common`, `apps/api/src/db`, migration `db/schema/08_idempotency.sql`

## Context

DB spec section 10 fixes most API conventions: problem+json errors with stable codes, cursor pagination, Idempotency-Key, X-Request-Id and X-Organisation-Id. Four points were left open and were decided by the product team on 2026-12-07.

## Decision

1. **Problem `type`.** A relative URI per code, `/problems/<code>` (for example `/problems/stock_insufficient`). RFC 9457 allows relative references. A documentation page can be served at that path later without changing any response.
2. **Bad query strings return 400 `invalid_query`.** This covers an unknown filter, a malformed cursor and a limit outside 1 to 100. The response carries an `errors` list naming each parameter. `validation_failed` (422) stays for request bodies. This adds one row to the DB spec 10.2 table.
3. **Request IDs.** An incoming `X-Request-Id` that is a valid uuid is kept, so a browser trace joins the server's (Architecture 8.3: one correlation ID from browser to database). Any other value is replaced with a new uuid. The ID is returned on every response, put in `request_id` of every problem body, and set as `app.request_id` in the database transaction.
4. **Idempotency store: PostgreSQL.** `platform.idempotency_keys` holds the key, the caller, the route, a hash of the body and the stored response. It is written in the same transaction as the change it protects, so a replay and the change can never disagree. Keys live at least 24 hours.

## Rules that follow

- **Fail closed.** Every route declares one access rule: `@Public`, `@SignedIn`, `@Member(roles, { verified })` or `@Staff(roles)`. Auth routes that need no session use `@PublicAuth` (ADR 0007). A route with no rule answers 403 and logs a defect.
- **Organisation context.** `X-Organisation-Id` is required on member routes (`organisation_required` if missing) and optional on public and signed-in routes. Wherever it is sent, it must name an active membership of the caller (`forbidden` if not). A member rule with `verified: true` answers `verification_required` until the organisation is verified.
- **One transaction per request.** A database transaction wraps the handler, under the role ADR 0003 names: `app_service` for staff routes, `app_user` when signed in, `app_public` otherwise. `app.org_id`, `app.user_id` and `app.request_id` are set with `set_config(..., true)` and end with the transaction.
- **Idempotent routes.** These are checkout, payment initiation, refunds, bids, awards and purchase orders. They require the header, which must be a uuid. Keys are scoped to the calling user. A repeat with the same body returns the stored response with `Idempotent-Replay: true`. The same key with a different body returns `idempotency_conflict`. A request that fails rolls back with its key, so the client may retry it.
- **Error titles are English for now.** Accept-Language (en, rw, fr) applies to titles once native speakers have reviewed the translations (NFR-CMP-02 sets that standard).
- **Database messages are translated, never shown.** The guards in the schema raise fixed messages, and the API maps them to `stock_insufficient`, `reservation_expired`, `illegal_transition`, `auction_closed` and `bid_below_decrement`. A row refused by RLS maps to `forbidden`. Anything unmapped is `internal_error`, logged with the request ID.

## Implementation notes

- A missing or malformed `Idempotency-Key` answers 422 `validation_failed` with an `errors` entry for the header. The spec says the header is required but names no code for its absence.
- A replay answers with the route's own status code. Only successful responses are stored, so that is the status the first response had.
- An anonymous caller who sends `X-Organisation-Id` to a non-public route gets `unauthenticated`; on a public route the header is refused as `forbidden`.
- Malformed JSON bodies answer `validation_failed`, like any other invalid body.
- **ETag and If-Match** (Sprint 2): an editable resource's ETag is a hash of its representation (`src/common/etag.ts`). PATCH and PUT must send it in `If-Match`; a missing or stale value answers 412 `precondition_failed`, the only code the spec names. The row is locked while it is compared and changed. Weak and strong forms of a tag match. Where a resource is only read as part of a list (organisation members), each item carries its ETag in an `etag` field.
- Tests run the API against the real migrations in PGlite (`apps/api/src/testing`) and stand in a header-based session resolver until Sprint 2.

## Not in this ADR

Session cookies and sign-in, CSRF tokens and rate limits: see ADR 0007. The access guard reads the caller from a `SessionResolver` interface. Until Sprint 2 provides one, every caller is anonymous.

Calls to outside providers (MoMo, SMS) must not run inside the request transaction. The payments design (Sprint 8) moves them out.
