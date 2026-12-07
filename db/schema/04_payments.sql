CREATE SCHEMA payments;

CREATE TABLE payments.payments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  checkout_id       uuid NOT NULL,
  provider          text NOT NULL DEFAULT 'mtn_momo',
  provider_reference uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  idempotency_key   text NOT NULL UNIQUE,
  payer_msisdn_enc  bytea NOT NULL,
  amount            bigint NOT NULL CHECK (amount > 0),
  currency          char(3) NOT NULL DEFAULT 'RWF',
  status            text NOT NULL DEFAULT 'initiated'
                      CHECK (status IN ('initiated', 'pending', 'succeeded', 'failed', 'expired')),
  failure_reason    text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  confirmed_at      timestamptz,
  CHECK (status <> 'succeeded' OR confirmed_at IS NOT NULL)
);
CREATE INDEX payments_checkout ON payments.payments (checkout_id);
CREATE INDEX payments_open     ON payments.payments (created_at) WHERE status IN ('initiated', 'pending');

CREATE TABLE payments.refunds (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id         uuid NOT NULL REFERENCES payments.payments,
  order_id           uuid NOT NULL,
  amount             bigint NOT NULL CHECK (amount > 0),
  status             text NOT NULL DEFAULT 'requested'
                       CHECK (status IN ('requested', 'processing', 'refunded', 'failed')),
  reason             text NOT NULL,
  provider_reference uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE payments.payouts (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_org_id          uuid NOT NULL REFERENCES identity.organisations,
  amount                 bigint NOT NULL CHECK (amount > 0),
  currency               char(3) NOT NULL DEFAULT 'RWF',
  status                 text NOT NULL DEFAULT 'scheduled'
                           CHECK (status IN ('scheduled', 'processing', 'paid', 'failed')),
  destination_msisdn_enc bytea NOT NULL,
  provider_reference     uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  created_at             timestamptz NOT NULL DEFAULT now(),
  paid_at                timestamptz
);

-- Commission rules: the most specific active rule wins (category over channel default).
CREATE TABLE payments.fee_rules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel     text NOT NULL CHECK (channel IN ('b2c', 'b2b', 'b2e')),
  category_id uuid,
  rate_bp     int NOT NULL CHECK (rate_bp BETWEEN 0 AND 10000),
  flat_amount bigint NOT NULL DEFAULT 0 CHECK (flat_amount >= 0),
  valid_from  timestamptz NOT NULL DEFAULT now(),
  valid_to    timestamptz,
  CHECK (valid_to IS NULL OR valid_to > valid_from)
);

CREATE TABLE payments.ledger_accounts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code       text NOT NULL UNIQUE,
  owner_type text NOT NULL CHECK (owner_type IN ('platform', 'seller')),
  owner_id   uuid,
  name       text NOT NULL,
  currency   char(3) NOT NULL DEFAULT 'RWF'
);
INSERT INTO payments.ledger_accounts (code, owner_type, name) VALUES
  ('MOMO_COLLECTIONS', 'platform', 'MoMo collections (cash held with the provider)'),
  ('COMMISSION_REVENUE', 'platform', 'Commission revenue');

CREATE TABLE payments.ledger_entries (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  txn_id     uuid NOT NULL,
  account_id uuid NOT NULL REFERENCES payments.ledger_accounts,
  direction  text NOT NULL CHECK (direction IN ('debit', 'credit')),
  amount     bigint NOT NULL CHECK (amount > 0),
  currency   char(3) NOT NULL DEFAULT 'RWF',
  ref_type   text,
  ref_id     uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ledger_entries_account ON payments.ledger_entries (account_id, id);
CREATE INDEX ledger_entries_txn     ON payments.ledger_entries (txn_id);
CREATE TRIGGER ledger_append_only BEFORE UPDATE OR DELETE ON payments.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();

-- Every transaction must balance, checked when the database transaction commits.
CREATE FUNCTION payments.assert_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT COALESCE(SUM(CASE direction WHEN 'debit' THEN amount ELSE -amount END), 0)
        FROM payments.ledger_entries WHERE txn_id = NEW.txn_id) <> 0 THEN
    RAISE EXCEPTION 'ledger transaction % is not balanced', NEW.txn_id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER ledger_balanced AFTER INSERT ON payments.ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payments.assert_balanced();

CREATE VIEW payments.account_balances AS
SELECT a.id AS account_id, a.code,
       COALESCE(SUM(CASE e.direction WHEN 'credit' THEN e.amount ELSE -e.amount END), 0) AS credit_balance
  FROM payments.ledger_accounts a
  LEFT JOIN payments.ledger_entries e ON e.account_id = a.id
 GROUP BY a.id, a.code;

-- Post a paid sale: cash in, seller payable and commission revenue.
CREATE FUNCTION payments.post_sale(
  p_order uuid, p_seller_account uuid, p_gross bigint, p_commission bigint
) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_txn  uuid := gen_random_uuid();
  v_cash uuid;
  v_rev  uuid;
BEGIN
  SELECT id INTO v_cash FROM payments.ledger_accounts WHERE code = 'MOMO_COLLECTIONS';
  SELECT id INTO v_rev  FROM payments.ledger_accounts WHERE code = 'COMMISSION_REVENUE';
  INSERT INTO payments.ledger_entries (txn_id, account_id, direction, amount, ref_type, ref_id)
  VALUES (v_txn, v_cash, 'debit', p_gross, 'order', p_order),
         (v_txn, p_seller_account, 'credit', p_gross - p_commission, 'order', p_order);
  IF p_commission > 0 THEN
    INSERT INTO payments.ledger_entries (txn_id, account_id, direction, amount, ref_type, ref_id)
    VALUES (v_txn, v_rev, 'credit', p_commission, 'order', p_order);
  END IF;
  RETURN v_txn;
END $$;

CREATE TABLE payments.invoices (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number         text NOT NULL UNIQUE,
  order_id       uuid NOT NULL UNIQUE,
  seller_org_id  uuid NOT NULL REFERENCES identity.organisations,
  buyer_user_id  uuid NOT NULL REFERENCES identity.users,
  buyer_org_id   uuid REFERENCES identity.organisations,
  seller_tin     text,
  buyer_tin      text,
  subtotal       bigint NOT NULL CHECK (subtotal >= 0),
  tax_total      bigint NOT NULL CHECK (tax_total >= 0),
  total          bigint NOT NULL CHECK (total >= 0),
  currency       char(3) NOT NULL DEFAULT 'RWF',
  ebm_receipt_ref text,
  pdf_key        text,
  issued_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER invoices_append_only BEFORE UPDATE OR DELETE ON payments.invoices
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();

-- Daily comparison of provider statements with the ledger (NFR-REL-04).
CREATE TABLE payments.reconciliation_items (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  statement_date     date NOT NULL,
  provider_reference uuid,
  provider_amount    bigint,
  status             text NOT NULL CHECK (status IN ('matched', 'unmatched', 'resolved')),
  ticket_ref         text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (status = 'matched' OR provider_reference IS NOT NULL)
);
CREATE INDEX reconciliation_open ON payments.reconciliation_items (statement_date) WHERE status = 'unmatched';
