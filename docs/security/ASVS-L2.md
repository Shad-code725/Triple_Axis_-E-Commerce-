# OWASP ASVS level 2 checklist

- Requirement: NFR-SEC-04 ("The build shall follow OWASP ASVS level 2 controls"); test case TC-NFR-SEC-04 ("The ASVS level 2 checklist is completed with evidence per control before each gate").
- Standard: OWASP Application Security Verification Standard 5.0.0, chosen by the product owner on 28 December 2026 (`docs/SPRINT-5.md`). Level 2 includes every level 1 control.
- Source of the control list: the CSV export `5.0/docs_en/OWASP_Application_Security_Verification_Standard_5.0.0_en.csv` in github.com/OWASP/ASVS, commit `55c2dab2cbfc9b80c8e838c114febf3b9dea733d`. This file gives each control's identifier and section only; read the wording there. The ASVS is licensed CC BY-SA 4.0.
- Assessed: 28 December 2026, Sprint 5 task 2, against branch `sprint1/seed-bqvrfp` with the local environment running. Assess again before each gate.
- Status: **draft until the product owner signs the gap list** (Test Plan 9.3: a Medium or Low gap ships only with a signed deferral naming a release).

## Summary

| | Level 1 | Level 2 | Total |
|---|---|---|---|
| Met | 50 | 83 | 133 |
| Not applicable | 14 | 64 | 78 |
| Gap | 6 | 36 | 42 |
| Total | 70 | 183 | 253 |

- **Met** names the file, test, CI job or document that shows it. "Checked on the running apps" means a request against the local environment on 28 December 2026.
- **Not applicable** gives the reason, usually that the feature does not exist yet. Re-assess when it is built (WebSockets with live auctions in R3, email with the gateway).
- **Gap** names where it closes: a Sprint 5 task, staging, or a gap below.

No gap is rated Critical or High under Test Plan 9.1: none puts money, another tenant's data or an award at risk, and none blocks a core flow. So under the Sprint 5 rule they are logged with a severity rather than added to the sprint automatically. These are our ratings; a scanner or penetration tester may rate a finding higher, and the higher rating applies (Test Plan 9.1).

## Gaps

| Gap | Severity | Controls | What closes it | Decision |
|---|---|---|---|---|
| Sprint 5 task 3, security headers | | V3.4.1, V3.4.3, V3.4.4, V3.4.5, V3.4.6, V5.4.1, V14.2.2, V14.3.2 | Closed 28 December 2026 by task 3 | Closed |
| Staging, blocked until the AWS account exists (see "Blocked until an AWS account exists" in `docs/SPRINT-5.md`) | as rated by the scan | V4.1.2, V4.2.1, V12.1.1, V12.1.2, V12.2.1, V12.2.2, V12.3.1, V12.3.2, V12.3.3, V12.3.4, V16.4.3 | That task | Planned |
| G1. Password screening | Medium | V6.1.2, V6.2.4, V6.2.11, V6.2.12 | Refuse common passwords and the documented context words at sign-up and reset, from a list kept in the code (no outside service). A breached-password check against an online service sends part of a hash to a third party, so it needs a decision with counsel (DPPL). Changes what sign-up refuses, so the product owner decides. V6.2.4 is a level 1 control. | Product owner, open |
| G2. Password and recovery code hashing | Medium | V6.5.2, V11.4.2 | Closed 28 December 2026 at the product owner's request: scrypt N=2^15, r=8, p=3 with old hashes upgraded at sign-in; recovery codes with scrypt and a random salt. | Closed |
| G3. Password change and session controls | Medium | V6.2.2, V6.2.3, V7.4.5, V7.5.1, V7.5.2 | Routes the spec does not list (they would go in `docs/api/additions.json`): change the password with the current one; ask for the password again before a phone or email change; list your sessions and end one; staff end a person's sessions without suspending them. The product owner decides whether and when. | Product owner, open |
| G4. Security event logging | Medium | V16.1.1, V16.2.3, V16.2.4, V16.3.1, V16.3.2, V16.3.3, V16.4.1 | Structured (JSON) application logs; log sign-ins, failed sign-ins, lockouts, second-factor failures and refused requests with ids, never phone numbers, emails or codes; a log inventory saying what is logged where and who may read it. Sending logs to CloudWatch comes with staging. | Product owner, open |
| G5. Session lifetimes | Medium | V7.1.1, V7.1.2 | ADR 0007 sets 30 days for every session. NIST SP 800-63B limits a session with a second factor (console, staff) to hours, not days, before it re-authenticates. Either add a shorter absolute limit for those sessions or record why not; also say how many sessions one account may hold. The product owner decides; FR-PLT-05 fixes only the 30-minute idle limit. | Product owner, open |
| G6. A second factor for everyone | Medium | V6.3.3 | ASVS level 2 asks for more than one factor to use the application. NFR-SEC-03 requires it for admins and offers it to sellers and enterprise admins. We follow the SRS; the product owner either records this as an accepted deviation or changes NFR-SEC-03. | Product owner, open |
| G7. Security documentation | Low | V11.1.1, V11.1.2, V13.1.1, V14.1.1, V14.1.2, V14.2.4, V15.1.3 | A cryptographic inventory and key policy (creation, rotation, destruction); one list of what the application talks to; the resource-heavy functions and their limits; a classification of personal and sensitive data with protection rules per level, with counsel (D3). | Product owner, open |
| G8. Reset codes to unverified contacts | Low | V6.6.1 | Send reset codes only to a verified phone or email. Email verification is not built (ADR 0007), so this needs a product owner decision with FR-PLT-03. | Product owner, open |
| G9. Losing the second factor | Low | V6.4.4 | A support process with identity checks at the level of verification (ADR 0007, Consequences). Deferred; the product owner names the release. | Product owner, open |
| G10. Phone number in browser storage | Low | V14.3.3 | The number typed at sign-up stays in `sessionStorage` for that tab until the phone check. Either accept it in writing or keep it in memory only (it is then lost on reload). | Product owner, open |
| G11. Outbound allowlist | Low | V13.2.4, V13.2.5 | Limit what app tasks may reach once MoMo and the message gateways are chosen (Project Plan, Sprint 1). Infrastructure change in `infra/modules/environment/network.tf`. | Product owner, open |

