-- Verification lock on publishing (Sprint 3 task 7; FR-PLT-09, TC-PLT-09; ADR 0008).
-- 07_rls.sql already refuses an active product from an unverified seller for app_user. Staff routes run as
-- app_service, whose policies see every row, and the staff product decision is what will make a listing
-- active. This trigger holds for every role: a product becomes active only while its seller is verified.
-- It acts on the move to active only; what happens to live listings when a seller is suspended is open.
CREATE FUNCTION catalog.product_publish_lock() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.status = 'active' AND (TG_OP = 'INSERT' OR OLD.status <> 'active')
     AND NOT platform.org_is_verified_seller(NEW.seller_org_id) THEN
    RAISE EXCEPTION 'permission denied: the verification lock holds until seller % is verified', NEW.seller_org_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER product_publish_lock BEFORE INSERT OR UPDATE OF status ON catalog.products
  FOR EACH ROW EXECUTE FUNCTION catalog.product_publish_lock();
