-- Product owner's decisions of 18 December 2026 (Sprint 3; FR-PLT-09, FR-PLT-13, FR-PLT-07; ADR 0008).
-- 1. An officer never decides a verification case for an organisation they belong to.
-- 2. A suspended seller's live listings are hidden from buyers and shown again on restore; the listings
--    themselves are not changed.
-- 3. Bidding is verified-only (FR-PLT-09): a bid comes from a verified seller.
-- Each holds whatever the API does.

-- ---------------------------------------------------------------- 1. no deciding for your own organisation
CREATE FUNCTION identity.verification_case_no_own_decision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.status IN ('needs_info', 'approved', 'rejected') AND NEW.decided_by IS NOT NULL
     AND EXISTS (SELECT 1 FROM identity.memberships
                  WHERE organisation_id = NEW.organisation_id AND user_id = NEW.decided_by AND status = 'active') THEN
    RAISE EXCEPTION 'permission denied: an officer cannot decide a case for their own organisation'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER verification_case_no_own_decision BEFORE UPDATE ON identity.verification_cases
  FOR EACH ROW EXECUTE FUNCTION identity.verification_case_no_own_decision();

-- ---------------------------------------------------------------- 2. suspended sellers' listings hidden
CREATE FUNCTION platform.org_is_suspended(p_org uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM identity.organisations WHERE id = p_org AND verification_status = 'suspended')
$$;

-- The seller keeps seeing its own products in any status. Variants, prices and stock follow the product
-- (07_rls.sql), so they are hidden with it.
DROP POLICY user_select ON catalog.products;
CREATE POLICY user_select ON catalog.products FOR SELECT TO app_user USING (
  seller_org_id = platform.current_org_id()
  OR (status = 'active' AND NOT platform.org_is_suspended(seller_org_id)
      AND ('b2c' = ANY (channels) OR platform.org_is_verified(platform.current_org_id()))));
DROP POLICY public_select ON catalog.products;
CREATE POLICY public_select ON catalog.products FOR SELECT TO app_public
  USING (status = 'active' AND 'b2c' = ANY (channels) AND NOT platform.org_is_suspended(seller_org_id));

-- ---------------------------------------------------------------- 3. bids from verified sellers only
DROP POLICY user_insert ON rfq.bids;
CREATE POLICY user_insert ON rfq.bids FOR INSERT TO app_user
  WITH CHECK (supplier_org_id = platform.current_org_id() AND platform.org_is_verified_seller(supplier_org_id));