## Controls

### V1 Encoding and Sanitization

**V1.1 Encoding and Sanitization Architecture**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V1.1.1 | 2 | Met | Request bodies are JSON parsed once by the framework and validated with zod after parsing (`apps/api/src/common/validation.ts`); nothing decodes input again later. |  |
| V1.1.2 | 2 | Met | Output is encoded at the end: React escapes text when rendering, the API serialises JSON, and SQL values go to PostgreSQL as parameters. |  |

**V1.2 Injection Prevention**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V1.2.1 | 1 | Met | The web app renders with React, which escapes text and attributes; no `dangerouslySetInnerHTML` or `innerHTML` anywhere in `apps/web`. The API answers JSON or problem+json only. |  |
| V1.2.2 | 1 | Met | Path parts built from data use `encodeURIComponent`; after sign-in the user goes to `next` only if it is a path on this site (ADR 0007, `apps/web/app/(auth)/sign-in`). |  |
| V1.2.3 | 1 | Met | JSON is produced by `JSON.stringify` through the framework; no JavaScript is built from strings. |  |
| V1.2.4 | 1 | Met | Every query uses `$n` parameters (node-postgres). The only SQL built from code is from constants: column lists, `FOR UPDATE`, filter clauses whose values are parameters (`audit/audit.controller.ts`, `suspension/suspension.service.ts`), and `SET LOCAL ROLE` checked against an allowlist (`db/database.service.ts`). |  |
| V1.2.5 | 1 | Not applicable | The API starts no processes: no `child_process`, `exec` or `spawn`. ClamAV is reached over its network protocol (`documents/scanner.ts`). |  |
| V1.2.6 | 2 | Not applicable | No LDAP. |  |
| V1.2.7 | 2 | Not applicable | No XML or XPath. |  |
| V1.2.8 | 2 | Not applicable | No LaTeX. |  |
| V1.2.9 | 2 | Not applicable | No regular expression is built at run time (`new RegExp` is not used outside tests); all patterns are literals. |  |

**V1.3 Sanitization**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V1.3.1 | 1 | Not applicable | No rich-text or HTML input; product descriptions and notes are plain text rendered as text. |  |
| V1.3.2 | 1 | Met | No `eval`, `new Function` or expression language; ESLint runs with zero warnings in CI. |  |
| V1.3.3 | 2 | Met | Inputs have length and character limits in zod schemas and in database checks (e.g. titles, notes up to 2,000 characters, SKUs); file names are never taken from the user. |  |
| V1.3.4 | 2 | Met | SVG is not accepted: documents are PDF, JPEG or PNG and product photos JPEG, PNG or WebP, checked by their magic bytes (`documents/file-type.ts`) and images re-encoded (ADR 0008, 0009). |  |
| V1.3.5 | 2 | Not applicable | No user-supplied Markdown, CSS, XSL or template content is rendered. |  |
| V1.3.6 | 2 | Not applicable | The API never calls a URL taken from user input; outbound calls are to configured hosts only (S3, ClamAV, PostgreSQL, Redis). |  |
| V1.3.7 | 2 | Not applicable | No server-side templates are built from input; message wording belongs to the sender (ADR 0007, "Messages"). |  |
| V1.3.8 | 2 | Not applicable | No JNDI (not a Java application). |  |
| V1.3.9 | 2 | Not applicable | No memcache. Redis keys are built from hashes and ids (`sessions/session.service.ts`, `rate-limit/rate-limit.ts`). |  |
| V1.3.10 | 2 | Met | Log lines use template literals, not format strings with user-controlled specifiers. |  |
| V1.3.11 | 2 | Not applicable | No mail is sent yet: the development sender logs messages and production refuses to start without a chosen sender (ADR 0007). Re-assess when the email gateway is built. |  |

**V1.4 Memory, String, and Unmanaged Code**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V1.4.1 | 2 | Not applicable | TypeScript on Node.js, a memory-safe runtime; no native code of our own. |  |
| V1.4.2 | 2 | Met | Money is integer RWF, validated as safe integers with bounds in zod and stored as `bigint` with checks in PostgreSQL (`packages/shared/src/money.ts`). |  |
| V1.4.3 | 2 | Not applicable | Memory is managed by the runtime. Database clients and file streams are released in `finally` blocks (`db/database.service.ts`). |  |

**V1.5 Safe Deserialization**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V1.5.1 | 1 | Not applicable | No XML is parsed. |  |
| V1.5.2 | 2 | Met | Only JSON is deserialised, into plain objects, then validated by strict zod schemas; no object types are created from input. |  |

### V2 Validation and Business Logic

**V2.1 Validation and Business Logic Documentation**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V2.1.1 | 1 | Met | Field rules are in the DB/API spec and in the zod schemas next to each route; Rwandan mobile numbers, money and ids in `packages/shared`. |  |
| V2.1.2 | 2 | Met | Combined rules are documented in the ADRs and enforced in the database: e.g. a role must fit the organisation (ADR 0007, migration 12), a product needs required attributes and a price per channel to be submitted (ADR 0009, migration 17). |  |
| V2.1.3 | 2 | Met | Limits per user and globally are documented in ADR 0007 (codes, lockout, request limits), ADR 0008 and 0009 (file sizes, number of photos). |  |

