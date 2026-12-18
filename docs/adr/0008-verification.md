# ADR 0008: Verification, documents and suspension

- Status: Accepted (main points); the smaller points are proposed until confirmed
- Date: 2026-12-14
- Decided by: product team, at the start of Sprint 3
- Implements: FR-PLT-07 to 09, FR-PLT-13, FR-PLT-43, NFR-SEC-01; tests TC-PLT-07 to 09, 13, 43, TC-NFR-SEC-01 (storage part)
- Follows: ADR 0003 (row-level security), ADR 0005 (audit log), ADR 0007 (accounts)

## Context

The documents leave these points open or in tension:
- **Levels.** `identity.verification_cases.level` is `basic` or `full`, and `POST /organisations/{id}/verification-cases` submits "a basic or full verification case". No document says which documents each level needs or who uses which. FR-PLT-07 lists the seller documents (business registration, TIN, owner ID, shop location). FR-B2E asks enterprises for full KYB with an authorised signatory. The Project Plan risk register asks for "light checks for business buyers".
- **Who is suspended.** FR-PLT-13 says "suspend or restore an account", and TC-PLT-13 says "a suspended user cannot sign in or act". The spec's only route is `POST /staff/organisations/{id}/suspension`. Both `identity.users.status` and `identity.organisations.verification_status` have a `suspended` value.
- **Document encryption.** NFR-SEC-01 asks for ID documents encrypted at field or object level. TC-NFR-SEC-01 requires a document read straight from the store to be unreadable without the key. The DB spec has the client upload straight to object storage through a signed URL.

## Decision

| Question | Choice |
|---|---|
| Levels | `full` for sellers and enterprises, `basic` for business buyers. The required documents per level and kind are configuration (below) |
| Who is suspended | Both. An organisation can be suspended (the spec route): it cannot trade, and its members can still sign in and see why. A person can be suspended (an added route, `POST /staff/users/{id}/suspension`): they cannot sign in, and their sessions end. Each takes a reason, and each is audited |
| Document encryption | Application-level, after checks. The browser uploads through a short-lived signed URL to a quarantine bucket. The API checks type and size, scans for malware, and re-encodes images to strip location metadata. It then encrypts the file with AES-256-GCM under a data key wrapped by `DOCUMENT_ENCRYPTION_KEY`, and stores it in the private documents bucket. The quarantine copy is deleted. Officers view documents only through the API; there is no signed download link |

Required documents (configuration, starting values):

