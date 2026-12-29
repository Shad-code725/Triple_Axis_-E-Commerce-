# ADR 0007: Accounts, sign-in and sessions

- Status: Accepted
- Date: 2026-12-13
- Decided by: product team, at the start of Sprint 2
- Implements: FR-PLT-01 to 05, NFR-SEC-03, NFR-CMP-01, NFR-CMP-02, NFR-CMP-04, NFR-CMP-10; tests TC-PLT-01 to 04
- Follows: ADR 0003 (row-level security), ADR 0004 (API conventions, "Not in this ADR")

## Context

The documents leave four points open or in tension:
- The Architecture document (5.1, Controls) says sign-in is "one-time password by SMS or email". FR-PLT-03 (password reset) and `identity.users.password_hash` imply passwords.
- FR-PLT-01 has a user choose one of four account types, but `identity.users` has no type and organisations are created through `POST /organisations`.
- NFR-CMP-10 limits accounts to people aged 18 and over. The schema stores no birth date, and NFR-CMP-04 limits collection to what a feature needs.
- NFR-SEC-03 requires multi-factor sign-in for admins and offers it to sellers and enterprise admins, without naming a method.

## Decision

| Question | Choice |
|---|---|
| Sign-in | Phone or email plus a password. One-time codes verify the phone at sign-up (FR-PLT-02) and reset the password (FR-PLT-03) |
| Account type | Registration for a business buyer, enterprise or seller also creates the organisation, unverified, with the user as owner. A shopper gets no organisation |
| Age | A required "I am 18 or older" declaration, stored as a versioned consent row with purpose `age_18`. No birth date is kept |
| Second factor | Authenticator app (TOTP, RFC 6238) with single-use recovery codes. Required for admins, offered to owners of seller and enterprise organisations |
| An admin's first authenticator | The right password gives no session, only a setup-only ticket. Setting up the authenticator and entering its first code finishes the sign-in. No admin session ever exists without a second factor |
| Adding members | The owner invites an existing account by phone or email with a role. The membership stays `invited`, and gives no access, until that person accepts it. Nobody joins an organisation without agreeing |