**V2.2 Input Validation**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V2.2.1 | 1 | Met | Every body, query and path parameter goes through a zod schema with types, ranges and patterns; bodies are strict, so unknown fields are refused (`common/validation.ts`, `common/pagination.ts`). |  |
| V2.2.2 | 1 | Met | Validation runs in the API and again in database constraints and triggers; the web forms only mirror it for usability. |  |
| V2.2.3 | 2 | Met | Related fields are checked together in the database (e.g. a send-back needs a note, migration 18; spend limits in RWF fit the role, migration 12). |  |

**V2.3 Business Logic Security**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V2.3.1 | 1 | Met | Flows that have steps are state machines guarded in the database: verification cases (migration 13), product draft, review and listing (migrations 17 and 18), invitations (migration 12). `db/tests/test_rls.cjs` checks skipped steps are refused. |  |
| V2.3.2 | 2 | Met | Documented limits are implemented and tested: send limits and lockout (`auth/otp.test.ts`, `auth/password-attempts.test.ts`), photo count and size (`catalog/images.test.ts`). |  |
| V2.3.3 | 2 | Met | Each request runs in one database transaction that commits or rolls back as a whole (ADR 0004, `db/transaction.interceptor.ts`). |  |
| V2.3.4 | 2 | Met | Rows are locked with `SELECT ... FOR UPDATE` before a decision (cases, products, memberships); optimistic `If-Match` on edits. Stock reservations come with orders (R2). |  |

**V2.4 Anti-automation**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V2.4.1 | 2 | Met | Per-IP and per-session request limits on every route, tighter on auth routes, plus send limits for codes (ADR 0007, `rate-limit/rate-limit.test.ts`). Limits are starting values until load testing. |  |

### V3 Web Frontend Security

**V3.2 Unintended Content Interpretation**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V3.2.1 | 1 | Met | Uploaded files are served with their checked content type, a file name made by the API, `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox` (`catalog/products.controller.ts` `sendFile`, `documents/documents.controller.ts`). The API answers only JSON otherwise. |  |
| V3.2.2 | 1 | Met | React renders values as text; no HTML is inserted from data. |  |

**V3.3 Cookie Setup**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V3.3.1 | 1 | Met | The session cookie is `__Host-mercado_session` with `Secure` (`sessions/session.service.ts`, `sessions/sessions.test.ts`). |  |
| V3.3.2 | 2 | Met | `SameSite=Lax`, with a per-session CSRF token required on every POST, PUT, PATCH and DELETE (ADR 0007). |  |
| V3.3.3 | 2 | Met | The only cookie uses the `__Host-` prefix. |  |
| V3.3.4 | 2 | Met | The session cookie is `HttpOnly` and set only by `Set-Cookie`; the CSRF token is a different value returned in the body. |  |

**V3.4 Browser Security Mechanism Headers**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V3.4.1 | 1 | Met | Every web and API response sends `Strict-Transport-Security: max-age=31536000; includeSubDomains` (`apps/web/lib/security-headers.ts`, `apps/api/src/common/security-headers.middleware.ts`; `e2e/headers.spec.ts`, `common/security-headers.test.ts`). Browsers apply it once the site is on HTTPS (staging). |  |
| V3.4.2 | 1 | Met | CORS is not enabled: the API sends no `Access-Control-Allow-Origin`, and the browser calls it on the same origin (ADR 0007, "Web screens"). Checked on the running API. |  |
| V3.4.3 | 2 | Met | Every page gets a policy with a fresh nonce per request: `script-src 'self' 'nonce-…' 'strict-dynamic'`, `object-src 'none'`, `base-uri 'none'` (`apps/web/proxy.ts`). API answers get `default-src 'none'`. `e2e/headers.spec.ts` checks it and shows injected inline code is blocked, and every e2e test fails on a reported violation (`e2e/fixtures.ts`). 'strict-dynamic' trusts scripts that the page's own scripts add, which Next.js needs; style attributes are allowed (`style-src-attr`). |  |
| V3.4.4 | 2 | Met | `X-Content-Type-Options: nosniff` on every web and API response, errors included (`common/security-headers.test.ts`, `e2e/headers.spec.ts`). |  |
| V3.4.5 | 2 | Met | `Referrer-Policy: same-origin` on the web app and `no-referrer` on the API. |  |
| V3.4.6 | 2 | Met | `frame-ancestors 'none'` on every page and API answer, file routes included, plus `X-Frame-Options: DENY` for older browsers. |  |

**V3.5 Browser Origin Separation**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V3.5.1 | 1 | Met | Cross-site requests are refused by the CSRF token on every state-changing request from a session (`sessions/sessions.test.ts`); CORS preflight is not relied on. |  |
| V3.5.2 | 1 | Not applicable | The application does not rely on CORS preflight (V3.5.1 applies instead). |  |
| V3.5.3 | 1 | Met | Every route that changes something is POST, PUT, PATCH or DELETE (DB spec 11; the route matrix, `route-matrix.test.ts`, checks every served route against the catalogue). |  |
| V3.5.4 | 2 | Not applicable | One web application by decision (ADR 0001): shop, business, enterprise, console and admin are route groups of the same application sharing one session. Staff access is checked per request and admins need a second factor. |  |
| V3.5.5 | 2 | Not applicable | No `postMessage` is used. |  |

**V3.7 Other Browser Security Considerations**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V3.7.1 | 2 | Met | Only current browser technologies (React, Next.js 16); no plugins. |  |
| V3.7.2 | 2 | Met | No redirect to another host; `next` after sign-in is accepted only as a path on this site (ADR 0007). |  |

### V4 API and Web Service

