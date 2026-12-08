-- Tamper-evident audit hashes (NFR-SEC-06, TC-NFR-SEC-06; ADR 0005).
-- The hash in 06_platform.sql could not be recomputed reliably: it read occurred_at in the session's time
-- zone, joined fields without separators and left actor_org_id out. audit_first_break() only compared links,
-- so a row whose content changed still looked intact. Each row's hash is now a fixed function of its stored
-- columns, and the check recomputes it.

-- One field of the hash input: '~' for NULL, otherwise its length, a colon and the value, so no two
-- different rows can produce the same input by moving text from one field into the next.
CREATE FUNCTION platform.audit_field(p_value text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN p_value IS NULL THEN '~' ELSE length(p_value)::text || ':' || p_value END
$$;

-- The hash of one audit row. Time is written in UTC to the microsecond, so the session time zone
-- cannot change it; jsonb prints in one canonical form, so details hash the same however they were sent.
CREATE FUNCTION platform.audit_row_hash(
  p_prev_hash bytea, p_occurred_at timestamptz, p_actor_user_id uuid, p_actor_org_id uuid,
  p_action text, p_subject_type text, p_subject_id uuid, p_details jsonb
) RETURNS bytea
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT sha256(convert_to(
    'audit-v2|' ||
    platform.audit_field(encode(p_prev_hash, 'hex')) ||
    platform.audit_field(to_char(p_occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) ||
    platform.audit_field(p_actor_user_id::text) ||
    platform.audit_field(p_actor_org_id::text) ||
    platform.audit_field(p_action) ||
    platform.audit_field(p_subject_type) ||
    platform.audit_field(p_subject_id::text) ||
    platform.audit_field(p_details::text),
    'UTF8'))
$$;

-- Replaces the 06 trigger function. The database sets the time, so a caller cannot backdate a row.
-- SECURITY DEFINER as in 07_rls.sql: app_user may insert but not read the log, and the trigger must read
-- the previous row's hash.
CREATE OR REPLACE FUNCTION platform.audit_chain() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_prev bytea;
BEGIN
  PERFORM pg_advisory_xact_lock(727001);
  SELECT row_hash INTO v_prev FROM platform.audit_log ORDER BY id DESC LIMIT 1;
  NEW.occurred_at := now();
  NEW.prev_hash := v_prev;
  NEW.row_hash := platform.audit_row_hash(v_prev, NEW.occurred_at, NEW.actor_user_id, NEW.actor_org_id,
                                          NEW.action, NEW.subject_type, NEW.subject_id, NEW.details);
  RETURN NEW;
END $$;

-- The first row whose link to its predecessor is wrong or whose own hash does not match its content;
-- NULL when the chain is intact. Removing the newest rows leaves no break: ADR 0005 covers anchoring.
CREATE OR REPLACE FUNCTION platform.audit_first_break() RETURNS bigint
LANGUAGE sql STABLE AS $$
  SELECT id FROM (
    SELECT id, prev_hash, row_hash,
           lag(row_hash) OVER (ORDER BY id) AS expected_prev,
           platform.audit_row_hash(prev_hash, occurred_at, actor_user_id, actor_org_id,
                                   action, subject_type, subject_id, details) AS expected_hash
      FROM platform.audit_log
  ) t
  WHERE prev_hash IS DISTINCT FROM expected_prev OR row_hash IS DISTINCT FROM expected_hash
  ORDER BY id LIMIT 1
$$;
