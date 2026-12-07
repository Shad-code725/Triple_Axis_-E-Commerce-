-- Append-only audit log with a hash chain: each row's hash covers the previous row's hash.
CREATE TABLE platform.audit_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  actor_user_id uuid,
  actor_org_id  uuid,
  action        text NOT NULL,
  subject_type  text NOT NULL,
  subject_id    uuid,
  details       jsonb NOT NULL DEFAULT '{}',
  prev_hash     bytea,
  row_hash      bytea NOT NULL
);
CREATE INDEX audit_subject ON platform.audit_log (subject_type, subject_id, id DESC);
CREATE INDEX audit_actor   ON platform.audit_log (actor_user_id, id DESC);

CREATE FUNCTION platform.audit_chain() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_prev bytea;
BEGIN
  PERFORM pg_advisory_xact_lock(727001);
  SELECT row_hash INTO v_prev FROM platform.audit_log ORDER BY id DESC LIMIT 1;
  NEW.prev_hash := v_prev;
  NEW.row_hash := sha256(convert_to(
    COALESCE(encode(v_prev, 'hex'), '') || NEW.occurred_at::text ||
    COALESCE(NEW.actor_user_id::text, '') || NEW.action || NEW.subject_type ||
    COALESCE(NEW.subject_id::text, '') || NEW.details::text, 'UTF8'));
  RETURN NEW;
END $$;
CREATE TRIGGER audit_chain_before BEFORE INSERT ON platform.audit_log
  FOR EACH ROW EXECUTE FUNCTION platform.audit_chain();
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON platform.audit_log
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();

-- Returns the id of the first row whose link to its predecessor is broken, or NULL if intact.
CREATE FUNCTION platform.audit_first_break() RETURNS bigint
LANGUAGE sql STABLE AS $$
  SELECT id FROM (
    SELECT id, prev_hash, lag(row_hash) OVER (ORDER BY id) AS expected FROM platform.audit_log
  ) t
  WHERE prev_hash IS DISTINCT FROM expected
  ORDER BY id LIMIT 1
$$;

-- Transactional outbox: written in the same transaction as the change, published by a worker.
CREATE TABLE platform.outbox (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  aggregate_type text NOT NULL,
  aggregate_id   uuid NOT NULL,
  event_type     text NOT NULL,
  payload        jsonb NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  published_at   timestamptz
);
CREATE INDEX outbox_unpublished ON platform.outbox (id) WHERE published_at IS NULL;

CREATE TABLE platform.notifications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES identity.users,
  kind       text NOT NULL,
  channel    text NOT NULL CHECK (channel IN ('in_app', 'sms', 'email')),
  template   text NOT NULL,
  params     jsonb NOT NULL DEFAULT '{}',
  status     text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'read')),
  attempts   int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz
);
CREATE INDEX notifications_queue ON platform.notifications (created_at) WHERE status = 'queued';
CREATE INDEX notifications_user  ON platform.notifications (user_id, created_at DESC);

CREATE TABLE platform.notification_preferences (
  user_id uuid NOT NULL REFERENCES identity.users,
  kind    text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('in_app', 'sms', 'email')),
  enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY (user_id, kind, channel)
);

CREATE TABLE platform.assistant_sessions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES identity.users,
  org_id     uuid REFERENCES identity.organisations,
  assistant  text NOT NULL CHECK (assistant IN ('shopping', 'business')),
  started_at timestamptz NOT NULL DEFAULT now()
);

-- Content is stored after redaction only (see the data protection design).
CREATE TABLE platform.assistant_messages (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id       uuid NOT NULL REFERENCES platform.assistant_sessions,
  role             text NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
  content_redacted text NOT NULL,
  tool_name        text,
  tokens_in        int CHECK (tokens_in >= 0),
  tokens_out       int CHECK (tokens_out >= 0),
  latency_ms       int CHECK (latency_ms >= 0),
  feedback         smallint CHECK (feedback IN (-1, 1)),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX assistant_messages_session ON platform.assistant_messages (session_id, id);

CREATE TABLE platform.settings (
  setting_key   text PRIMARY KEY,
  setting_value jsonb NOT NULL,
  updated_by    uuid REFERENCES identity.users,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO platform.settings (setting_key, setting_value) VALUES
  ('order.accept_window_hours', '24'),
  ('order.auto_complete_days', '3'),
  ('stock.reservation_minutes', '10'),
  ('trust.half_life_days', '180'),
  ('vat.rate_bp', '1800'),
  ('auction.extend_window_sec', '120'),
  ('verification.sla_hours', '24');