**V4.1 Generic Web Service Security**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V4.1.1 | 1 | Met | JSON responses carry `application/json; charset=utf-8` or `application/problem+json; charset=utf-8`; files carry their checked type (checked on the running API). |  |
| V4.1.2 | 2 | Gap | HTTP to HTTPS redirection belongs to the load balancer, which is not built (ADR 0006: foundation only). | Staging |
| V4.1.3 | 2 | Met | `X-Forwarded-For` is trusted only for the configured number of proxies (`TRUST_PROXY_HOPS`, default 0, `app.ts`); `X-Organisation-Id` is checked against the caller's memberships on every request. |  |

**V4.2 HTTP Message Structure Validation**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V4.2.1 | 2 | Gap | Message boundaries between the load balancer and the API depend on the load balancer, not built yet. Node.js rejects requests with both `Content-Length` and `Transfer-Encoding`. | Staging |

**V4.3 GraphQL**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V4.3.1 | 2 | Not applicable | No GraphQL. |  |
| V4.3.2 | 2 | Not applicable | No GraphQL. |  |

**V4.4 WebSocket**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V4.4.1 | 1 | Not applicable | No WebSockets yet. Re-assess when live auction bidding is built (R3). |  |
| V4.4.2 | 2 | Not applicable | No WebSockets yet. Re-assess when live auction bidding is built (R3). |  |
| V4.4.3 | 2 | Not applicable | No WebSockets yet. Re-assess when live auction bidding is built (R3). |  |
| V4.4.4 | 2 | Not applicable | No WebSockets yet. Re-assess when live auction bidding is built (R3). |  |

### V5 File Handling

**V5.1 File Handling Documentation**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V5.1.1 | 2 | Met | Permitted types, sizes and how files are made safe are documented: ADR 0008 (documents: PDF, JPEG, PNG up to `DOCUMENT_MAX_BYTES`, ClamAV, encryption) and ADR 0009 (photos: JPEG, PNG, WebP up to 5 MB, re-encoded). No archives are accepted. |  |

**V5.2 File Upload and Content**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V5.2.1 | 1 | Met | The size is declared before upload and checked again on the stored object; limits are configuration capped in code (`documents/documents.config.ts`, `documents/intake.test.ts`). |  |
| V5.2.2 | 1 | Met | The declared type must be on the allowlist and the file's magic bytes must match it (`documents/file-type.ts`, `documents/documents.test.ts`). |  |
| V5.2.3 | 2 | Not applicable | No compressed or archive formats are accepted. |  |

**V5.3 File Storage**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V5.3.1 | 1 | Met | Files live in object storage, never on the web server, and are served as data with `CSP: sandbox` and `nosniff`. |  |
| V5.3.2 | 1 | Met | Storage keys are generated by the API; user file names are never used (`documents/intake.service.ts`). |  |

**V5.4 File Download**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V5.4.1 | 2 | Met | Documents and product photos are served with a `Content-Disposition` file name made by the API from the checked type (`catalog/products.controller.ts` `sendFile`, `catalog/staff-products.test.ts`); user file names are never used. |  |
| V5.4.2 | 2 | Met | The only file name sent is built from fixed values (document type and extension), never from user input. |  |
| V5.4.3 | 2 | Met | Every upload is scanned by ClamAV before it leaves quarantine; a file that cannot be scanned stays pending (ADR 0008, `documents/checker.ts`, CI job "Document storage checks against SeaweedFS and ClamAV"). |  |

### V6 Authentication

**V6.1 Authentication Documentation**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V6.1.1 | 1 | Met | ADR 0007 documents the request limits, send limits, per-account lockout and their settings. |  |
| V6.1.2 | 2 | Gap | No list of context-specific words (e.g. "mercado", "atlas", "kigali") is documented. | G1 |
| V6.1.3 | 2 | Met | ADR 0007 documents every pathway: password sign-in, the second factor and first authenticator, phone codes and password reset, with their limits. |  |

**V6.2 Password Security**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V6.2.1 | 1 | Met | At least 10 characters (`packages/shared/src/password.ts`, `auth/register.test.ts`). |  |
| V6.2.2 | 1 | Gap | A signed-in user can only replace a password through the reset flow; there is no change-password route (the spec lists only reset, FR-PLT-03). | G3 |
| V6.2.3 | 1 | Gap | No change-password route, so no check of the current password. | G3 |
| V6.2.4 | 1 | Gap | Passwords are not checked against a list of common passwords. | G1 |
| V6.2.5 | 1 | Met | No composition rules (ADR 0007, `packages/shared/src/password.ts`). |  |
| V6.2.6 | 1 | Met | Password fields use `type="password"` (sign-up, sign-in, reset forms in `apps/web/app/(auth)`). |  |
| V6.2.7 | 1 | Met | Paste and password managers are allowed: no paste blocking, and fields carry `autoComplete="current-password"` or `"new-password"`. |  |
| V6.2.8 | 1 | Met | The password is used as sent, without trimming or case change. It is Unicode-normalised (NFC) before hashing so the same characters always match (`auth/password.ts`). |  |
| V6.2.9 | 2 | Met | Up to 128 characters (`packages/shared/src/password.ts`). |  |
| V6.2.10 | 2 | Met | Passwords never expire. |  |
| V6.2.11 | 2 | Gap | No context-specific word check. | G1 |
| V6.2.12 | 2 | Gap | No breached-password check. | G1 |

**V6.3 General Authentication Security**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V6.3.1 | 1 | Met | Implemented as documented: per-account lockout, tighter auth request limits, send limits (`auth/password-attempts.test.ts`, `rate-limit/rate-limit.test.ts`, `auth/otp.test.ts`). |  |
| V6.3.2 | 1 | Met | No default accounts. Staff roles are granted by hand; demo accounts are made only by a local script (`pnpm local:demo-accounts`). |  |
| V6.3.3 | 2 | Gap | A second factor is required for admins and offered to owners of seller and enterprise organisations, as NFR-SEC-03 says; shoppers and other members sign in with a password only. ASVS level 2 asks for more than one factor for everyone. | G6 |
| V6.3.4 | 2 | Met | No undocumented pathway: the route matrix (TC-PLT-04) fails on any route missing from the catalogue, and `@PublicAuth` is refused outside the auth controller (`common/access.ts`). |  |

