-- Verification, documents and suspension (Sprint 3, ADR 0008; FR-PLT-07, 08, 13, 43; NFR-SEC-01).
-- The organisation's status follows its verification case; documents pass checks before they count;
-- suspension keeps the status to restore to. Every rule here holds whatever the API does.

-- ---------------------------------------------------------------- configuration
-- ADR 0008: full verification for sellers and enterprises, basic for business buyers. The documents each
-- needs are configuration. "shop_location" is not a file: it is the shop's district and sector on the
-- organisation (FR-PLT-07 "shop location").
INSERT INTO platform.settings (setting_key, setting_value) VALUES
  ('verification.required_documents', '{
     "seller":     ["registration", "tin", "owner_id", "premises_photo", "shop_location"],
     "enterprise": ["registration", "tin", "owner_id", "authorisation_letter"],
     "business":   ["registration", "tin"]
   }');

-- 'seller', 'enterprise' or 'business' (a buying business), as the configuration above names them.
CREATE FUNCTION identity.verification_profile(p_kind text, p_is_seller boolean) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_kind = 'enterprise' THEN 'enterprise' WHEN p_is_seller THEN 'seller' ELSE 'business' END
$$;

CREATE FUNCTION identity.verification_level_for(p_kind text, p_is_seller boolean) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN identity.verification_profile(p_kind, p_is_seller) = 'business' THEN 'basic' ELSE 'full' END
$$;

-- ---------------------------------------------------------------- documents: check state and encryption
-- ADR 0008: an upload is quarantined until the checks pass. Then it is "clean", encrypted under a data key
-- wrapped by the application key (data_key_enc, key_version) in the private bucket, or "refused" with a
-- reason the owner sees. Only a clean document counts towards a case.
ALTER TABLE identity.documents
  ADD COLUMN uploaded_by  uuid REFERENCES identity.users,
  ADD COLUMN content_type text,
  ADD COLUMN size_bytes   bigint CHECK (size_bytes > 0),
  ADD COLUMN scan_status  text NOT NULL DEFAULT 'quarantined' CHECK (scan_status IN ('quarantined', 'clean', 'refused')),
  ADD COLUMN scan_detail  text,
  ADD COLUMN checked_at   timestamptz,
  ADD COLUMN data_key_enc bytea,
  ADD COLUMN key_version  int,
  ADD CONSTRAINT documents_clean_is_encrypted CHECK (
    scan_status <> 'clean' OR (data_key_enc IS NOT NULL AND key_version IS NOT NULL AND checked_at IS NOT NULL)),
  ADD CONSTRAINT documents_refusal_explained CHECK (scan_status <> 'refused' OR (scan_detail IS NOT NULL AND checked_at IS NOT NULL));

-- ---------------------------------------------------------------- cases
ALTER TABLE identity.verification_cases
  ADD COLUMN submitted_by uuid REFERENCES identity.users;

-- One open case per organisation.
CREATE UNIQUE INDEX verification_cases_one_open ON identity.verification_cases (organisation_id)
  WHERE status IN ('pending', 'needs_info');

-- What happened to a case, in order: submitted, more information asked for, resubmitted, approved,
-- rejected. Append-only; written by the trigger below, never by the API.
CREATE TABLE identity.verification_case_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  case_id     uuid NOT NULL REFERENCES identity.verification_cases,
  action      text NOT NULL CHECK (action IN ('submitted', 'info_requested', 'resubmitted', 'approved', 'rejected')),
  actor_id    uuid REFERENCES identity.users,
  reason      text,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX verification_case_events_case ON identity.verification_case_events (case_id, id);
CREATE TRIGGER verification_case_events_append_only BEFORE UPDATE OR DELETE ON identity.verification_case_events
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();

CREATE FUNCTION identity.is_staff(p_user uuid, p_role text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM identity.staff_roles WHERE user_id = p_user AND role = p_role)
$$;