| Organisation | Level | Documents |
|---|---|---|
| Seller | full | `registration`, `tin`, `owner_id`, `premises_photo`, with the shop's district, sector and address note on the organisation |
| Enterprise | full | `registration`, `tin`, `owner_id` (the authorised signatory's), `authorisation_letter` |
| Business buyer | basic | `registration`, `tin` |

Proposed and not yet confirmed. Each is built this way unless changed:
- The SLA timer counts `verification.sla_hours` (24) of wall-clock time from submission. Business days and public holidays come later.
- After "needs more information", the owner adds documents and resubmits (`POST /verification-cases/{id}/resubmit`, an added route). The case returns to the queue with a new due time.
- A rejected organisation may open a new case.
- Restore returns an organisation to the status it had before suspension.
- Owners see their documents' type, date and check result, never the file. Only verification officers open files (Architecture, data access table).
- `expires_on` is recorded. Automatic suspension on expiry (Architecture 4.3) waits for the background worker.
- The malware scanner is ClamAV, run as a container locally and in staging.

How the database holds it (migration 13):
- **The organisation's status follows its case.** Submitting makes it `pending`, approval `verified`, rejection `rejected`. A case goes from `pending` to `needs_info`, `approved` or `rejected`, and from `needs_info` back to `pending` or to `rejected`. A decided case never changes. One open case per organisation. A case can be submitted only while the organisation is unverified or rejected, at the level that fits it.
- **Decisions.** Only a verification officer decides. A rejection or a request for information carries a written reason. The officer and the time are stored (TC-PLT-07). Approval needs every required item (`identity.missing_documents`): this is proposed, because the Architecture calls the completeness checks "aids". The steps are kept in the append-only `identity.verification_case_events`.
- **Documents.** A document starts `quarantined` and changes once, to `clean` (it must then carry its wrapped data key and key version) or to `refused` (it must say why). Only clean documents count, and documents join open cases only.
- **Suspension.** It goes through `identity.suspend_organisation`, `restore_organisation`, `suspend_user` and `restore_user`. Each needs an admin and a reason, and each is kept in the append-only `identity.suspensions`. A decision made while an organisation is suspended becomes the status it returns to. An admin cannot suspend their own account.
- **Access.** Cases, documents and the case history are visible to the organisation's owner only (DB spec 11.1 Caller "Owner"). Other members see the status on the organisation. Officers and admins work through staff routes, which run as `app_service`.
- **Seed data.** Sellers now use the `full` level, and statuses come from cases and suspensions.

How the API holds it (task 3, `apps/api/src/documents`). Proposed points are marked:
- **Upload URL (route accepted 14 December 2026).** The spec has the client upload through a signed URL but names no route that issues one. `POST /uploads` (signed in) takes the purpose (`verification_document`), the content type and the size, and returns a URL valid for five minutes (`UPLOAD_URL_TTL_SECONDS`) with the type and exact length signed, so the store refuses any other file. The key is `<user id>/<random id>` in the quarantine bucket, so only the uploader can attach it.
- **Limits (accepted 14 December 2026).** PDF, JPEG or PNG, at most 10 MB (`DOCUMENT_MAX_BYTES`) and 50 megapixels for an image. Configuration, as DB spec 10.1 asks.
- **The checks, in order.** Size; the SHA-256 the client sent, so `sha256` on the row is the file as uploaded; the type read from the file's first bytes, not its name; the ClamAV scan; for images, decode and encode again, which turns the photo upright and drops EXIF, XMP and IPTC, location included. PDFs are scanned but not rewritten. A failure is a refusal with a reason the owner reads; the scanner's signature name goes to the log only. If the scanner or the store cannot be reached, the file stays in quarantine and nothing passes.
- **Encryption.** Each file gets its own AES-256-GCM data key. The data key is sealed with `DOCUMENT_ENCRYPTION_KEY` and stored as `data_key_enc` with `key_version`; the object's key in the documents bucket is the associated data of both. The stored object is the sealed file only. The quarantine copy is deleted, and the quarantine bucket forgets anything left after a day.
- **ID and TIN numbers.** Sealed at field level under a key derived from the same application key, with the row and column as associated data. The keyed lookup hash (`tin_hash`) uses a second derived key, over the number with spaces and dashes removed. A new application key means recomputing the hashes.
- **The officer's view (route accepted 14 December 2026).** `GET /staff/documents/{id}/file`, for verification officers only, opens a clean document in the API. It is sent with `no-store`, `nosniff` and a sandboxing content security policy. Each view writes a `document.viewed` audit row (FR-PLT-45).

How the owner uses it (task 4, `apps/api/src/verification` and `apps/api/src/documents/checker.ts`):
- **Routes.** `POST /organisations/{id}/verification-cases`, `GET /verification-cases/{id}`, `POST /verification-cases/{id}/documents` and `POST /verification-cases/{id}/resubmit`, all for the owner only. A case at the wrong level is a 422 on `level`; a submit or resubmit the state machine refuses, and a document for a decided case, is a 409 `verification_conflict` that says why.
- **What the owner sees.** The case's status, due time, decision reason, the documents still missing, each document's type, date and check result, and the case history as action, reason and time. Never the staff member's identity, the file or where it is kept.
- **Attaching.** The owner attaches an upload by its key and SHA-256, for a document the organisation's level requires. The key must be one the owner was issued, and is attached once. The document starts `quarantined`.
- **Checks run in the background.** A worker in the API (`DocumentChecker`, every `DOCUMENT_CHECK_INTERVAL_MS`, 2 seconds) takes quarantined documents oldest first, one per transaction as `app_service` with `FOR UPDATE SKIP LOCKED`, runs the checks above, and records `clean` or `refused`. The owner cannot mark a file checked: `app_user` has no update on documents. If the scanner or store is down the document stays quarantined and is tried again. An upload whose file never arrived is refused with a reason.
- **Status.** `GET /organisations/{id}` carries `verification_case` (the latest case's id and status) for the owner, `null` for other members; the status itself is on the organisation and on `GET /me` memberships (FR-PLT-08).

How the officer works it (task 5, `apps/api/src/verification/staff-verification.*`):
- **The queue.** `GET /staff/verification-cases` lists the cases waiting for an officer (`pending`), the one due soonest first, with keyset paging. Each carries the organisation, `age_seconds` since submission, `time_left_seconds` until `due_at` (negative once late), `overdue`, the missing items, the documents with their check results and the case history. The spec has no staff route for one case, so the queue entry is what the officer's screen shows; files open through `GET /staff/documents/{id}/file`. A case waiting for its owner (`needs_info`) leaves the queue until it is resubmitted.
- **The decision.** `POST /staff/verification-cases/{id}/decision` takes `decision` (`approved`, `rejected` or `needs_info`, the case statuses) and `reason`, required for the last two (422 on `reason` without it). An incomplete case, a decided case, and anything but a rejection while the owner is asked for information are 409 `verification_conflict`, as the database rules have it. The officer and time are stored on the case.
- **Record and event.** Each decision writes a `verification_case.decided` audit row and a `verification.decided` outbox row (`case_id`, `status`, and `org_id` for the `org:{org_id}` channel) in the same transaction, for all three outcomes, so the owner hears about a request for information too. The worker that publishes the outbox comes later; until then rows wait in `platform.outbox`.

How an admin suspends (task 6, `apps/api/src/suspension`):
- **Routes.** `POST /staff/organisations/{id}/suspension` (the spec route) and `POST /staff/users/{id}/suspension` (added), admins only, each with `{action: suspend | restore, reason}`. A missing or blank reason is 422 on `reason`. Suspending what is already suspended, or restoring what is not, is 409 `suspension_conflict`. An admin suspending their own account is 403. The answer is the new status with `suspended_at` and `suspension_reason`.
- **A person.** Their sessions end at once and sign-in answers the same 401 as a wrong password (ADR 0007). Restoring lets them sign in again; ended sessions stay ended.
- **An organisation.** It is no longer verified, so whatever the verification lock guards stops (task 7). Its members still sign in, and `GET /organisations/{id}` shows them `suspended_at` and `suspension_reason`. Restore returns the status it had before.
- **Record.** Each step is in `identity.suspensions` with the reason and the admin, and in the audit log as `organisation.suspended`, `organisation.restored`, `user.suspended` or `user.restored`.

How the lock holds (task 7, FR-PLT-09):
- **In the API.** One policy check: a route declared `@Member(roles, { verified: true })` answers `verification_required` unless the caller's organisation is `verified` at that request. The status is read from the database on every request, so approval unlocks and suspension locks at once. The route matrix (TC-PLT-04) maps the catalogue's `Seller: verified` callers to this rule and fails a route that leaves it out.
- **In the database.** `07_rls.sql` refused an active product from an unverified seller for `app_user` only. Staff routes run as `app_service`, and the staff product decision will be what makes a listing live, so migration 14 adds a trigger that holds for every role: a product moves to `active` only while its seller is verified. Its refusal reaches the client as `verification_required`.
- **What is tested now.** Publishing, the one locked action with a database rule today, across every status and through the real submit, decision and suspension routes, with the product route stood in by a probe. Payouts, credit terms, publishing RFQs and bidding add their checks when their routes ship (TC-PLT-09 allows this).

Decided by the product owner on 18 December 2026 (migration 15, `docs/api/verified-only.json`):
- **No officer decides their own organisation's case.** An officer who is an active member of the organisation, in any role, gets 403 from `POST /staff/verification-cases/{id}/decision`, the case is left as it was, and the refusal is in the audit log as `verification_case.decision_refused`. The request rolls back, so the API writes that row in its own transaction after the rollback (`ApiError.refusalAudit`, written by the transaction interceptor). A database trigger refuses the same decision for every role.
- **A suspended seller's live listings are hidden from buyers.** Row-level security hides an active product, and its variants, prices and stock, from everyone but the seller's own members while the seller is suspended, for signed-in callers and the public alike. Nothing is deleted or changed, so restore shows them again.
- **The lock applies when a seller sends a draft for review.** `POST /seller/products/{id}/submit` is listed in `docs/api/verified-only.json`, so the route matrix requires it to be verified-only when it is built and an unverified seller gets `verification_required` straight away. The trigger at approval (migration 14) stays as the backstop.
- **Bidding is verified-only (FR-PLT-09).** `POST /supplier/rfqs/{id}/bids` is in the same list, and the `rfq.bids` insert policy now requires a verified seller. `POST /enterprise/rfqs/{id}/publish` is listed too, as FR-PLT-09 names enterprises publishing RFQs.

## Consequences

- Routes are added to `docs/api/additions.json`: `POST /uploads` and `GET /staff/documents/{id}/file` (task 3); `POST /verification-cases/{id}/resubmit` (task 4); `POST /staff/users/{id}/suspension` (task 6).
- A second encryption key joins the secret store, beside `mfa-key` (ADR 0006).
- An upload is not part of a case until it has passed the checks. A failed check is shown to the owner with its reason.
- ClamAV needs a container in the local environment and in staging, and its signature updates need network access.

## Where the person meets it (web)

Added at the product owner's request after task 1, with no change to the SRS rules:
- `/` is a public landing page; the shop placeholder moves to `/shop`.
- Sign-up is two steps: `/start` chooses one of the four account types (FR-PLT-01), then `/sign-up?type=…` asks for the details that type needs (NFR-CMP-04). A missing or unknown type goes back to `/start`.
- After sign-in without a page asked for, the owner of an organisation that is not verified goes to `/get-verified`, which shows the status and the documents above for that type. Others go to the home of their side: `/shop`, `/business`, `/console` or `/enterprise`; staff to `/admin`. A `next` page on this site still wins.
- `/get-verified` says plainly that upload is not open until tasks 4 and 8 ship, rather than showing a form that does nothing.

The screens (task 8, `apps/web`):
- **The owner, on `/get-verified`.** Each organisation they own shows its one status (FR-PLT-08). Before a check, the items for its type and **Start verification** (or **Start a new check** after a rejection, with the officer's reason). With a case open, one row per required item: its state (not sent yet, being checked, checked, or not accepted with the checker's reason) and a file picker that sends the file through `POST /uploads`, the signed PUT and `POST /verification-cases/{id}/documents`. The page asks again every 3 seconds while a file is being checked. The seller's shop location is the district and sector on the organisation, saved with `PATCH /organisations/{id}` and its ETag. A request for more information shows the officer's reason and **Send back for checking**; a suspension shows its date and reason. The case history is listed.
- **Staff, under `/admin`.** The spec's admin route group is the back office; staff already land on `/admin`, and its placeholder said the queue would arrive there. The sprint backlog's "queue in the console" means this back office, not the seller's Business Console at `/console`. `/admin` shows the tools the person's staff roles open.
- **The officer, on `/admin/verification`.** The queue as a table (one card per case below 640 px), due soonest first, with time waited, time left, an overdue badge, and missing items, 20 at a time with **Show more cases**. **Open** shows the case on the same page: dates, the organisation ID, required items, documents with their check results and a link that opens a clean file in a new tab through `GET /staff/documents/{id}/file` (each view audited), the history, and the decision. Approve is unavailable while an item is missing, and a reason is required to reject or ask for more. The API's answer, such as 409 or 403, is shown as it comes.
- **The admin, on `/admin/suspension`.** Choose an organisation or a person, give the ID, suspend or restore, and a reason. A link from a verification case fills in the organisation ID (`?organisation=`). The catalogue has no staff route to find an organisation or a person by name, so the admin works from the ID: the verification case shows the organisation's, and `GET /me` gives a person theirs. The product owner chose on 18 December 2026 to keep entering the ID for now; a search route can be added later.