**V6.4 Authentication Factor Lifecycle and Recovery**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V6.4.1 | 1 | Met | No initial passwords are generated. One-time codes are random, single use and expire after 10 minutes (`auth/otp.service.ts`). |  |
| V6.4.2 | 1 | Met | No password hints or secret questions. |  |
| V6.4.3 | 2 | Met | Reset ends every session and a later sign-in still asks for the second factor (`auth/auth.controller.ts`, `mfa/mfa.test.ts`). |  |
| V6.4.4 | 2 | Gap | Someone who loses both the authenticator and the recovery codes has no way back; the support process with identity checks is not built (ADR 0007, Consequences). | G9 |

**V6.5 General Multi-factor authentication requirements**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V6.5.1 | 2 | Met | Phone and reset codes, recovery codes and TOTP codes each work once; the last accepted TOTP step is stored (`mfa/totp.test.ts`, `auth/otp.test.ts`). |  |
| V6.5.2 | 2 | Met | Recovery codes (about 50 bits) are stored with scrypt and a random 128-bit salt each, as passwords are (`mfa/mfa.service.ts`, `mfa/mfa.test.ts`). Codes made before 28 December 2026 used SHA-256 of the user id and the code; they still work once until replaced, and only exist in local and demo data. Gap G2, closed. |  |
| V6.5.3 | 2 | Met | Codes, recovery codes and TOTP secrets come from Node's CSPRNG (`randomInt`, `randomBytes`). |  |
| V6.5.4 | 2 | Met | Codes are 6 random digits; recovery codes 10 characters from an alphabet without look-alike letters. |  |
| V6.5.5 | 2 | Met | Codes expire after 10 minutes; TOTP steps are 30 seconds, with one step of drift accepted either way (RFC 6238 section 5.2). |  |

**V6.6 Out-of-Band authentication mechanisms**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V6.6.1 | 2 | Gap | Reset codes are sent to the phone or email on the account even when it was never verified (email verification is not built, ADR 0007). An authenticator app is offered. | G8 |
| V6.6.2 | 2 | Met | A code is bound to its purpose and address, and a new code replaces the previous one (`auth/otp.service.ts`). |  |
| V6.6.3 | 2 | Met | Five wrong guesses void a code; sends are limited per address; wrong second-factor codes count towards the lockout (ADR 0007). |  |

**V6.8 Authentication with an Identity Provider**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V6.8.1 | 2 | Not applicable | No external identity provider. |  |
| V6.8.2 | 2 | Not applicable | No external identity provider. |  |
| V6.8.3 | 2 | Not applicable | No external identity provider. |  |
| V6.8.4 | 2 | Not applicable | No external identity provider. |  |

### V7 Session Management

**V7.1 Session Management Documentation**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V7.1.1 | 2 | Gap | ADR 0007 documents the 30-minute idle limit for console and staff use and the 30-day lifetime, but not their justification against NIST SP 800-63B, whose re-authentication limit for a session with a second factor (AAL2) is counted in hours, not days. | G5 |
| V7.1.2 | 2 | Gap | How many sessions one account may hold at once is not documented (it is unlimited). | G5 |
| V7.1.3 | 2 | Not applicable | No federated identity or single sign-on. |  |

**V7.2 Fundamental Session Management Security**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V7.2.1 | 1 | Met | Sessions are looked up in Redis by the API on every request (`sessions/session.service.ts`). |  |
| V7.2.2 | 1 | Met | Random reference tokens per session; no static keys. |  |
| V7.2.3 | 1 | Met | 32 random bytes (256 bits) from the CSPRNG, stored as their SHA-256 (`sessions/session.service.ts`). |  |
| V7.2.4 | 1 | Met | Sign-in ends the session already on the request and issues a new token; after a second factor a new session is started (ADR 0007, `sessions/sessions.test.ts`). |  |

**V7.3 Session Timeout**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V7.3.1 | 2 | Met | Console and staff sessions end after 30 minutes without an allowed request (FR-PLT-05, ADR 0007, `sessions/sessions.test.ts`). |  |
| V7.3.2 | 2 | Met | Every session has an absolute lifetime of 30 days (`SESSION_LIFETIME_MINUTES`). See V7.1.1 for its justification. |  |

**V7.4 Session Termination**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V7.4.1 | 1 | Met | Sign-out and expiry delete the session in Redis; the old cookie gets 401 (`sessions/sessions.test.ts`). |  |
| V7.4.2 | 1 | Met | Suspending a person ends all their sessions and suspended accounts are refused at sign-in (`suspension/suspension.service.ts`, `suspension/suspension.test.ts`). Account deletion comes with data-subject requests. |  |
| V7.4.3 | 2 | Met | "Sign out everywhere" is on the same screen as the authenticator settings (`/account/security`); a password reset ends every session. |  |
| V7.4.4 | 2 | Met | Every signed-in page has "Sign out" in its header (`components/site/account-header.tsx`). |  |
| V7.4.5 | 2 | Gap | Staff can end a person's sessions only by suspending them; there is no "end sessions" action for one user or for everyone. | G3 |

**V7.5 Defenses Against Session Abuse**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V7.5.1 | 2 | Gap | Changing phone or email (`PATCH /me`) does not ask for the password again. Authenticator changes do need a code from the app. | G3 |
| V7.5.2 | 2 | Gap | A user can sign out everywhere but cannot see their sessions or end one of them. | G3 |

**V7.6 Federated Re-authentication**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V7.6.1 | 2 | Not applicable | No identity provider. |  |
| V7.6.2 | 2 | Met | A session is only created by an explicit sign-in (or second-factor step). |  |

