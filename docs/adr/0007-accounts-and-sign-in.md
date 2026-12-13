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

How it works:
- **Sessions** live in Redis (Architecture 2) under the SHA-256 of a random token. The token travels in the `__Host-mercado_session` cookie (`HttpOnly`, `Secure`, `SameSite=Lax`, host-only), so a copy of Redis cannot be replayed as cookies. Roles and memberships are read from the database on every request, so a removed membership or a suspended account takes effect at once; a suspended account's sessions end.
- **CSRF:** each session has its own token. Sign-in returns it in the body, and every POST, PUT, PATCH and DELETE from a session must send it as `X-CSRF-Token` (DB spec 10.1), or gets 403. Requests with no session need none.
- **Idle limit:** a session that has acted for an organisation (`X-Organisation-Id`) or on a staff route counts as console use. From then on it ends after 30 minutes with no allowed request, on any route (FR-PLT-05). A shopping-only session runs to its absolute lifetime. A refused request is not activity.
- **Sign out:** `POST /auth/logout` ends the current session. The spec has no route for "sign out everywhere" (FR-PLT-05), so the same route takes an optional body `{"everywhere": true}` that ends every session of the user.
- **Database access before sign-in:** as ADR 0003 already states, the unauthenticated auth routes (register, codes, sign-in, reset) run as `app_service`, because `app_public` reads no user rows. They declare a fifth access marker, `@PublicAuth`, which needs no session and selects `app_service`. Only the auth module uses it, and a test keeps it off every other route.
- **One-time codes** are 6 digits, stored hashed in Redis, single use, with an expiry and an attempt limit.
- **Passwords** are hashed with scrypt (Node's built-in implementation).
- **Messages:** SMS and email go through a sender interface. Until the SMS gateway is chosen (Project Plan, Sprint 1), a development sender records messages instead of sending them.

Starting values, all configuration (the API spec leaves limits to load testing):

| Setting | Value |
|---|---|
| Code length, lifetime, wrong guesses before it is void | 6 digits, 10 minutes, 5 |
| Codes per phone or email | 1 a minute, 5 an hour |
| Failed passwords before a 15-minute lockout | 5 per account |
| Session lifetime, idle limit on console and enterprise | 30 days, 30 minutes (`SESSION_LIFETIME_MINUTES`, `SESSION_CONSOLE_IDLE_MINUTES`) |
| Minimum password length | 10 characters |
| Rwandan mobile numbers | +250 7x xxx xxxx; MTN (78, 79) and Airtel (72, 73) prefixes |

## Consequences

- Registration with an email only and no phone is possible (FR-PLT-01). Such a user has no verified phone until they add one. Email verification is not in the documents and is not built.
- The privacy notice (NFR-CMP-02) needs approved English and Kinyarwanda text. Until counsel provides it, the web app ships a versioned English placeholder and no Kinyarwanda version, and the gap is reported in the sprint demo.
- TOTP secrets are stored encrypted, with the key in the secret store (the `mfa` key joins the secrets in ADR 0006).
