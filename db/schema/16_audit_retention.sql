-- Sprint 3 task 9 (FR-PLT-45, TC-PLT-45; SRS 9.3): audit rows are kept at least 24 months, so nothing may purge
-- them. 06_platform.sql refuses UPDATE and DELETE row by row, but row triggers do not fire on TRUNCATE, and the
-- table owner (the role that runs migrations) holds TRUNCATE. This statement trigger refuses it for every role.
-- The application roles hold no DELETE or TRUNCATE grant (07_rls.sql). A purge of rows older than 24 months
-- would be a decided exception to this rule, built with the retention jobs (ADR 0005, Limits).
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON platform.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION platform.forbid_change();