### V8 Authorization

**V8.1 Authorization Documentation**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V8.1.1 | 1 | Met | The Caller column of the DB/API spec, `docs/api/endpoints.json` and `additions.json`, ADR 0003 (row-level security) and ADR 0004 (access markers) define who may call each route and see which rows. |  |
| V8.1.2 | 2 | Met | Field-level rules are documented where they exist: unit costs only for the seller (ADR 0009), document numbers encrypted and shown to officers only (ADR 0008), the note, reviewer and time of a product decided by staff only (migration 18). |  |

**V8.2 General Authorization Design**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V8.2.1 | 1 | Met | Every route declares an access rule or gets 403; the route matrix calls every route as every role (TC-PLT-04, `route-matrix.test.ts`). |  |
| V8.2.2 | 1 | Met | Row-level security by organisation plus API checks; the tenant-isolation suite calls every organisation route with another tenant's identifiers (TC-NFR-SEC-02, `tenant-isolation.test.ts`; 163 RLS checks in `db/tests/test_rls.cjs`). |  |
| V8.2.3 | 2 | Met | Responses use explicit column lists (e.g. the review screen leaves unit costs out, `catalog/staff-products.test.ts`); triggers refuse writes to fields a role may not change (migrations 12, 17, 18). |  |

**V8.3 Operation Level Authorization**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V8.3.1 | 1 | Met | All checks run in the API and the database; the web app only hides what the API would refuse. |  |

**V8.4 Other Authorization Considerations**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V8.4.1 | 2 | Met | Every request runs under a database role with `app.org_id` set, and RLS limits rows to that organisation (ADR 0003, `tenant-isolation.test.ts`). |  |

### V9 Self-contained Tokens

All 7 level 1 and 2 controls (V9.1.1, V9.1.2, V9.1.3, V9.2.1, V9.2.2, V9.2.3, V9.2.4): Not applicable. No self-contained tokens (JWT, SAML): sessions, second-factor tickets and codes are random references stored in Redis.

### V10 OAuth and OIDC

All 29 level 1 and 2 controls (V10.1.1, V10.1.2, V10.2.1, V10.2.2, V10.3.1, V10.3.2, V10.3.3, V10.3.4, V10.4.1, V10.4.2, V10.4.3, V10.4.4, V10.4.5, V10.4.6, V10.4.7, V10.4.8, V10.4.9, V10.4.10, V10.4.11, V10.5.1, V10.5.2, V10.5.3, V10.5.4, V10.5.5, V10.6.1, V10.6.2, V10.7.1, V10.7.2, V10.7.3): Not applicable. No OAuth or OpenID Connect, as client, resource server or provider.

### V11 Cryptography

**V11.1 Cryptographic Inventory and Documentation**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V11.1.1 | 2 | Gap | No written key management policy (who creates, rotates and destroys keys, following NIST SP 800-57). Rotation is possible (`MFA_KEY_VERSION`, `DOCUMENT_KEY_VERSION`) but the re-encryption job is not built (ADR 0007, Consequences). | G7 |
| V11.1.2 | 2 | Gap | No cryptographic inventory document yet. What is in use: scrypt (passwords), AES-256-GCM (TOTP secrets, envelope encryption of documents and ID/TIN numbers), SHA-256 (session, ticket and code hashes, the audit hash chain), HMAC-SHA-1 (TOTP, RFC 6238), TLS at the load balancer and to RDS and Redis. | G7 |

**V11.2 Secure Cryptography Implementation**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V11.2.1 | 2 | Met | Node.js's built-in `node:crypto` (OpenSSL); no hand-written primitives. |  |
| V11.2.2 | 2 | Met | The scrypt cost is stored with each hash, so it can be raised with no migration; encryption keys carry a version on each row (`auth/password.ts`, ADR 0007, 0008). |  |
| V11.2.3 | 2 | Met | AES-256, SHA-256 and 256-bit random tokens. The 160-bit HMAC-SHA-1 key for TOTP gives more than 128 bits of security as a MAC. |  |

**V11.3 Encryption Algorithms**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V11.3.1 | 1 | Met | Only AES-GCM; no ECB, no RSA padding. |  |
| V11.3.2 | 1 | Met | AES-256-GCM with a random 12-byte IV per encryption (`mfa/mfa.config.ts`, `documents/envelope.ts`). |  |
| V11.3.3 | 2 | Met | GCM authenticates the ciphertext; the user id or document is bound as associated data (`documents/envelope.test.ts`, `mfa/mfa.config.test.ts`). |  |

**V11.4 Hashing and Hash-based Functions**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V11.4.1 | 1 | Met | SHA-256 for general use. SHA-1 appears only inside HMAC for TOTP, which RFC 6238 and authenticator apps require; no MD5. |  |
| V11.4.2 | 2 | Met | scrypt with N=2^15, r=8, p=3, one of the OWASP Password Storage Cheat Sheet settings (`auth/password.ts`). The cost is stored with each hash; a hash made at a lower cost is replaced at the next right password (`auth/password.test.ts`, `auth/sign-in.test.ts`). Gap G2, closed. |  |
| V11.4.3 | 2 | Met | The audit log hash chain uses SHA-256 (migration 09, `audit/audit.test.ts`). |  |
| V11.4.4 | 2 | Not applicable | No keys are derived from passwords. |  |

**V11.5 Random Values**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V11.5.1 | 2 | Met | Secrets come from `randomBytes` with at least 128 bits (sessions, CSRF tokens, tickets, data keys: 256 bits). UUIDs are used as identifiers only, never as secrets. |  |

**V11.6 Public Key Cryptography**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V11.6.1 | 2 | Not applicable | The application generates no key pairs and makes no signatures. |  |

### V12 Secure Communication