-- The required items a case still lacks: document types with no document that passed the checks, and
-- "shop_location" while a seller has no district and sector.
-- Runs with the caller's rights, so an owner learns this about their own cases only.
CREATE FUNCTION identity.missing_documents(p_case uuid) RETURNS text[]
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(array_agg(req ORDER BY ord), '{}')
    FROM identity.verification_cases c
    JOIN identity.organisations o ON o.id = c.organisation_id
    CROSS JOIN LATERAL jsonb_array_elements_text(
      (SELECT setting_value FROM platform.settings WHERE setting_key = 'verification.required_documents')
        -> identity.verification_profile(o.kind, o.is_seller)) WITH ORDINALITY AS r(req, ord)
   WHERE c.id = p_case
     AND CASE WHEN req = 'shop_location' THEN o.district IS NULL OR o.sector IS NULL
              ELSE NOT EXISTS (SELECT 1 FROM identity.documents d
                                WHERE d.case_id = c.id AND d.doc_type = req AND d.scan_status = 'clean') END
$$;

-- The case's rules (DB spec 7, state machines): pending or needs_info, then approved or rejected.
--   submit:   only while the organisation is unverified or rejected, at the level that fits it
--   decide:   by a verification officer; a rejection and a request for information carry a reason;
--             approval needs every required item (ADR 0008)
--   resubmit: needs_info back to pending, with a new due time
--   approved and rejected cases never change again
CREATE FUNCTION identity.verification_case_rules() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  o record;
  sla_hours numeric;
