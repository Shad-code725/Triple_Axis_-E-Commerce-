-- Stored responses for Idempotency-Key replays (ADR 0004, DB spec 10.1).
-- A row is written in the same transaction as the change it protects; a failed request rolls back with it.
CREATE TABLE platform.idempotency_keys (
  user_id         uuid NOT NULL REFERENCES identity.users,
  idempotency_key uuid NOT NULL,
  route           text NOT NULL,
  request_hash    text NOT NULL,
  response_status int CHECK (response_status BETWEEN 100 AND 599),
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  PRIMARY KEY (user_id, idempotency_key),
  CHECK (expires_at > created_at)
);
CREATE INDEX idempotency_keys_expiry ON platform.idempotency_keys (expires_at);

GRANT SELECT, INSERT, UPDATE ON platform.idempotency_keys TO app_user, app_service;
GRANT DELETE ON platform.idempotency_keys TO app_service;

ALTER TABLE platform.idempotency_keys ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_all ON platform.idempotency_keys FOR ALL TO app_service USING (true) WITH CHECK (true);
CREATE POLICY user_all ON platform.idempotency_keys FOR ALL TO app_user
  USING (user_id = platform.current_user_id()) WITH CHECK (user_id = platform.current_user_id());