**V12.1 General TLS Security Guidance**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V12.1.1 | 1 | Gap | TLS versions are set on the load balancer, not built yet. | Staging |
| V12.1.2 | 2 | Gap | Cipher suites are set on the load balancer, not built yet. | Staging |
| V12.1.3 | 2 | Not applicable | No mutual TLS. |  |

**V12.2 HTTPS Communication with External Facing Services**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V12.2.1 | 1 | Gap | The public endpoint is the load balancer, not built yet. | Staging |
| V12.2.2 | 1 | Gap | The certificate comes with the load balancer and domain, not built yet. | Staging |

**V12.3 General Service to Service Communication Security**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V12.3.1 | 2 | Gap | Configured but not yet proven on a live environment: PostgreSQL requires TLS (`rds.force_ssl`, `infra/modules/environment/database.tf`), Redis uses in-transit encryption with an auth token (`redis.tf`), AWS APIs use HTTPS. | Staging |
| V12.3.2 | 2 | Gap | The API's database and Redis clients must verify the server certificates in staging; to be shown when staging exists. | Staging |
| V12.3.3 | 2 | Gap | Load balancer to API traffic stays inside the private network; whether it is TLS is decided when the load balancer is built. | Staging |
| V12.3.4 | 2 | Gap | Internal certificates are those of RDS and ElastiCache; trust settings are checked when staging exists. | Staging |

### V13 Configuration

**V13.1 Configuration Documentation**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V13.1.1 | 2 | Gap | The communication needs (PostgreSQL, Redis, S3, ClamAV, MoMo later, the SMS and email gateways later) are spread over the Architecture document and ADR 0006, not listed in one place. | G7 |

**V13.2 Backend Communication Configuration**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V13.2.1 | 2 | Met | Each backend uses its own credentials: the `mercado_api` database login, the Redis auth token, an IAM task role for S3 and secrets (`infra/modules/environment`). |  |
| V13.2.2 | 2 | Met | The database login owns nothing and switches to `app_user`, `app_public` or `app_service` per request (ADR 0003, `infra/local`); the task role may read only its own secrets. |  |
| V13.2.3 | 2 | Met | Credentials in staging and production are generated (`random_password`) and kept in the secret store; the local defaults are for the local environment only. |  |
| V13.2.4 | 2 | Gap | App tasks may reach any address (`aws_vpc_security_group_egress_rule.app_all`, `0.0.0.0/0`). An allowlist waits until MoMo and the message gateways are chosen. | G11 |
| V13.2.5 | 2 | Gap | As V13.2.4. | G11 |

**V13.3 Secret Management**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V13.3.1 | 2 | Met | Staging and production secrets live in AWS Secrets Manager (ADR 0006); in production the API does not start without the database URL, the Redis URL or either encryption key, names the missing ones without their values and exits with an error (`common/secrets.ts`, `main.ts`); `secrets.startup.test.ts` starts the built API without each one (TC-NFR-SEC-05). |  |
| V13.3.2 | 2 | Met | The task role may read only this environment's secrets (`secretsmanager:GetSecretValue` on named ARNs, `infra/modules/environment/containers.tf`). |  |

**V13.4 Unintended Information Leakage**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V13.4.1 | 1 | Met | The images are built from an allow-list context (`.dockerignore`) and CI fails when an image holds a `.git` folder or an `.env` file (`tooling/images/check.sh`, CI job "Container images, scan and SBOM"). |  |
| V13.4.2 | 2 | Met | The web app runs a production build and the API has no debug mode; the development message sender is refused in production (ADR 0007). Problem details carry no stack traces (`common/problem.filter.ts`). |  |
| V13.4.3 | 2 | Met | Neither the API nor the web app lists directories (checked on the running apps). |  |
| V13.4.4 | 2 | Met | `TRACE` gets 404 from the API and 405 from the web app (checked on the running apps). |  |
| V13.4.5 | 2 | Met | Only `/healthz` and `/readyz` are exposed on purpose, answering status only (`health/health.test.ts`); the OpenAPI document of task 5 is public by design (DB spec). |  |

### V14 Data Protection

**V14.1 Data Protection Documentation**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V14.1.1 | 2 | Gap | Personal and sensitive data is not yet classified into protection levels in one document. Counsel's review of personal data handling is decision D3. | G7 |
| V14.1.2 | 2 | Gap | Protection rules exist per item (ID and TIN numbers encrypted, documents encrypted, unit costs seller-only) but not as a classification with requirements per level. | G7 |

**V14.2 General Data Protection**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V14.2.1 | 1 | Met | Sensitive values go in bodies or headers: credentials, codes, phone numbers and tokens are never in the URL (sign-up keeps the phone number out of the URL, `verify-phone-form.tsx`). Every form says `method="post"`, so a form sent before its script runs does not put its fields in the address either; found by the ZAP baseline (rule 10024) and tested with JavaScript off (`e2e/forms.spec.ts`). |  |
| V14.2.2 | 2 | Met | API answers default to `Cache-Control: no-store`; only listed product photos are `public, max-age=300` (`common/security-headers.middleware.ts`). Pages render per request with `no-store`. |  |
| V14.2.3 | 2 | Met | No trackers, analytics or third-party scripts on any page. |  |
| V14.2.4 | 2 | Gap | Follows the classification of V14.1.1. | G7 |

**V14.3 Client-side Data Protection**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V14.3.1 | 1 | Met | Sign-out clears the cookie and ends the session; the web app keeps no account data in storage after it. |  |
| V14.3.2 | 2 | Met | As V14.2.2: `no-store` on API answers and on every page (`e2e/headers.spec.ts`). |  |
| V14.3.3 | 2 | Gap | Between sign-up and the phone check, the phone number is kept in `sessionStorage` for that tab only and removed once verified (`sign-up-form.tsx`, `verify-phone-form.tsx`). | G10 |

### V15 Secure Coding and Architecture

