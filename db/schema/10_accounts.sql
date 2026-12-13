-- Accounts and sign-in (ADR 0007): the 18+ declaration as a consent purpose (NFR-CMP-10) and
-- authenticator-app factors with recovery codes (NFR-SEC-03). Sessions, one-time codes and attempt
-- counters live in Redis, not here.

-- "I am 18 or older" is recorded like every other consent: versioned, timed, append-only (NFR-CMP-01).
ALTER TABLE identity.consents DROP CONSTRAINT consents_purpose_check;
ALTER TABLE identity.consents ADD CONSTRAINT consents_purpose_check CHECK (purpose IN
  ('terms', 'privacy', 'marketing_sms', 'marketing_email', 'ai_assistant', 'age_18'));

-- One authenticator app per user. The secret is encrypted by the API with a key from the secret store;
-- the database never holds it in the clear. confirmed_at stays null until the user enters a first code.
-- last_step is the last accepted 30-second step, so a code cannot be used twice.
CREATE TABLE identity.mfa_factors (
  user_id       uuid PRIMARY KEY REFERENCES identity.users,
  kind          text NOT NULL DEFAULT 'totp' CHECK (kind = 'totp'),
  secret_cipher bytea NOT NULL,
  key_version   int NOT NULL DEFAULT 1 CHECK (key_version > 0),
  confirmed_at  timestamptz,
  last_step     bigint,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Single-use recovery codes, stored hashed. A used code keeps its row with used_at set.
CREATE TABLE identity.mfa_recovery_codes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES identity.users,
  code_hash  text NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, code_hash)
);
CREATE INDEX mfa_recovery_codes_unused ON identity.mfa_recovery_codes (user_id) WHERE used_at IS NULL;

-- Signed-in users manage their own factor; sign-in (app_service) checks it.
GRANT SELECT, INSERT, UPDATE, DELETE ON identity.mfa_factors, identity.mfa_recovery_codes TO app_user, app_service;

ALTER TABLE identity.mfa_factors ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.mfa_recovery_codes ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_all ON identity.mfa_factors FOR ALL TO app_service USING (true) WITH CHECK (true);
CREATE POLICY service_all ON identity.mfa_recovery_codes FOR ALL TO app_service USING (true) WITH CHECK (true);
CREATE POLICY user_all ON identity.mfa_factors FOR ALL TO app_user
  USING (user_id = platform.current_user_id()) WITH CHECK (user_id = platform.current_user_id());
CREATE POLICY user_all ON identity.mfa_recovery_codes FOR ALL TO app_user
  USING (user_id = platform.current_user_id()) WITH CHECK (user_id = platform.current_user_id());