How it works:
- **Sessions** live in Redis (Architecture 2) under the SHA-256 of a random token. The token travels in the `__Host-mercado_session` cookie (`HttpOnly`, `Secure`, `SameSite=Lax`, host-only), so a copy of Redis cannot be replayed as cookies. Roles and memberships are read from the database on every request, so a removed membership or a suspended account takes effect at once; a suspended account's sessions end.
- **CSRF:** each session has its own token. Sign-in returns it in the body, and every POST, PUT, PATCH and DELETE from a session must send it as `X-CSRF-Token` (DB spec 10.1), or gets 403. Requests with no session need none.
- **Idle limit:** a session that has acted for an organisation (`X-Organisation-Id`) or on a staff route counts as console use. From then on it ends after 30 minutes with no allowed request, on any route (FR-PLT-05). A shopping-only session runs to its absolute lifetime. A refused request is not activity.
- **Sign out:** `POST /auth/logout` ends the current session. The spec has no route for "sign out everywhere" (FR-PLT-05), so the same route takes an optional body `{"everywhere": true}` that ends every session of the user.
- **Registration** (`POST /auth/register`) takes the account type, a name, a Rwandan mobile number or an email (or both), a password, the organisation name for business types, the terms and privacy versions the user was shown, `age_18: true` and optional marketing choices. Nothing else is accepted (NFR-CMP-04). It answers 201 with the user and organisation IDs and does not sign the user in. A phone or email already in use is refused with `already_registered`, which tells the caller the address is registered; TC-PLT-01 needs the refusal. A new seller organisation starts on the `starter` tier, because the schema needs a tier and the commission tiers are still an open question in the SRS.
- **Consents at sign-up:** `terms`, `privacy` and `age_18` rows are written with the current versions (`TERMS_VERSION`, `PRIVACY_VERSION`); a sign-up showing an older version is refused with `stale_version`. Marketing rows are written only when the user made a choice. Until counsel provides the texts the versions are `draft`.
- **Phone verification:** `POST /auth/otp/request` answers 202 whether or not the number belongs to an account waiting for verification, and counts against the send limit either way, so it cannot be used to find who is registered. `POST /auth/otp/verify` marks the phone verified or answers 422 `invalid_code`.
- **Sign-in** (`POST /auth/login`) takes a phone or an email and the password. It answers 200 with the user ID, the session's CSRF token and the expiry, and sets the cookie. A wrong password, an unknown account and a suspended account get the same 401. A locked account gets 429 with `Retry-After` before the password is checked. A session already on the request is ended first.
- **Password reset:** `POST /auth/password/reset-request` sends a reset code by SMS to a phone or by email to an email address. It answers 202 whether or not an account matches, and counts against the send limit either way. `POST /auth/password/reset` takes the same phone or email, the code and the new password; the spec's "reset token" is that code. It sets the password, ends every session of the account and lifts any lockout. A wrong, expired, reused or phone-verification code gets 422 `invalid_code`.
- **Profile and consents:** `GET /me` returns the profile, active memberships, staff roles and the session's CSRF token, so a reloaded page can carry on. `PATCH /me` changes name, locale, phone or email with `If-Match`; at least one of phone and email must remain, and a changed phone number is unverified again (migration 11 clears the stamp in the database). `POST /me/consents` adds a row at the current version; marketing and assistant consents can be granted and withdrawn, while terms and privacy can only be accepted again, because withdrawing them means closing the account (NFR-CMP-03, R2).
- **Organisations and members:** `POST /organisations` creates a business or enterprise organisation, unverified and never a seller (a seller signs up as one), with the caller as owner; it runs through the definer function `identity.create_organisation`, because `app_user` may not insert organisations (migration 12). The other organisation routes act on the organisation in `X-Organisation-Id`, and the `{id}` in the path must be that organisation, or the answer is 403.
  - `POST /organisations/{id}/members` takes a phone or an email, a role and an optional spend limit (integer RWF). An unknown contact is refused with `no_account`, which tells an owner whether a contact has an account; only owners can ask, and every invitation is audited. There is no message to the invitee yet: they see the invitation in the app until the notification module is built.
  - Two routes the spec does not list (`docs/api/additions.json`): `GET /me/invitations`, and `POST /me/invitations/{membership_id}/accept` or `/decline`. Accepting makes the membership active; declining sets it to removed. Both run through definer functions that change the status of the caller's own open invitation and nothing else.
  - `PATCH /organisations/{id}/members/{membership_id}` changes the role or the spend limit with `If-Match`; as there is no single-member read, each member in the list carries its `etag`. `DELETE` sets the status to removed, which also withdraws an open invitation, and a removed person can be invited again. Removed members are left out of the list.
  - An organisation keeps at least one active owner: the last one can neither step down nor be removed (403).
  - Roles must fit the organisation (`identity.role_fits`, a trigger in migration 12): a seller holds owner, manager, stock_clerk, finance, buyer and accountant (DB spec section 11 names the first four as seller roles; a seller is a business, so it may buy); a buying business holds owner, buyer and accountant (FR-B2B-11); an enterprise holds owner, requester, approver, procurement_officer and finance_viewer.
  - Row-level security now backs the Caller column: only an active owner may insert or change memberships, and only an owner or manager may change the organisation's profile.
  - Organisation creation, profile changes, invitations, answers, role and limit changes and removals are audited (FR-PLT-45).