**V15.1 Secure Coding and Architecture Documentation**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V15.1.1 | 1 | Met | The Test Plan sets the response times by severity (section 9.1, proposed) and NFR-SEC-04 forbids a release with an open critical or high vulnerability; CI fails on a high finding (`pnpm audit --audit-level high`). |  |
| V15.1.2 | 2 | Met | A CycloneDX software bill of materials for each image, OS packages and Node packages, is written by `tooling/images/check.sh` and kept with every CI run for 90 days, beside the lockfile `pnpm-lock.yaml`. |  |
| V15.1.3 | 2 | Gap | Resource-heavy work (file scans, image re-encoding, password hashing) is limited in code but not listed in one document. | G7 |

**V15.2 Security Architecture and Dependencies**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V15.2.1 | 1 | Met | The dependency scan runs on every pull request and on main and fails on a high finding (CI job "Dependency scan"). |  |
| V15.2.2 | 2 | Met | Uploads have size limits and are checked in the background, off the request; password hashing and auth routes have tighter request limits (ADR 0007, 0008). |  |
| V15.2.3 | 2 | Met | The images hold compiled code and production dependencies only, with no shell, sources or tests, and CI checks this (`tooling/images/check.sh`). Production refuses development keys and does not fall back to the development message sender, which must be named (`MESSAGE_SENDER=dev`) while no SMS gateway exists. Demo accounts and seed data are local or demo only. |  |

**V15.3 Defensive Coding**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V15.3.1 | 1 | Met | Every query names its columns and every response is built field by field (e.g. `catalog/staff-products.service.ts`). |  |
| V15.3.2 | 2 | Not applicable | The backend calls no external URL that could redirect (S3 through the SDK to a configured endpoint). |  |
| V15.3.3 | 2 | Met | Strict zod schemas refuse unknown body fields (35 strict schemas across the controllers), and triggers refuse changes to fields a role may not write. |  |
| V15.3.4 | 2 | Met | The client address comes from `X-Forwarded-For` only through the configured number of trusted proxies (`app.ts`, `TRUST_PROXY_HOPS`). |  |
| V15.3.5 | 2 | Met | TypeScript in strict mode, zod types at the boundary, and `eqeqeq` enforced by ESLint (`tooling/lint/config.mjs`). |  |
| V15.3.6 | 2 | Met | Bodies are parsed into plain objects and strict schemas refuse unknown keys such as `__proto__`. |  |
| V15.3.7 | 2 | Met | Each value is read from one source (body, query or path) by its schema; a repeated query parameter becomes an array and is refused as invalid (`common/pagination.ts`). |  |

### V16 Security Logging and Error Handling

**V16.1 Security Logging Documentation**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V16.1.1 | 2 | Gap | No log inventory. The audit log is documented (ADR 0005, `docs/api/audit-inventory.json`); application logs are not. | G4 |

**V16.2 General Logging**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V16.2.1 | 2 | Met | Audit rows record when, who (user and organisation), what and the subject, with the request id (ADR 0005); error logs carry the request id, method and path (`common/problem.filter.ts`). |  |
| V16.2.2 | 2 | Met | Times are `timestamptz` from the database clock and written in ISO 8601 with an offset; containers use the host's synchronised clock. |  |
| V16.2.3 | 2 | Gap | Needs the log inventory of V16.1.1. | G4 |
| V16.2.4 | 2 | Gap | Application logs are plain text from the framework logger, not a structured format. | G4 |
| V16.2.5 | 2 | Met | Passwords, codes and keys are never logged; the development sender logs codes only outside production, where it is refused (ADR 0007). |  |

**V16.3 Security Events**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V16.3.1 | 2 | Gap | Sign-ins, failed sign-ins, lockouts and second-factor failures are not logged. Enabling and disabling an authenticator and using a recovery code are audited. | G4 |
| V16.3.2 | 2 | Gap | Refused requests (401, 403) are not logged in general; only the officer's and admin's refused decisions are audited (`verification_case.decision_refused`, `product.decision_refused`). | G4 |
| V16.3.3 | 2 | Gap | Privileged actions are audited (TC-PLT-45); attempts to bypass controls (validation, limits, the verification lock) are not logged. | G4 |
| V16.3.4 | 2 | Met | Unexpected errors are logged with the request id (`common/problem.filter.ts`); lost database and Redis connections are logged (`db/database.service.ts`, `redis/redis.service.ts`). |  |

**V16.4 Log Protection**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V16.4.1 | 2 | Gap | Log lines include the request path as text; with a structured format values would be escaped. | G4 |
| V16.4.2 | 2 | Met | The audit log is append-only, cannot be truncated and is hash-chained with a tamper check (migrations 09 and 16, `/admin/audit`). Application logs go to CloudWatch in staging (ADR 0006). |  |
| V16.4.3 | 2 | Gap | Application logs go to CloudWatch from staging on; no staging yet. | Staging |

**V16.5 Error Handling**

| Control | Level | Status | Evidence or reason | Closes in |
|---|---|---|---|---|
| V16.5.1 | 2 | Met | Errors are problem+json with a generic title and the request id; no stack traces, queries or secrets (`common/problem.filter.ts`, `common/errors.test.ts`). |  |
| V16.5.2 | 2 | Met | When ClamAV or storage is down, uploads wait and are never served unchecked; `/readyz` reports a missing dependency (`documents/checker.ts`, `health/health.test.ts`). |  |
| V16.5.3 | 2 | Met | Fail closed: a route with no access rule gets 403; any error rolls the request's transaction back (`common/access.ts`, `db/transaction.interceptor.ts`). |  |

### V17 WebRTC

All 7 level 1 and 2 controls (V17.1.1, V17.2.1, V17.2.2, V17.2.3, V17.2.4, V17.3.1, V17.3.2): Not applicable. No WebRTC.
