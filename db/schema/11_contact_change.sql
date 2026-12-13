-- A changed phone number is not verified until a new code proves it (FR-PLT-02, ADR 0007). The API may
-- update phone_e164 for the signed-in user (07_rls.sql grants that column to app_user) but not
-- phone_verified_at, so the database clears the stamp itself whenever the number changes.
CREATE FUNCTION identity.clear_phone_verification() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.phone_e164 IS DISTINCT FROM OLD.phone_e164 THEN
    NEW.phone_verified_at := NULL;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER users_phone_change BEFORE UPDATE OF phone_e164 ON identity.users
  FOR EACH ROW EXECUTE FUNCTION identity.clear_phone_verification();
