# Sprint 2 (Release R1, accounts and access)

From Project Plan 4.1: registration, OTP, password reset, sessions, roles, row-level security, consent and the privacy notice.
Requirements: FR-PLT-01 to 05, NFR-SEC-03, NFR-CMP-01, NFR-CMP-02, NFR-CMP-04, NFR-CMP-10. Closes with the role matrix and sign-up tests (TC-PLT-01 to 04) passing.
Decisions: ADR 0007.

## Engineering tasks
1. Migration 10: `age_18` consent purpose and the MFA factor table, with schema and RLS checks; the `@PublicAuth` marker that runs auth routes as `app_service` (ADR 0003)
2. Sessions: Redis store, cookie, CSRF token, the real `SessionResolver`, sign out and sign out everywhere, 30-minute idle limit on console and enterprise (FR-PLT-05)
3. Messages and codes: sender interface with a development sender, one-time code service, rate limits on codes and passwords (NFR-SEC-03)
4. Registration and phone verification: `/auth/register`, `/auth/otp/request`, `/auth/otp/verify`, consents and the age declaration (FR-PLT-01, 02, NFR-CMP-01, 04, 10; TC-PLT-01, 02)
5. Sign-in and password reset: `/auth/login`, `/auth/logout`, `/auth/password/*` (FR-PLT-03; TC-PLT-03)
6. Profile and organisations: `/me`, `/me/consents`, organisation members and roles (invite, then accept), and the route matrix (FR-PLT-04; TC-PLT-04)
7. Multi-factor sign-in with an authenticator app and recovery codes; admins set theirs up with a setup-only ticket (NFR-SEC-03; TC-NFR-SEC-03)
8. Web: sign-up, sign-in and reset screens with the privacy notice (NFR-CMP-02, 04, 10; TC-INT-01), with Playwright tests in CI; the notice is an English draft until counsel's texts arrive

## Waiting on others
- SMS gateway choice (Project Plan, Sprint 1): until then codes go to the development sender.
- Privacy notice text in English and Kinyarwanda from counsel (NFR-CMP-02). Until then TC-NFR-CMP-02 cannot pass.
- Terms of use text.
