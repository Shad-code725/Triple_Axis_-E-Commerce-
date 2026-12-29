-- A fixed search_path on our functions (Sprint 5 task 9; the Supabase
-- security advisor's function_search_path_mutable on the shared demo database, docs/SHARED-DATABASE.md).
-- Every SECURITY DEFINER function already pins pg_catalog, pg_temp (migrations 07 to 18). These run with
-- the caller's rights and were left without one; their bodies use schema-qualified names and built-ins only
-- (checked: no unqualified table, function or type), so pinning changes no result.
--
-- Not pinned, by the product owner's decision of 29 December 2026: platform.current_org_id() and
-- platform.current_user_id(). Every row-level security policy calls them, and a function with its own
-- settings cannot be inlined, so each call would save and restore the setting: a policy filter over 300,000
-- rows took 956 ms pinned against 168 ms unpinned. They read only current_setting(), run with the caller's
-- own rights (a session that reorders its search_path can affect only itself), and every definer function
-- that calls them has pg_catalog pinned. tests/test_schema.cjs requires a search_path on every other function.
DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE (n.nspname, p.proname) IN (
       ('identity', 'clear_phone_verification'), ('identity', 'compute_trust_score'), ('identity', 'role_fits'),
       ('identity', 'verification_level_for'), ('identity', 'verification_profile'),
       ('orders', 'guard_order_status'), ('payments', 'post_sale'),
       ('platform', 'audit_field'), ('platform', 'audit_first_break'), ('platform', 'audit_row_hash'),
       ('platform', 'forbid_change'), ('rfq', 'bids_limited_update'))
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, pg_temp', f);
  END LOOP;
END $$;