- **Second factor:** these routes are not in the spec's catalogue and are listed in `docs/api/additions.json`.
  - With a confirmed authenticator, `POST /auth/login` sets no cookie and answers `{"second_factor": "required", "ticket", "ticket_expires_at"}`. `POST /auth/mfa/verify` takes the ticket and either a code from the app or one recovery code, and starts the session.
  - An admin without an authenticator gets `"second_factor": "setup_required"` instead, with a ticket that works only on `POST /auth/mfa/setup` (a new secret and an `otpauth://` link for a QR code) and `POST /auth/mfa/setup/confirm` (the first code). Confirming starts the session and returns the recovery codes. This is TC-NFR-SEC-03's "sign-in as an admin without a second factor is refused": the password alone never gives an admin a session.
  - Tickets live in Redis for 10 minutes, are used once, and allow 5 wrong codes. Every wrong code also counts towards the account's password lockout, so guessing ends in a 429 with `Retry-After`.
  - Codes follow RFC 6238 (SHA-1, 6 digits, 30 seconds), with one step of clock drift either way. The last accepted step is stored, so a code cannot be used twice.
  - A session records whether it passed a second factor. Staff routes refuse an admin whose session did not, for instance one signed in before the admin role was granted.
  - Signed-in users manage their own authenticator under `/me/mfa`: status, setup, confirm (which also marks the current session), new recovery codes (with a code from the app), and turning it off (with a code; refused for admins). Wrong codes there count towards the same lockout.
  - Recovery codes: 10, each 10 characters without look-alike letters, shown once and stored with scrypt and a random salt each, like passwords (since 28 December 2026; codes stored before as SHA-256 salted with the user id still work once until replaced). Using one is audited.
  - Secrets are encrypted with AES-256-GCM under `MFA_ENCRYPTION_KEY` (the `mfa-key` secret, ADR 0006), with the user id as associated data. `MFA_KEY_VERSION` is stored with each row. Outside production a fixed development key is used; production refuses to start without a key.
  - Turning an authenticator on or off, replacing recovery codes and using one are audited (FR-PLT-45).
- **Web screens** (`apps/web`, route group `(auth)`): `/sign-up`, `/verify-phone`, `/sign-in` (with the second-factor and first-authenticator steps) and `/reset-password`, plus `/privacy` and `/terms`.
  - The browser calls the API on the same origin under `/api/v1`, so the host-only session cookie belongs to the web site. In staging and production the load balancer routes `/api/v1/*` to the API service; locally `next.config.ts` rewrites the path to `API_URL`. The rewrite is for development only: requests through it reach the API from the web server's address, so every visitor would share one per-IP bucket.
  - Sign-up shows the privacy notice before the consent boxes and sends the notice version shown. The terms box, the 18+ box and the two marketing boxes are separate; marketing is unticked and sent only when ticked (NFR-CMP-10). Only the organisation name changes with the account type (NFR-CMP-04).
  - The notice is a draft in English that lists only what sign-up collects and why, at version `draft` (`apps/web/lib/privacy-notice.ts`). The Kinyarwanda button says the approved translation is coming; no Kinyarwanda text is written until counsel provides it. TC-NFR-CMP-02 cannot pass until both approved texts are in.
  - A browser that is still signed in must send its session's CSRF token even on these screens; the client reads it from `GET /me` and retries once when a POST without it is refused.
  - After sign-in the user goes to `next` only if it is a path on this site.
  - Every control is at least 44 px tall and nothing scrolls sideways at 360 px (TC-INT-01). Playwright tests in `apps/web/e2e` run the screens against the local environment in CI, reading codes from the development sender's log.