BEGIN
  SELECT kind, is_seller, verification_status INTO o FROM identity.organisations WHERE id = NEW.organisation_id;
  SELECT (setting_value #>> '{}')::numeric INTO sla_hours FROM platform.settings WHERE setting_key = 'verification.sla_hours';

  IF TG_OP = 'INSERT' THEN
    IF NEW.level <> identity.verification_level_for(o.kind, o.is_seller) THEN
      RAISE EXCEPTION 'level % does not fit this organisation', NEW.level USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'pending' AND o.verification_status NOT IN ('unverified', 'rejected') THEN
      RAISE EXCEPTION 'cannot submit a case while the organisation is %', o.verification_status USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.submitted_by IS NULL THEN NEW.submitted_by := platform.current_user_id(); END IF;
    IF NEW.due_at IS NULL THEN NEW.due_at := NEW.submitted_at + make_interval(hours => sla_hours::int); END IF;
  ELSE
    IF OLD.status IN ('approved', 'rejected') THEN
      RAISE EXCEPTION 'a decided case cannot change' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.organisation_id <> OLD.organisation_id OR NEW.level <> OLD.level OR NEW.submitted_at <> OLD.submitted_at
       OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by THEN
      RAISE EXCEPTION 'only the status and decision of a case change' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = OLD.status THEN
      RAISE EXCEPTION 'the case is already %', OLD.status USING ERRCODE = 'check_violation';
    END IF;
    IF NOT ((OLD.status = 'pending' AND NEW.status IN ('needs_info', 'approved', 'rejected'))
            OR (OLD.status = 'needs_info' AND NEW.status IN ('pending', 'rejected'))) THEN
      RAISE EXCEPTION 'a case cannot go from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'pending' THEN
      -- Resubmitted: back in the queue with a new service-level clock.
      NEW.decided_at := NULL; NEW.decided_by := NULL; NEW.decision_reason := NULL;
      NEW.due_at := now() + make_interval(hours => sla_hours::int);
    END IF;
  END IF;

  IF NEW.status IN ('needs_info', 'approved', 'rejected') THEN
    IF NEW.decided_by IS NULL OR NOT identity.is_staff(NEW.decided_by, 'verification_officer') THEN
      RAISE EXCEPTION 'permission denied: only a verification officer decides a case' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.decided_at IS NULL THEN NEW.decided_at := now(); END IF;
    IF NEW.status IN ('needs_info', 'rejected') AND coalesce(btrim(NEW.decision_reason), '') = '' THEN
      RAISE EXCEPTION 'a % case needs a written reason', NEW.status USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'approved' AND TG_OP = 'UPDATE' AND cardinality(identity.missing_documents(NEW.id)) > 0 THEN
      RAISE EXCEPTION 'cannot approve: missing %', array_to_string(identity.missing_documents(NEW.id), ', ')
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER verification_case_rules BEFORE INSERT OR UPDATE ON identity.verification_cases
  FOR EACH ROW EXECUTE FUNCTION identity.verification_case_rules();

-- The organisation's status follows its case (FR-PLT-08), and every change is written to the history.
-- A suspended organisation keeps "suspended"; the decision becomes the status it returns to on restore.
CREATE FUNCTION identity.verification_case_follow() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  next_status text := CASE NEW.status WHEN 'approved' THEN 'verified' WHEN 'rejected' THEN 'rejected' ELSE 'pending' END;
  act text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO identity.verification_case_events (case_id, action, actor_id, occurred_at)
    VALUES (NEW.id, 'submitted', NEW.submitted_by, NEW.submitted_at);
    act := CASE NEW.status WHEN 'approved' THEN 'approved' WHEN 'rejected' THEN 'rejected' WHEN 'needs_info' THEN 'info_requested' END;
  ELSE
    act := CASE NEW.status WHEN 'approved' THEN 'approved' WHEN 'rejected' THEN 'rejected'
                           WHEN 'needs_info' THEN 'info_requested' WHEN 'pending' THEN 'resubmitted' END;
  END IF;
  IF act IS NOT NULL THEN
    INSERT INTO identity.verification_case_events (case_id, action, actor_id, reason, occurred_at)
    VALUES (NEW.id, act, CASE WHEN act = 'resubmitted' THEN platform.current_user_id() ELSE NEW.decided_by END,
            NEW.decision_reason, coalesce(NEW.decided_at, now()));
  END IF;

  UPDATE identity.organisations
     SET verification_status = CASE WHEN verification_status = 'suspended' THEN 'suspended' ELSE next_status END,
         status_before_suspension = CASE WHEN verification_status = 'suspended' THEN next_status ELSE NULL END,
         verified_at = CASE WHEN next_status = 'verified' THEN coalesce(NEW.decided_at, now()) ELSE verified_at END,
         updated_at = now()
   WHERE id = NEW.organisation_id;
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------- organisations: suspension
ALTER TABLE identity.organisations
  ADD COLUMN suspended_at timestamptz,
  ADD COLUMN suspended_by uuid REFERENCES identity.users,
  ADD COLUMN suspension_reason text,
  ADD COLUMN status_before_suspension text CHECK (status_before_suspension IN ('unverified', 'pending', 'verified', 'rejected'));

ALTER TABLE identity.users
  ADD COLUMN suspended_at timestamptz,
  ADD COLUMN suspended_by uuid REFERENCES identity.users,
  ADD COLUMN suspension_reason text;

-- Rows suspended before this migration (synthetic data only so far) get a recorded suspension: by the
-- first admin, returning to verified, as suspension applied to verified organisations until now.
UPDATE identity.organisations
   SET suspended_at = updated_at, status_before_suspension = 'verified',
       suspension_reason = 'Suspended before suspensions were recorded (migration 13).',
       suspended_by = (SELECT user_id FROM identity.staff_roles WHERE role = 'admin' ORDER BY granted_at, user_id LIMIT 1)
 WHERE verification_status = 'suspended';
UPDATE identity.users
   SET suspended_at = updated_at,
       suspension_reason = 'Suspended before suspensions were recorded (migration 13).',
       suspended_by = (SELECT user_id FROM identity.staff_roles WHERE role = 'admin' ORDER BY granted_at, user_id LIMIT 1)
 WHERE status = 'suspended';

ALTER TABLE identity.organisations
  ADD CONSTRAINT organisations_suspension_recorded CHECK (
    (verification_status = 'suspended') = (suspended_at IS NOT NULL AND suspended_by IS NOT NULL
                                           AND suspension_reason IS NOT NULL AND status_before_suspension IS NOT NULL));

CREATE TRIGGER verification_case_follow AFTER INSERT OR UPDATE ON identity.verification_cases
  FOR EACH ROW EXECUTE FUNCTION identity.verification_case_follow();

-- ---------------------------------------------------------------- users: suspension
ALTER TABLE identity.users
  ADD CONSTRAINT users_suspension_recorded CHECK (
    (status = 'suspended') = (suspended_at IS NOT NULL AND suspended_by IS NOT NULL AND suspension_reason IS NOT NULL));

-- Every suspension and restore, of an organisation or a person, with its reason (FR-PLT-13). Append-only.
CREATE TABLE identity.suspensions (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  subject_type text NOT NULL CHECK (subject_type IN ('organisation', 'user')),
  subject_id   uuid NOT NULL,
  action       text NOT NULL CHECK (action IN ('suspended', 'restored')),
  reason       text NOT NULL CHECK (btrim(reason) <> ''),
  actor_id     uuid NOT NULL REFERENCES identity.users,
  occurred_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX suspensions_subject ON identity.suspensions (subject_type, subject_id, id);
CREATE TRIGGER suspensions_append_only BEFORE UPDATE OR DELETE ON identity.suspensions
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();

CREATE FUNCTION identity.require_admin(p_actor uuid, p_reason text) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF p_actor IS NULL OR NOT identity.is_staff(p_actor, 'admin') THEN
    RAISE EXCEPTION 'permission denied: only an admin suspends or restores' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF coalesce(btrim(p_reason), '') = '' THEN
    RAISE EXCEPTION 'a suspension or restore needs a written reason' USING ERRCODE = 'check_violation';
  END IF;
END $$;

-- Each returns false when there was nothing to change (already suspended, or not suspended).
CREATE FUNCTION identity.suspend_organisation(p_org uuid, p_reason text, p_actor uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM identity.require_admin(p_actor, p_reason);
  UPDATE identity.organisations
     SET status_before_suspension = verification_status, verification_status = 'suspended',
         suspended_at = now(), suspended_by = p_actor, suspension_reason = btrim(p_reason), updated_at = now()
   WHERE id = p_org AND verification_status <> 'suspended';
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO identity.suspensions (subject_type, subject_id, action, reason, actor_id) VALUES ('organisation', p_org, 'suspended', btrim(p_reason), p_actor);
  RETURN true;
END $$;

CREATE FUNCTION identity.restore_organisation(p_org uuid, p_reason text, p_actor uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM identity.require_admin(p_actor, p_reason);
  UPDATE identity.organisations
     SET verification_status = status_before_suspension, status_before_suspension = NULL,
         suspended_at = NULL, suspended_by = NULL, suspension_reason = NULL, updated_at = now()
   WHERE id = p_org AND verification_status = 'suspended';
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO identity.suspensions (subject_type, subject_id, action, reason, actor_id) VALUES ('organisation', p_org, 'restored', btrim(p_reason), p_actor);
  RETURN true;
END $$;

-- An admin cannot suspend their own account, so the last admin cannot lock everyone out by mistake.
CREATE FUNCTION identity.suspend_user(p_user uuid, p_reason text, p_actor uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM identity.require_admin(p_actor, p_reason);
  IF p_user = p_actor THEN
    RAISE EXCEPTION 'an admin cannot suspend their own account' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE identity.users
     SET status = 'suspended', suspended_at = now(), suspended_by = p_actor, suspension_reason = btrim(p_reason), updated_at = now()
   WHERE id = p_user AND status = 'active';
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO identity.suspensions (subject_type, subject_id, action, reason, actor_id) VALUES ('user', p_user, 'suspended', btrim(p_reason), p_actor);
  RETURN true;
END $$;

CREATE FUNCTION identity.restore_user(p_user uuid, p_reason text, p_actor uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM identity.require_admin(p_actor, p_reason);
  UPDATE identity.users
     SET status = 'active', suspended_at = NULL, suspended_by = NULL, suspension_reason = NULL, updated_at = now()
   WHERE id = p_user AND status = 'suspended';
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO identity.suspensions (subject_type, subject_id, action, reason, actor_id) VALUES ('user', p_user, 'restored', btrim(p_reason), p_actor);
  RETURN true;
END $$;

-- ---------------------------------------------------------------- documents
-- Uploads join an open case only, start quarantined, and change once: from quarantined to clean or refused.
CREATE FUNCTION identity.document_rules() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM identity.verification_cases WHERE id = NEW.case_id AND status IN ('pending', 'needs_info')) THEN
      RAISE EXCEPTION 'documents can be added to an open case only' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.scan_status <> 'quarantined' OR NEW.data_key_enc IS NOT NULL THEN
      RAISE EXCEPTION 'a new document starts quarantined' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.uploaded_by IS NULL THEN NEW.uploaded_by := platform.current_user_id(); END IF;
    RETURN NEW;
  END IF;
  IF OLD.scan_status <> 'quarantined' THEN
    RAISE EXCEPTION 'a checked document cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.case_id <> OLD.case_id OR NEW.doc_type <> OLD.doc_type OR NEW.sha256 <> OLD.sha256
     OR NEW.uploaded_at <> OLD.uploaded_at OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by THEN
    RAISE EXCEPTION 'only the check result and storage of a document change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER document_rules BEFORE INSERT OR UPDATE ON identity.documents
  FOR EACH ROW EXECUTE FUNCTION identity.document_rules();

-- ---------------------------------------------------------------- owner actions
-- The owner answers a request for information: the case goes back to the queue (ADR 0008, proposed).
-- Returns false when the caller has no such case waiting for information.
CREATE FUNCTION identity.resubmit_case(p_case uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_org uuid;
BEGIN
  SELECT organisation_id INTO v_org FROM identity.verification_cases WHERE id = p_case AND status = 'needs_info' FOR UPDATE;
  IF v_org IS NULL OR v_org IS DISTINCT FROM platform.current_org_id() OR NOT platform.has_org_role(v_org, ARRAY['owner']) THEN
    RETURN false;
  END IF;
  UPDATE identity.verification_cases SET status = 'pending' WHERE id = p_case;
  RETURN true;
END $$;

-- ---------------------------------------------------------------- access
-- The routes' Caller column says "Owner" for cases and documents (DB spec 11.1): row-level security says the
-- same. Verification officers and admins work through staff routes, which run as app_service.
DROP POLICY user_select ON identity.verification_cases;
DROP POLICY user_insert ON identity.verification_cases;
CREATE POLICY user_select ON identity.verification_cases FOR SELECT TO app_user
  USING (organisation_id = platform.current_org_id() AND platform.has_org_role(organisation_id, ARRAY['owner']));
CREATE POLICY user_insert ON identity.verification_cases FOR INSERT TO app_user
  WITH CHECK (organisation_id = platform.current_org_id() AND platform.has_org_role(organisation_id, ARRAY['owner'])
              AND status = 'pending' AND decided_by IS NULL);

DROP POLICY user_select ON identity.documents;
DROP POLICY user_insert ON identity.documents;
CREATE POLICY user_select ON identity.documents FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM identity.verification_cases c
                  WHERE c.id = documents.case_id AND c.organisation_id = platform.current_org_id()
                    AND platform.has_org_role(c.organisation_id, ARRAY['owner'])));
CREATE POLICY user_insert ON identity.documents FOR INSERT TO app_user
  WITH CHECK (EXISTS (SELECT 1 FROM identity.verification_cases c
                       WHERE c.id = documents.case_id AND c.organisation_id = platform.current_org_id()
                         AND platform.has_org_role(c.organisation_id, ARRAY['owner'])));

GRANT SELECT, INSERT ON identity.verification_case_events, identity.suspensions TO app_service;
GRANT SELECT ON identity.verification_case_events TO app_user;
ALTER TABLE identity.verification_case_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.suspensions ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_all ON identity.verification_case_events FOR ALL TO app_service USING (true) WITH CHECK (true);
CREATE POLICY service_all ON identity.suspensions FOR ALL TO app_service USING (true) WITH CHECK (true);
CREATE POLICY user_select ON identity.verification_case_events FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM identity.verification_cases c
                  WHERE c.id = verification_case_events.case_id AND c.organisation_id = platform.current_org_id()
                    AND platform.has_org_role(c.organisation_id, ARRAY['owner'])));

REVOKE ALL ON FUNCTION identity.missing_documents(uuid), identity.resubmit_case(uuid),
                       identity.suspend_organisation(uuid, text, uuid), identity.restore_organisation(uuid, text, uuid),
                       identity.suspend_user(uuid, text, uuid), identity.restore_user(uuid, text, uuid),
                       identity.require_admin(uuid, text), identity.is_staff(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.missing_documents(uuid) TO app_user, app_service;
GRANT EXECUTE ON FUNCTION identity.resubmit_case(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION identity.suspend_organisation(uuid, text, uuid), identity.restore_organisation(uuid, text, uuid),
                          identity.suspend_user(uuid, text, uuid), identity.restore_user(uuid, text, uuid)
  TO app_service;
