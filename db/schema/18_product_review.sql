-- Staff review of a product (Sprint 5 task 1; FR-PLT-14, the R1 gate's published listing; DB spec 11:
-- GET /staff/products and POST /staff/products/{id}/decision). Product owner, 28 December 2026: admins
-- decide; Sprint 5 adds approve and send back only, the rest of moderation (FR-PLT-19) comes in Sprint 6.
--
-- Until now a verified seller's own role (app_user) could insert or update a product straight to active:
-- only the API stopped it. From here the database holds it too (ADR 0003, second line of defence):
--   - a seller's product starts as a draft;
--   - a product leaves review (pending_review -> active or rejected) only through staff (app_service),
--     decided by an admin who is not a member of the seller's organisation, and a send-back carries a note;
--   - nothing else makes a product active or rejected, or changes the review note, reviewer or time.
-- The verification lock (migration 14) still holds first: triggers fire in name order, so
-- product_publish_lock refuses an unverified or suspended seller before product_review runs.
-- Owner sessions (migrations, the demo seed, tests) are not limited: the rules apply to the API's roles.

ALTER TABLE catalog.products
  ADD COLUMN reviewed_by uuid REFERENCES identity.users,
  ADD COLUMN reviewed_at timestamptz;

-- Whether p_user may decide a product of p_org: an admin who is not an active member of it. Definer, so
-- that the trigger below can read staff roles and memberships for the role that runs it.
CREATE FUNCTION catalog.may_review(p_user uuid, p_org uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE
    WHEN p_user IS NULL OR NOT EXISTS (SELECT 1 FROM identity.staff_roles WHERE user_id = p_user AND role = 'admin') THEN 'not_admin'
    WHEN EXISTS (SELECT 1 FROM identity.memberships WHERE organisation_id = p_org AND user_id = p_user AND status = 'active') THEN 'member'
    ELSE 'ok'
  END
$$;
REVOKE ALL ON FUNCTION catalog.may_review(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog.may_review(uuid, uuid) TO app_service;

-- Not a definer: current_user is the role the API set for the request.
CREATE FUNCTION catalog.product_review() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_check text;
BEGIN
  IF current_user NOT IN ('app_user', 'app_service', 'app_public') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.moderation_note IS NOT NULL OR NEW.reviewed_by IS NOT NULL OR NEW.reviewed_at IS NOT NULL THEN
      RAISE EXCEPTION 'permission denied: a product starts as a draft and is listed through review'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status = 'pending_review' AND NEW.status IN ('active', 'rejected') THEN
    IF current_user <> 'app_service' THEN
      RAISE EXCEPTION 'permission denied: only staff review lists a product or sends it back'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    v_check := catalog.may_review(NEW.reviewed_by, NEW.seller_org_id);
    IF v_check = 'not_admin' THEN
      RAISE EXCEPTION 'permission denied: only an admin decides a product' USING ERRCODE = 'insufficient_privilege';
    ELSIF v_check = 'member' THEN
      RAISE EXCEPTION 'permission denied: an admin cannot decide a product of an organisation they belong to'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.status = 'rejected' AND coalesce(btrim(NEW.moderation_note), '') = '' THEN
      RAISE EXCEPTION 'a product sent back needs a note for the seller' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'active' THEN
      NEW.moderation_note := NULL;
    END IF;
    NEW.reviewed_at := now();
    RETURN NEW;
  END IF;

  IF NEW.status IN ('active', 'rejected') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'permission denied: a product is listed or sent back only by review'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The seller sending a product back for review clears the note it was sent back with.
  IF (NEW.moderation_note IS DISTINCT FROM OLD.moderation_note
      AND NOT (OLD.status = 'rejected' AND NEW.status = 'pending_review' AND NEW.moderation_note IS NULL))
     OR NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by
     OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at THEN
    RAISE EXCEPTION 'permission denied: only review sets the review note, reviewer and time'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER product_review BEFORE INSERT OR UPDATE OF status, moderation_note, reviewed_by, reviewed_at ON catalog.products
  FOR EACH ROW EXECUTE FUNCTION catalog.product_review();

-- The review queue, oldest first.
CREATE INDEX products_review_queue ON catalog.products (updated_at, id) WHERE status = 'pending_review';
