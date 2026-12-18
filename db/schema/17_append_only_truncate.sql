-- Append-only tables refuse TRUNCATE (ADR 0003, ADR 0005; CLAUDE.md: ledger tables are append-only). Each table
-- below refuses UPDATE and DELETE row by row through platform.forbid_change(), but row triggers do not fire on
-- TRUNCATE, and the table owner (the role that runs migrations) holds TRUNCATE. 16_audit_retention.sql closed this
-- for platform.audit_log; these statement triggers close it for every other append-only table, for every role.
-- The application roles hold no TRUNCATE grant (07_rls.sql). No rows change and no behaviour the SRS describes moves.
CREATE TRIGGER consents_no_truncate BEFORE TRUNCATE ON identity.consents
  FOR EACH STATEMENT EXECUTE FUNCTION platform.forbid_change();
CREATE TRIGGER trust_events_no_truncate BEFORE TRUNCATE ON identity.trust_events
  FOR EACH STATEMENT EXECUTE FUNCTION platform.forbid_change();
CREATE TRIGGER verification_case_events_no_truncate BEFORE TRUNCATE ON identity.verification_case_events
  FOR EACH STATEMENT EXECUTE FUNCTION platform.forbid_change();
CREATE TRIGGER suspensions_no_truncate BEFORE TRUNCATE ON identity.suspensions
  FOR EACH STATEMENT EXECUTE FUNCTION platform.forbid_change();
CREATE TRIGGER stock_movements_no_truncate BEFORE TRUNCATE ON catalog.stock_movements
  FOR EACH STATEMENT EXECUTE FUNCTION platform.forbid_change();
CREATE TRIGGER order_lines_no_truncate BEFORE TRUNCATE ON orders.order_lines
  FOR EACH STATEMENT EXECUTE FUNCTION platform.forbid_change();
CREATE TRIGGER order_history_no_truncate BEFORE TRUNCATE ON orders.order_status_history
  FOR EACH STATEMENT EXECUTE FUNCTION platform.forbid_change();
CREATE TRIGGER ledger_no_truncate BEFORE TRUNCATE ON payments.ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION platform.forbid_change();
CREATE TRIGGER invoices_no_truncate BEFORE TRUNCATE ON payments.invoices
  FOR EACH STATEMENT EXECUTE FUNCTION platform.forbid_change();
CREATE TRIGGER awards_no_truncate BEFORE TRUNCATE ON rfq.awards
  FOR EACH STATEMENT EXECUTE FUNCTION platform.forbid_change();