- **Database access before sign-in:** as ADR 0003 already states, the unauthenticated auth routes (register, codes, sign-in, reset) run as `app_service`, because `app_public` reads no user rows. They declare a fifth access marker, `@PublicAuth`, which needs no session and selects `app_service`. Only the auth module uses it, and a test keeps it off every other route.
- **One-time codes** are 6 digits from a secure random source, stored in Redis as a salted SHA-256 hash, single use, with an expiry and a limit on wrong guesses. A new code replaces the previous one for the same purpose and address. The send limits count every purpose together for one phone or email.
- **Wrong passwords** are counted per account. Reaching the limit locks sign-in for the lockout period, whatever password is sent; a successful sign-in clears the count and a password reset lifts the lock.
- **Request limits:** every route counts against a per-IP bucket and, when a session cookie is sent, a per-session bucket, in one-minute windows (DB spec 10.1). Auth routes have a tighter bucket. Responses carry `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`; a 429 adds `Retry-After`. Behind a load balancer `TRUST_PROXY_HOPS` says how many proxies to trust for the client address.
- **Passwords** are hashed with scrypt (Node's built-in implementation). Since 28 December 2026 the cost is N=2^15, r=8, p=3, an OWASP Password Storage Cheat Sheet setting (ASVS V11.4.2; it was p=1). The cost is stored with each hash, and a hash made at a lower cost is replaced at the next successful sign-in.
- **Messages:** SMS and email go through a sender interface that takes a template name and parameters; the wording belongs to the real sender. Until the SMS gateway is chosen (Project Plan, Sprint 1), a development sender logs messages instead of sending them. In production the API refuses to start unless `MESSAGE_SENDER` is set, so the development sender is only used where it was chosen on purpose.

Starting values, all configuration (the API spec leaves limits to load testing):

| Setting | Value |
|---|---|
| Code length, lifetime, wrong guesses before it is void | 6 digits, 10 minutes (`OTP_TTL_MINUTES`), 5 (`OTP_MAX_ATTEMPTS`) |
| Codes per phone or email | 1 a minute, 5 an hour (`OTP_SENDS_PER_MINUTE`, `OTP_SENDS_PER_HOUR`) |
| Failed passwords before a 15-minute lockout | 5 per account (`PASSWORD_MAX_FAILURES`, `PASSWORD_LOCKOUT_MINUTES`) |
| Session lifetime, idle limit on console and enterprise | 30 days, 30 minutes (`SESSION_LIFETIME_MINUTES`, `SESSION_CONSOLE_IDLE_MINUTES`) |
| Minimum password length | 10 characters |
| Requests per minute, per IP and per session (until load testing) | 300 on most routes, 20 on auth routes (`RATE_LIMIT_DEFAULT_PER_MINUTE`, `RATE_LIMIT_AUTH_PER_MINUTE`) |
| Rwandan mobile numbers | +250 7x xxx xxxx; MTN (78, 79) and Airtel (72, 73) prefixes |

## Consequences

- Registration with an email only and no phone is possible (FR-PLT-01). Such a user has no verified phone until they add one. Email verification is not in the documents and is not built.
- The privacy notice (NFR-CMP-02) needs approved English and Kinyarwanda text. Until counsel provides it, the web app ships a versioned English draft and no Kinyarwanda version, TC-NFR-CMP-02 stays open, and the gap is reported in the sprint demo. When the texts arrive, raise `PRIVACY_VERSION` in both the API and the web app together, or sign-up is refused as `stale_version`.
- The terms of use have no text yet; `/terms` says so.
- The route matrix (TC-PLT-04) reads the spec's catalogue from `docs/api/endpoints.json` and the added routes from `docs/api/additions.json`. Every route the API serves must be in one of them with an access rule equal to its Caller column, and is called as every member and staff role.
- Changing an organisation's legal name after it is verified is allowed, as the spec lists it among the profile fields. Whether that should send the organisation back to verification is an open question for the verification work (FR-PLT-07).
- TOTP secrets are stored encrypted, with the key in the secret store (`mfa-key` in the environment module, ADR 0006). Rotating the key means raising `MFA_KEY_VERSION` and re-encrypting the rows; the API holds one key, so that is a one-off job, not built yet.
- An admin's first authenticator is set up on the strength of the password alone. Anyone holding a new admin's password before they enrol could enrol their own app. The enrolment is audited (`mfa.enabled`), and admin roles are granted by hand, so grant the role only when the person is ready to sign in.
- Someone who loses both the app and the recovery codes cannot sign in again on their own. Restoring access is a support process with identity checks, outside this sprint.
