-- Organisations and their members (DB spec 11.1, FR-PLT-04, ADR 0007 "Organisations and members").
-- A signed-in user creates an organisation and becomes its owner; the owner invites existing accounts with a
-- role; an invited membership becomes active only when that person accepts it.

-- ---------------------------------------------------------------- which roles fit which organisation
-- DB spec section 11: "Seller means owner, manager, stock_clerk or finance of a seller organisation".
-- SRS FR-B2B-11: a business account has owner, buyer and accountant. The enterprise roles are the B2E ones.
-- A seller is a business, so it may also hold the buying roles.
CREATE FUNCTION identity.role_fits(p_kind text, p_is_seller boolean, p_role text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_kind = 'enterprise' THEN p_role IN ('owner', 'requester', 'approver', 'procurement_officer', 'finance_viewer')
    WHEN p_is_seller THEN p_role IN ('owner', 'manager', 'stock_clerk', 'finance', 'buyer', 'accountant')
    ELSE p_role IN ('owner', 'buyer', 'accountant')
  END
$$;

CREATE FUNCTION identity.check_membership_role() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE o record;
BEGIN
  SELECT kind, is_seller INTO o FROM identity.organisations WHERE id = NEW.organisation_id;
  IF NOT identity.role_fits(o.kind, o.is_seller, NEW.role) THEN
    RAISE EXCEPTION 'role % does not fit this organisation', NEW.role USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER memberships_role_fits BEFORE INSERT OR UPDATE OF role, organisation_id ON identity.memberships
  FOR EACH ROW EXECUTE FUNCTION identity.check_membership_role();

-- ---------------------------------------------------------------- policy helper
-- True when the caller holds one of the roles, actively, in the organisation. SECURITY DEFINER so the
-- policies below do not recurse into the memberships policy.
CREATE FUNCTION platform.has_org_role(p_org uuid, p_roles text[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM identity.memberships
                  WHERE organisation_id = p_org AND user_id = platform.current_user_id()
                    AND status = 'active' AND role = ANY (p_roles))
$$;

-- Second line of defence for the routes' Caller column: only an owner adds or changes memberships, and only
-- an owner or manager edits the organisation's profile (DB spec 11.1).
DROP POLICY user_insert ON identity.memberships;
DROP POLICY user_update ON identity.memberships;
CREATE POLICY user_insert ON identity.memberships FOR INSERT TO app_user
  WITH CHECK (organisation_id = platform.current_org_id() AND platform.has_org_role(organisation_id, ARRAY['owner']));
CREATE POLICY user_update ON identity.memberships FOR UPDATE TO app_user
  USING (organisation_id = platform.current_org_id() AND platform.has_org_role(organisation_id, ARRAY['owner']))
  WITH CHECK (organisation_id = platform.current_org_id());

DROP POLICY user_update ON identity.organisations;
CREATE POLICY user_update ON identity.organisations FOR UPDATE TO app_user
  USING (id = platform.current_org_id() AND platform.has_org_role(id, ARRAY['owner', 'manager']))
  WITH CHECK (id = platform.current_org_id());

-- Members of an organisation see the people it has invited, so the owner can list them by name.
CREATE POLICY user_select_invited ON identity.users FOR SELECT TO app_user USING (
  EXISTS (SELECT 1 FROM identity.memberships m
           WHERE m.user_id = users.id AND m.organisation_id = platform.current_org_id() AND m.status = 'invited'));

-- ---------------------------------------------------------------- definer functions
-- app_user may not insert organisations, and the owner membership of a new organisation is outside the
-- caller's current organisation, so creation runs here. Never a seller: a seller signs up as one.
CREATE FUNCTION identity.create_organisation(
  p_kind text, p_legal_name text, p_trade_name text, p_district text, p_sector text, p_address_note text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_user uuid := platform.current_user_id();
  v_org uuid;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'permission denied: no signed-in user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO identity.organisations (kind, legal_name, trade_name, district, sector, address_note)
  VALUES (p_kind, p_legal_name, p_trade_name, p_district, p_sector, p_address_note)
  RETURNING id INTO v_org;
  INSERT INTO identity.memberships (organisation_id, user_id, role) VALUES (v_org, v_user, 'owner');
  RETURN v_org;
END $$;

-- An owner of the current organisation invites an existing, active account by phone or email. Returns the
-- membership and an empty problem, or no membership and one of: no_account, already_member. The lookup
-- happens here so that only an owner, never any member, can ask whether a contact has an account.
CREATE FUNCTION identity.invite_member(p_phone text, p_email text, p_role text, p_spend_limit bigint)
RETURNS TABLE (membership_id uuid, problem text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_org uuid := platform.current_org_id();
  v_user uuid;
  v_existing record;
BEGIN
  IF v_org IS NULL OR NOT platform.has_org_role(v_org, ARRAY['owner']) THEN
    RAISE EXCEPTION 'permission denied: only an owner invites members' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT u.id INTO v_user FROM identity.users u
   WHERE u.status = 'active'
     AND ((p_phone IS NOT NULL AND u.phone_e164 = p_phone) OR (p_email IS NOT NULL AND lower(u.email) = lower(p_email)))
   LIMIT 1;
  IF v_user IS NULL THEN
    RETURN QUERY SELECT NULL::uuid, 'no_account'::text;
    RETURN;
  END IF;
  SELECT m.id, m.status INTO v_existing FROM identity.memberships m
   WHERE m.organisation_id = v_org AND m.user_id = v_user AND m.role = p_role FOR UPDATE;
  IF v_existing.id IS NOT NULL AND v_existing.status <> 'removed' THEN
    RETURN QUERY SELECT NULL::uuid, 'already_member'::text;
    RETURN;
  END IF;
  IF v_existing.id IS NOT NULL THEN
    UPDATE identity.memberships SET status = 'invited', spend_limit = p_spend_limit WHERE id = v_existing.id;
    RETURN QUERY SELECT v_existing.id, NULL::text;
    RETURN;
  END IF;
  RETURN QUERY
    INSERT INTO identity.memberships (organisation_id, user_id, role, spend_limit, status)
    VALUES (v_org, v_user, p_role, p_spend_limit, 'invited')
    RETURNING id, NULL::text;
END $$;

-- The caller's open invitations, newest first, with what they need to decide: the organisation's name and
-- kind and the role offered. The invitee is not a member yet, so RLS would show them none of this.
CREATE FUNCTION identity.my_invitations(p_before_at timestamptz, p_before_id uuid, p_limit int)
RETURNS TABLE (membership_id uuid, organisation_id uuid, organisation_name text, kind text, is_seller boolean,
               role text, spend_limit bigint, invited_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT m.id, o.id, o.legal_name, o.kind, o.is_seller, m.role, m.spend_limit, m.created_at
    FROM identity.memberships m JOIN identity.organisations o ON o.id = m.organisation_id
   WHERE m.user_id = platform.current_user_id() AND m.status = 'invited'
     AND (p_before_at IS NULL OR (m.created_at, m.id) < (p_before_at, p_before_id))
   ORDER BY m.created_at DESC, m.id DESC
   LIMIT p_limit
$$;

-- The invitee accepts (active) or declines (removed) their own open invitation. Only the status changes.
-- Returns the organisation, or NULL when the caller has no such open invitation.
CREATE FUNCTION identity.answer_invitation(p_membership uuid, p_accept boolean) RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  UPDATE identity.memberships SET status = CASE WHEN p_accept THEN 'active' ELSE 'removed' END
   WHERE id = p_membership AND user_id = platform.current_user_id() AND status = 'invited'
  RETURNING organisation_id
$$;

REVOKE ALL ON FUNCTION identity.create_organisation(text, text, text, text, text, text),
                       identity.invite_member(text, text, text, bigint),
                       identity.my_invitations(timestamptz, uuid, int),
                       identity.answer_invitation(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.create_organisation(text, text, text, text, text, text),
                          identity.invite_member(text, text, text, bigint),
                          identity.my_invitations(timestamptz, uuid, int),
                          identity.answer_invitation(uuid, boolean) TO app_user;
