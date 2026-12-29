-- Shared helper: tables that must never change after insert use this trigger function.
CREATE SCHEMA platform;

CREATE FUNCTION platform.forbid_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME;
END $$;

-- ---------------------------------------------------------------- identity
CREATE SCHEMA identity;

CREATE TABLE identity.users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_e164        text,
  email             text,
  full_name         text NOT NULL,
  password_hash     text,
  locale            text NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'rw', 'fr')),
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'anonymised')),
  phone_verified_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (phone_e164 IS NOT NULL OR email IS NOT NULL OR status = 'anonymised')
);
CREATE UNIQUE INDEX users_phone_key ON identity.users (phone_e164) WHERE phone_e164 IS NOT NULL;
CREATE UNIQUE INDEX users_email_key ON identity.users (lower(email)) WHERE email IS NOT NULL;

CREATE TABLE identity.organisations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind                text NOT NULL CHECK (kind IN ('business', 'enterprise')),
  is_seller           boolean NOT NULL DEFAULT false,
  seller_tier         text CHECK (seller_tier IN ('starter', 'growth', 'pro')),
  legal_name          text NOT NULL,
  trade_name          text,
  tin_enc             bytea,
  tin_hash            bytea,
  district            text,
  sector              text,
  address_note        text,
  verification_status text NOT NULL DEFAULT 'unverified'
    CHECK (verification_status IN ('unverified', 'pending', 'verified', 'rejected', 'suspended')),
  verified_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (is_seller = (seller_tier IS NOT NULL))
);
CREATE UNIQUE INDEX organisations_tin_key ON identity.organisations (tin_hash) WHERE tin_hash IS NOT NULL;

CREATE TABLE identity.memberships (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES identity.organisations,
  user_id         uuid NOT NULL REFERENCES identity.users,
  role            text NOT NULL CHECK (role IN (
                    'owner', 'manager', 'stock_clerk', 'finance',
                    'buyer', 'accountant',
                    'requester', 'approver', 'procurement_officer', 'finance_viewer')),
  spend_limit     bigint CHECK (spend_limit IS NULL OR spend_limit >= 0),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'removed')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, user_id, role)
);
CREATE INDEX memberships_user ON identity.memberships (user_id) WHERE status = 'active';

CREATE TABLE identity.staff_roles (
  user_id    uuid NOT NULL REFERENCES identity.users,
  role       text NOT NULL CHECK (role IN ('verification_officer', 'support_agent', 'admin')),
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role)
);

CREATE TABLE identity.verification_cases (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES identity.organisations,
  level           text NOT NULL CHECK (level IN ('basic', 'full')),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'needs_info', 'approved', 'rejected')),
  submitted_at    timestamptz NOT NULL DEFAULT now(),
  due_at          timestamptz NOT NULL,
  decided_at      timestamptz,
  decided_by      uuid REFERENCES identity.users,
  decision_reason text,
  CHECK (status IN ('pending', 'needs_info') OR (decided_at IS NOT NULL AND decided_by IS NOT NULL)),
  CHECK (status <> 'rejected' OR decision_reason IS NOT NULL)
);
CREATE INDEX verification_queue ON identity.verification_cases (due_at)
  WHERE status IN ('pending', 'needs_info');

CREATE TABLE identity.documents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id       uuid NOT NULL REFERENCES identity.verification_cases,
  doc_type      text NOT NULL CHECK (doc_type IN
                  ('registration', 'tin', 'owner_id', 'premises_photo', 'authorisation_letter')),
  storage_key   text NOT NULL,
  sha256        text NOT NULL,
  id_number_enc bytea,
  expires_on    date,
  uploaded_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE identity.consents (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES identity.users,
  purpose        text NOT NULL CHECK (purpose IN
                   ('terms', 'privacy', 'marketing_sms', 'marketing_email', 'ai_assistant')),
  policy_version text NOT NULL,
  granted        boolean NOT NULL,
  channel        text NOT NULL DEFAULT 'web',
  recorded_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX consents_latest ON identity.consents (user_id, purpose, recorded_at DESC);
CREATE TRIGGER consents_append_only BEFORE UPDATE OR DELETE ON identity.consents
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();

CREATE TABLE identity.trust_events (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  subject_type text NOT NULL CHECK (subject_type IN ('user', 'organisation')),
  subject_id   uuid NOT NULL,
  event_type   text NOT NULL CHECK (event_type IN (
                 'verified', 'on_time_delivery', 'late_delivery', 'dispute_won', 'dispute_lost',
                 'payment_on_time', 'payment_late', 'review_positive', 'review_negative',
                 'supplier_rating', 'suspension')),
  weight       numeric(6, 2) NOT NULL,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  ref_type     text,
  ref_id       uuid
);
CREATE INDEX trust_events_subject ON identity.trust_events (subject_type, subject_id, occurred_at DESC);
CREATE TRIGGER trust_events_append_only BEFORE UPDATE OR DELETE ON identity.trust_events
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();

CREATE TABLE identity.trust_scores (
  subject_type text NOT NULL CHECK (subject_type IN ('user', 'organisation')),
  subject_id   uuid NOT NULL,
  score        smallint NOT NULL DEFAULT 0 CHECK (score BETWEEN 0 AND 100),
  tier         text NOT NULL DEFAULT 'new' CHECK (tier IN ('new', 'building', 'trusted', 'top')),
  computed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (subject_type, subject_id)
);

-- Trust score with time decay: each event's weight halves every p_half_life_days.
CREATE FUNCTION identity.compute_trust_score(
  p_type text, p_id uuid, p_half_life_days numeric DEFAULT 180
) RETURNS smallint
LANGUAGE sql STABLE AS $$
  SELECT LEAST(100, GREATEST(0, round(COALESCE(sum(
           weight * power(0.5, extract(epoch FROM (now() - occurred_at)) / 86400.0 / p_half_life_days)
         ), 0))))::smallint
  FROM identity.trust_events
  WHERE subject_type = p_type AND subject_id = p_id
$$;
CREATE SCHEMA catalog;

CREATE TABLE catalog.categories (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id           uuid REFERENCES catalog.categories,
  slug                text NOT NULL UNIQUE,
  name                text NOT NULL,
  required_attributes jsonb NOT NULL DEFAULT '[]',
  sort_order          int NOT NULL DEFAULT 0,
  active              boolean NOT NULL DEFAULT true
);

CREATE TABLE catalog.products (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_org_id   uuid NOT NULL REFERENCES identity.organisations,
  category_id     uuid NOT NULL REFERENCES catalog.categories,
  title           text NOT NULL,
  description     text NOT NULL DEFAULT '',
  status          text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending_review', 'active', 'paused', 'rejected')),
  channels        text[] NOT NULL DEFAULT ARRAY['b2c']
    CHECK (cardinality(channels) > 0 AND channels <@ ARRAY['b2c', 'b2b', 'b2e']),
  attributes      jsonb NOT NULL DEFAULT '{}',
  moderation_note text,
  search          tsvector GENERATED ALWAYS AS (to_tsvector('simple', title || ' ' || description)) STORED,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX products_search   ON catalog.products USING gin (search);
CREATE INDEX products_seller   ON catalog.products (seller_org_id, status);
CREATE INDEX products_category ON catalog.products (category_id) WHERE status = 'active';

CREATE TABLE catalog.variants (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id    uuid NOT NULL REFERENCES catalog.products,
  sku           text NOT NULL,
  option_values jsonb NOT NULL DEFAULT '{}',
  unit          text NOT NULL DEFAULT 'piece',
  pack_size     int NOT NULL DEFAULT 1 CHECK (pack_size > 0),
  min_order_qty int NOT NULL DEFAULT 1 CHECK (min_order_qty >= 1),
  active        boolean NOT NULL DEFAULT true,
  UNIQUE (product_id, sku)
);

-- One row per price break. buyer_org_id NULL means the list price for everyone in that channel.
CREATE TABLE catalog.price_rules (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id   uuid NOT NULL REFERENCES catalog.variants,
  channel      text NOT NULL CHECK (channel IN ('b2c', 'b2b', 'b2e')),
  buyer_org_id uuid REFERENCES identity.organisations,
  min_qty      int NOT NULL DEFAULT 1 CHECK (min_qty >= 1),
  unit_price   bigint NOT NULL CHECK (unit_price >= 0),
  currency     char(3) NOT NULL DEFAULT 'RWF',
  valid_from   timestamptz NOT NULL DEFAULT now(),
  valid_to     timestamptz,
  CHECK (valid_to IS NULL OR valid_to > valid_from)
);
CREATE UNIQUE INDEX price_rules_break ON catalog.price_rules (
  variant_id, channel, COALESCE(buyer_org_id, '00000000-0000-0000-0000-000000000000'::uuid), min_qty, valid_from
);

CREATE TABLE catalog.stock_items (
  variant_id    uuid PRIMARY KEY REFERENCES catalog.variants,
  on_hand       int NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  reserved      int NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  reorder_point int NOT NULL DEFAULT 0 CHECK (reorder_point >= 0),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (reserved <= on_hand)
);

-- Every change to on_hand is recorded; reservations are tracked separately below.
CREATE TABLE catalog.stock_movements (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  variant_id uuid NOT NULL REFERENCES catalog.variants,
  delta      int NOT NULL CHECK (delta <> 0),
  reason     text NOT NULL CHECK (reason IN ('receive', 'sale', 'adjust', 'return', 'damage')),
  note       text,
  ref_type   text,
  ref_id     uuid,
  created_by uuid REFERENCES identity.users,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_movements_variant ON catalog.stock_movements (variant_id, created_at DESC);
CREATE TRIGGER stock_movements_append_only BEFORE UPDATE OR DELETE ON catalog.stock_movements
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();

CREATE TABLE catalog.stock_reservations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id uuid NOT NULL REFERENCES catalog.variants,
  order_id   uuid NOT NULL,
  qty        int NOT NULL CHECK (qty > 0),
  status     text NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'committed', 'released')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_reservations_expiry ON catalog.stock_reservations (expires_at) WHERE status = 'held';

-- Reserve stock atomically; fails if available stock (on_hand - reserved) is too low.
CREATE FUNCTION catalog.reserve_stock(
  p_variant uuid, p_order uuid, p_qty int, p_ttl interval DEFAULT interval '10 minutes'
) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE v_id uuid;
BEGIN
  UPDATE catalog.stock_items
     SET reserved = reserved + p_qty, updated_at = now()
   WHERE variant_id = p_variant AND on_hand - reserved >= p_qty;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'insufficient stock for variant %', p_variant;
  END IF;
  INSERT INTO catalog.stock_reservations (variant_id, order_id, qty, expires_at)
  VALUES (p_variant, p_order, p_qty, now() + p_ttl)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- Release a held reservation (payment timeout or cancellation).
CREATE FUNCTION catalog.release_reservation(p_reservation uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE r catalog.stock_reservations;
BEGIN
  UPDATE catalog.stock_reservations SET status = 'released'
   WHERE id = p_reservation AND status = 'held'
  RETURNING * INTO r;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE catalog.stock_items SET reserved = reserved - r.qty, updated_at = now()
   WHERE variant_id = r.variant_id;
END $$;

-- Turn a held reservation into a sale once the order is paid.
CREATE FUNCTION catalog.commit_reservation(p_reservation uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE r catalog.stock_reservations;
BEGIN
  UPDATE catalog.stock_reservations SET status = 'committed'
   WHERE id = p_reservation AND status = 'held'
  RETURNING * INTO r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reservation % is not held', p_reservation;
  END IF;
  UPDATE catalog.stock_items
     SET on_hand = on_hand - r.qty, reserved = reserved - r.qty, updated_at = now()
   WHERE variant_id = r.variant_id;
  INSERT INTO catalog.stock_movements (variant_id, delta, reason, ref_type, ref_id)
  VALUES (r.variant_id, -r.qty, 'sale', 'order', r.order_id);
END $$;
CREATE SCHEMA orders;

CREATE TABLE orders.addresses (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES identity.users,
  label          text NOT NULL DEFAULT 'Home',
  recipient_name text NOT NULL,
  phone_e164     text NOT NULL,
  district       text NOT NULL,
  sector         text NOT NULL,
  cell           text,
  landmark       text,
  latitude       numeric(9, 6) CHECK (latitude BETWEEN -90 AND 90),
  longitude      numeric(9, 6) CHECK (longitude BETWEEN -180 AND 180),
  is_default     boolean NOT NULL DEFAULT false
);
CREATE INDEX addresses_user ON orders.addresses (user_id);

CREATE TABLE orders.carts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES identity.users,
  org_id     uuid REFERENCES identity.organisations,
  channel    text NOT NULL CHECK (channel IN ('b2c', 'b2b', 'b2e')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '30 days'
);

CREATE TABLE orders.cart_lines (
  cart_id    uuid NOT NULL REFERENCES orders.carts,
  variant_id uuid NOT NULL,
  qty        int NOT NULL CHECK (qty > 0),
  PRIMARY KEY (cart_id, variant_id)
);

-- One checkout can cover several seller orders and is paid with a single MoMo request.
CREATE TABLE orders.checkouts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_user_id uuid NOT NULL REFERENCES identity.users,
  buyer_org_id  uuid REFERENCES identity.organisations,
  channel       text NOT NULL CHECK (channel IN ('b2c', 'b2b', 'b2e')),
  address_id    uuid REFERENCES orders.addresses,
  total_amount  bigint NOT NULL CHECK (total_amount >= 0),
  currency      char(3) NOT NULL DEFAULT 'RWF',
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'expired', 'cancelled')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE SEQUENCE orders.order_ref_seq;

CREATE TABLE orders.orders (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference         text NOT NULL UNIQUE
                      DEFAULT 'ORD-' || lpad(nextval('orders.order_ref_seq')::text, 8, '0'),
  checkout_id       uuid REFERENCES orders.checkouts,
  channel           text NOT NULL CHECK (channel IN ('b2c', 'b2b', 'b2e')),
  buyer_user_id     uuid NOT NULL REFERENCES identity.users,
  buyer_org_id      uuid REFERENCES identity.organisations,
  seller_org_id     uuid NOT NULL REFERENCES identity.organisations,
  purchase_order_id uuid,
  status            text NOT NULL DEFAULT 'placed' CHECK (status IN (
                      'placed', 'paid', 'accepted', 'packed', 'shipped', 'delivered',
                      'completed', 'cancelled', 'refunded', 'disputed')),
  payment_terms     text NOT NULL DEFAULT 'prepaid'
                      CHECK (payment_terms IN ('prepaid', 'deposit', 'net_7', 'net_14', 'net_30')),
  due_date          date,
  currency          char(3) NOT NULL DEFAULT 'RWF',
  prices_include_tax boolean NOT NULL DEFAULT true,
  subtotal          bigint NOT NULL CHECK (subtotal >= 0),
  delivery_fee      bigint NOT NULL DEFAULT 0 CHECK (delivery_fee >= 0),
  tax_total         bigint NOT NULL DEFAULT 0 CHECK (tax_total >= 0),
  total             bigint NOT NULL CHECK (total >= 0),
  accept_by         timestamptz,
  placed_at         timestamptz NOT NULL DEFAULT now(),
  paid_at           timestamptz,
  completed_at      timestamptz,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (total = subtotal + delivery_fee + CASE WHEN prices_include_tax THEN 0 ELSE tax_total END)
);
CREATE INDEX orders_seller_queue ON orders.orders (seller_org_id, status, placed_at DESC);
CREATE INDEX orders_buyer        ON orders.orders (buyer_user_id, placed_at DESC);

CREATE TABLE orders.order_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id    uuid NOT NULL REFERENCES orders.orders,
  variant_id  uuid NOT NULL,
  title       text NOT NULL,
  sku         text NOT NULL,
  qty         int NOT NULL CHECK (qty > 0),
  unit_price  bigint NOT NULL CHECK (unit_price >= 0),
  tax_rate_bp int NOT NULL DEFAULT 0 CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  line_total  bigint NOT NULL CHECK (line_total >= 0)
);
CREATE INDEX order_lines_order ON orders.order_lines (order_id);
CREATE TRIGGER order_lines_append_only BEFORE UPDATE OR DELETE ON orders.order_lines
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();

CREATE TABLE orders.order_status_history (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id      uuid NOT NULL REFERENCES orders.orders,
  from_status   text NOT NULL,
  to_status     text NOT NULL,
  actor_user_id uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_history_order ON orders.order_status_history (order_id, id);
CREATE TRIGGER order_history_append_only BEFORE UPDATE OR DELETE ON orders.order_status_history
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();

-- Legal order status moves. Credit-term orders may also go from placed straight to accepted.
CREATE TABLE orders.order_transitions (
  from_status text NOT NULL,
  to_status   text NOT NULL,
  PRIMARY KEY (from_status, to_status)
);
INSERT INTO orders.order_transitions VALUES
  ('placed', 'paid'), ('placed', 'cancelled'),
  ('paid', 'accepted'), ('paid', 'cancelled'),
  ('accepted', 'packed'), ('accepted', 'cancelled'),
  ('packed', 'shipped'),
  ('shipped', 'delivered'),
  ('delivered', 'completed'), ('delivered', 'disputed'),
  ('completed', 'disputed'),
  ('disputed', 'completed'), ('disputed', 'refunded'),
  ('cancelled', 'refunded');

CREATE FUNCTION orders.guard_order_status() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM orders.order_transitions
                  WHERE from_status = OLD.status AND to_status = NEW.status)
     AND NOT (OLD.status = 'placed' AND NEW.status = 'accepted' AND NEW.payment_terms <> 'prepaid') THEN
    RAISE EXCEPTION 'illegal order transition % -> %', OLD.status, NEW.status;
  END IF;
  INSERT INTO orders.order_status_history (order_id, from_status, to_status, actor_user_id)
  VALUES (NEW.id, OLD.status, NEW.status, NULLIF(current_setting('app.user_id', true), '')::uuid);
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER orders_status_guard BEFORE UPDATE OF status ON orders.orders
  FOR EACH ROW EXECUTE FUNCTION orders.guard_order_status();

CREATE TABLE orders.shipments (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id           uuid NOT NULL REFERENCES orders.orders,
  mode               text NOT NULL CHECK (mode IN ('seller', 'courier')),
  courier_name       text,
  tracking_ref       text,
  status             text NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending', 'in_transit', 'delivered', 'failed')),
  delivery_code_hash bytea,
  delivered_at       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (mode = 'seller' OR courier_name IS NOT NULL)
);

CREATE TABLE orders.disputes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id        uuid NOT NULL REFERENCES orders.orders,
  opened_by       uuid NOT NULL REFERENCES identity.users,
  reason          text NOT NULL,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN
                    ('open', 'under_review', 'resolved_for_buyer', 'resolved_for_seller', 'closed')),
  evidence_keys   text[] NOT NULL DEFAULT '{}',
  resolution_note text,
  decided_by      uuid REFERENCES identity.users,
  created_at      timestamptz NOT NULL DEFAULT now(),
  resolved_at     timestamptz
);

CREATE TABLE orders.reviews (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id   uuid NOT NULL UNIQUE REFERENCES orders.orders,
  author_id  uuid NOT NULL REFERENCES identity.users,
  rating     smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body       text,
  status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'removed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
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
CREATE SCHEMA rfq;

CREATE TABLE rfq.requisitions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_org_id  uuid NOT NULL REFERENCES identity.organisations,
  requester_user_id  uuid NOT NULL REFERENCES identity.users,
  department         text,
  cost_centre        text,
  status             text NOT NULL DEFAULT 'draft'
                       CHECK (status IN ('draft', 'pending_approval', 'approved', 'rejected', 'ordered')),
  total_estimate     bigint NOT NULL DEFAULT 0 CHECK (total_estimate >= 0),
  currency           char(3) NOT NULL DEFAULT 'RWF',
  created_at         timestamptz NOT NULL DEFAULT now()
);

-- One row per approval step for a requisition, an RFQ or an award.
CREATE TABLE rfq.approvals (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type     text NOT NULL CHECK (subject_type IN ('requisition', 'rfq', 'award')),
  subject_id       uuid NOT NULL,
  step             int NOT NULL CHECK (step >= 1),
  approver_user_id uuid NOT NULL REFERENCES identity.users,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  comment          text,
  decided_at       timestamptz,
  UNIQUE (subject_type, subject_id, step, approver_user_id)
);

CREATE SEQUENCE rfq.rfq_ref_seq;

CREATE TABLE rfq.rfqs (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference             text NOT NULL UNIQUE
                          DEFAULT 'RFQ-' || lpad(nextval('rfq.rfq_ref_seq')::text, 6, '0'),
  enterprise_org_id     uuid NOT NULL REFERENCES identity.organisations,
  created_by            uuid NOT NULL REFERENCES identity.users,
  requisition_id        uuid REFERENCES rfq.requisitions,
  title                 text NOT NULL,
  description           text NOT NULL DEFAULT '',
  category_id           uuid,
  mode                  text NOT NULL DEFAULT 'sealed' CHECK (mode IN ('sealed', 'open')),
  status                text NOT NULL DEFAULT 'draft' CHECK (status IN (
                          'draft', 'pending_approval', 'open', 'closed', 'evaluation',
                          'awarded', 'po_issued', 'delivery', 'completed', 'cancelled')),
  budget_ceiling        bigint CHECK (budget_ceiling IS NULL OR budget_ceiling > 0),
  currency              char(3) NOT NULL DEFAULT 'RWF',
  delivery_district     text,
  deliver_by            date,
  min_trust             smallint NOT NULL DEFAULT 0 CHECK (min_trust BETWEEN 0 AND 100),
  approved_suppliers_only boolean NOT NULL DEFAULT false,
  opens_at              timestamptz,
  scheduled_closes_at   timestamptz,
  closes_at             timestamptz,
  min_decrement_bp      int NOT NULL DEFAULT 100 CHECK (min_decrement_bp BETWEEN 0 AND 10000),
  extend_window_sec     int NOT NULL DEFAULT 120 CHECK (extend_window_sec >= 0),
  extend_by_sec         int NOT NULL DEFAULT 120 CHECK (extend_by_sec >= 0),
  max_extension_sec     int NOT NULL DEFAULT 1800 CHECK (max_extension_sec >= 0),
  created_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('open', 'closed', 'evaluation', 'awarded', 'po_issued', 'delivery', 'completed')
         OR (opens_at IS NOT NULL AND closes_at IS NOT NULL AND scheduled_closes_at IS NOT NULL)),
  CHECK (closes_at IS NULL OR opens_at IS NULL OR closes_at > opens_at)
);
CREATE INDEX rfqs_open_closing ON rfq.rfqs (closes_at) WHERE status = 'open';
CREATE INDEX rfqs_enterprise   ON rfq.rfqs (enterprise_org_id, status);

CREATE TABLE rfq.rfq_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rfq_id      uuid NOT NULL REFERENCES rfq.rfqs,
  line_no     int NOT NULL CHECK (line_no >= 1),
  description text NOT NULL,
  category_id uuid,
  qty         int NOT NULL CHECK (qty > 0),
  unit        text NOT NULL DEFAULT 'piece',
  spec        jsonb NOT NULL DEFAULT '{}',
  UNIQUE (rfq_id, line_no)
);

CREATE TABLE rfq.rfq_invites (
  rfq_id          uuid NOT NULL REFERENCES rfq.rfqs,
  supplier_org_id uuid NOT NULL REFERENCES identity.organisations,
  PRIMARY KEY (rfq_id, supplier_org_id)
);

CREATE TABLE rfq.bids (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rfq_id          uuid NOT NULL REFERENCES rfq.rfqs,
  supplier_org_id uuid NOT NULL REFERENCES identity.organisations,
  submitted_by    uuid NOT NULL REFERENCES identity.users,
  total_price     bigint NOT NULL CHECK (total_price > 0),
  lead_time_days  int NOT NULL CHECK (lead_time_days >= 0),
  valid_until     date NOT NULL,
  notes           text,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn', 'disqualified')),
  idempotency_key text NOT NULL,
  device_hash     bytea,
  submitted_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rfq_id, idempotency_key)
);
CREATE INDEX bids_rank ON rfq.bids (rfq_id, total_price, submitted_at) WHERE status = 'active';
CREATE INDEX bids_supplier ON rfq.bids (rfq_id, supplier_org_id, submitted_at DESC);

CREATE TABLE rfq.bid_lines (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bid_id         uuid NOT NULL REFERENCES rfq.bids,
  rfq_line_id    uuid NOT NULL REFERENCES rfq.rfq_lines,
  unit_price     bigint NOT NULL CHECK (unit_price > 0),
  qty_offered    int NOT NULL CHECK (qty_offered > 0),
  UNIQUE (bid_id, rfq_line_id)
);

-- A bid is accepted only while the auction is open and must beat the supplier's own previous bid
-- by at least the RFQ's minimum decrement.
CREATE FUNCTION rfq.guard_bid() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  r    rfq.rfqs;
  prev bigint;
BEGIN
  SELECT * INTO r FROM rfq.rfqs WHERE id = NEW.rfq_id FOR SHARE;
  IF NOT FOUND OR r.status <> 'open' OR now() < r.opens_at OR now() >= r.closes_at THEN
    RAISE EXCEPTION 'auction is not open';
  END IF;
  SELECT min(total_price) INTO prev FROM rfq.bids
   WHERE rfq_id = NEW.rfq_id AND supplier_org_id = NEW.supplier_org_id AND status = 'active';
  IF prev IS NOT NULL AND NEW.total_price > prev - (prev * r.min_decrement_bp / 10000) THEN
    RAISE EXCEPTION 'bid must be at least % bp below your previous bid', r.min_decrement_bp;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bids_guard BEFORE INSERT ON rfq.bids
  FOR EACH ROW EXECUTE FUNCTION rfq.guard_bid();

-- Anti-sniping: a bid inside the final window pushes the end time out, up to the maximum extension.
-- The end time never moves earlier, even if it already sits past the cap.
CREATE FUNCTION rfq.extend_if_sniped() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE rfq.rfqs
     SET closes_at = GREATEST(closes_at,
                              LEAST(closes_at + make_interval(secs => extend_by_sec),
                                    scheduled_closes_at + make_interval(secs => max_extension_sec)))
   WHERE id = NEW.rfq_id
     AND status = 'open'
     AND closes_at - now() <= make_interval(secs => extend_window_sec);
  RETURN NULL;
END $$;
CREATE TRIGGER bids_extend AFTER INSERT ON rfq.bids
  FOR EACH ROW EXECUTE FUNCTION rfq.extend_if_sniped();

-- Bids are never deleted and only their status may change.
CREATE FUNCTION rfq.bids_limited_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'bids cannot be deleted';
  END IF;
  IF (NEW.id, NEW.rfq_id, NEW.supplier_org_id, NEW.total_price, NEW.submitted_at)
     IS DISTINCT FROM (OLD.id, OLD.rfq_id, OLD.supplier_org_id, OLD.total_price, OLD.submitted_at) THEN
    RAISE EXCEPTION 'only the bid status may change';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bids_immutable BEFORE UPDATE OR DELETE ON rfq.bids
  FOR EACH ROW EXECUTE FUNCTION rfq.bids_limited_update();

-- Current rank of each supplier: lowest active total wins, earlier bid breaks a tie.
CREATE VIEW rfq.bid_ranking AS
SELECT rfq_id, supplier_org_id,
       min(total_price) AS best_price,
       rank() OVER (PARTITION BY rfq_id ORDER BY min(total_price), min(submitted_at)) AS position
  FROM rfq.bids
 WHERE status = 'active'
 GROUP BY rfq_id, supplier_org_id;

CREATE TABLE rfq.awards (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rfq_id          uuid NOT NULL REFERENCES rfq.rfqs,
  supplier_org_id uuid NOT NULL REFERENCES identity.organisations,
  bid_id          uuid NOT NULL REFERENCES rfq.bids,
  total           bigint NOT NULL CHECK (total > 0),
  justification   text NOT NULL,
  awarded_by      uuid NOT NULL REFERENCES identity.users,
  awarded_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER awards_append_only BEFORE UPDATE OR DELETE ON rfq.awards
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();

CREATE TABLE rfq.award_lines (
  award_id    uuid NOT NULL REFERENCES rfq.awards,
  rfq_line_id uuid NOT NULL REFERENCES rfq.rfq_lines,
  qty         int NOT NULL CHECK (qty > 0),
  unit_price  bigint NOT NULL CHECK (unit_price > 0),
  PRIMARY KEY (award_id, rfq_line_id)
);

CREATE SEQUENCE rfq.po_ref_seq;

CREATE TABLE rfq.purchase_orders (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference    text NOT NULL UNIQUE DEFAULT 'PO-' || lpad(nextval('rfq.po_ref_seq')::text, 6, '0'),
  award_id     uuid NOT NULL UNIQUE REFERENCES rfq.awards,
  status       text NOT NULL DEFAULT 'issued'
                 CHECK (status IN ('issued', 'accepted', 'declined', 'fulfilled', 'cancelled')),
  document_key text,
  issued_at    timestamptz NOT NULL DEFAULT now(),
  respond_by   timestamptz NOT NULL,
  responded_at timestamptz
);
-- Append-only audit log with a hash chain: each row's hash covers the previous row's hash.
CREATE TABLE platform.audit_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  actor_user_id uuid,
  actor_org_id  uuid,
  action        text NOT NULL,
  subject_type  text NOT NULL,
  subject_id    uuid,
  details       jsonb NOT NULL DEFAULT '{}',
  prev_hash     bytea,
  row_hash      bytea NOT NULL
);
CREATE INDEX audit_subject ON platform.audit_log (subject_type, subject_id, id DESC);
CREATE INDEX audit_actor   ON platform.audit_log (actor_user_id, id DESC);

CREATE FUNCTION platform.audit_chain() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_prev bytea;
BEGIN
  PERFORM pg_advisory_xact_lock(727001);
  SELECT row_hash INTO v_prev FROM platform.audit_log ORDER BY id DESC LIMIT 1;
  NEW.prev_hash := v_prev;
  NEW.row_hash := sha256(convert_to(
    COALESCE(encode(v_prev, 'hex'), '') || NEW.occurred_at::text ||
    COALESCE(NEW.actor_user_id::text, '') || NEW.action || NEW.subject_type ||
    COALESCE(NEW.subject_id::text, '') || NEW.details::text, 'UTF8'));
  RETURN NEW;
END $$;
CREATE TRIGGER audit_chain_before BEFORE INSERT ON platform.audit_log
  FOR EACH ROW EXECUTE FUNCTION platform.audit_chain();
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON platform.audit_log
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();

-- Returns the id of the first row whose link to its predecessor is broken, or NULL if intact.
CREATE FUNCTION platform.audit_first_break() RETURNS bigint
LANGUAGE sql STABLE AS $$
  SELECT id FROM (
    SELECT id, prev_hash, lag(row_hash) OVER (ORDER BY id) AS expected FROM platform.audit_log
  ) t
  WHERE prev_hash IS DISTINCT FROM expected
  ORDER BY id LIMIT 1
$$;

-- Transactional outbox: written in the same transaction as the change, published by a worker.
CREATE TABLE platform.outbox (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  aggregate_type text NOT NULL,
  aggregate_id   uuid NOT NULL,
  event_type     text NOT NULL,
  payload        jsonb NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  published_at   timestamptz
);
CREATE INDEX outbox_unpublished ON platform.outbox (id) WHERE published_at IS NULL;

CREATE TABLE platform.notifications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES identity.users,
  kind       text NOT NULL,
  channel    text NOT NULL CHECK (channel IN ('in_app', 'sms', 'email')),
  template   text NOT NULL,
  params     jsonb NOT NULL DEFAULT '{}',
  status     text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'read')),
  attempts   int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz
);
CREATE INDEX notifications_queue ON platform.notifications (created_at) WHERE status = 'queued';
CREATE INDEX notifications_user  ON platform.notifications (user_id, created_at DESC);

CREATE TABLE platform.notification_preferences (
  user_id uuid NOT NULL REFERENCES identity.users,
  kind    text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('in_app', 'sms', 'email')),
  enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY (user_id, kind, channel)
);

CREATE TABLE platform.assistant_sessions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES identity.users,
  org_id     uuid REFERENCES identity.organisations,
  assistant  text NOT NULL CHECK (assistant IN ('shopping', 'business')),
  started_at timestamptz NOT NULL DEFAULT now()
);

-- Content is stored after redaction only (see the data protection design).
CREATE TABLE platform.assistant_messages (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id       uuid NOT NULL REFERENCES platform.assistant_sessions,
  role             text NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
  content_redacted text NOT NULL,
  tool_name        text,
  tokens_in        int CHECK (tokens_in >= 0),
  tokens_out       int CHECK (tokens_out >= 0),
  latency_ms       int CHECK (latency_ms >= 0),
  feedback         smallint CHECK (feedback IN (-1, 1)),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX assistant_messages_session ON platform.assistant_messages (session_id, id);

CREATE TABLE platform.settings (
  setting_key   text PRIMARY KEY,
  setting_value jsonb NOT NULL,
  updated_by    uuid REFERENCES identity.users,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO platform.settings (setting_key, setting_value) VALUES
  ('order.accept_window_hours', '24'),
  ('order.auto_complete_days', '3'),
  ('stock.reservation_minutes', '10'),
  ('trust.half_life_days', '180'),
  ('vat.rate_bp', '1800'),
  ('auction.extend_window_sec', '120'),
  ('verification.sla_hours', '24');
-- Row-level security: roles, grants, definer functions and policies (ADR 0003, NFR-SEC-02).
-- The API sets, at the start of every request transaction:
--   SET LOCAL ROLE app_user | app_public | app_service;
--   SELECT set_config('app.org_id', <org uuid or ''>, true), set_config('app.user_id', <user uuid or ''>, true);
-- app_user sees only what the policies below allow; app_public sees public B2C listings; app_service sees all.

-- ---------------------------------------------------------------- roles
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN CREATE ROLE app_user NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_public') THEN CREATE ROLE app_public NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_service') THEN CREATE ROLE app_service NOLOGIN; END IF;
END $$;

-- ---------------------------------------------------------------- session helpers
CREATE FUNCTION platform.current_org_id() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.org_id', true), '')::uuid $$;

CREATE FUNCTION platform.current_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;

-- Lookups that policies need across tables. SECURITY DEFINER so a policy never recurses into another
-- table's policy; each returns one fact and nothing else.
CREATE FUNCTION platform.org_is_verified(p_org uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM identity.organisations WHERE id = p_org AND verification_status = 'verified')
$$;

CREATE FUNCTION platform.org_is_verified_seller(p_org uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM identity.organisations
                  WHERE id = p_org AND is_seller AND verification_status = 'verified')
$$;

CREATE FUNCTION rfq.owner_of(p_rfq uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT enterprise_org_id FROM rfq.rfqs WHERE id = p_rfq
$$;

CREATE FUNCTION rfq.is_invited(p_rfq uuid, p_org uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM rfq.rfq_invites WHERE rfq_id = p_rfq AND supplier_org_id = p_org)
$$;

CREATE FUNCTION rfq.approval_org(p_type text, p_subject uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE p_type
    WHEN 'requisition' THEN (SELECT enterprise_org_id FROM rfq.requisitions WHERE id = p_subject)
    WHEN 'rfq'         THEN (SELECT enterprise_org_id FROM rfq.rfqs WHERE id = p_subject)
    WHEN 'award'       THEN (SELECT r.enterprise_org_id FROM rfq.awards a
                               JOIN rfq.rfqs r ON r.id = a.rfq_id WHERE a.id = p_subject)
  END
$$;

-- ---------------------------------------------------------------- definer functions
-- These act on rows outside the caller's tenant by design (ADR 0003). Their bodies use schema-qualified
-- names only, so search_path is pinned to pg_catalog.
DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE (n.nspname, p.proname) IN (
       ('catalog', 'reserve_stock'), ('catalog', 'release_reservation'), ('catalog', 'commit_reservation'),
       ('rfq', 'guard_bid'), ('rfq', 'extend_if_sniped'), ('platform', 'audit_chain'),
       ('payments', 'assert_balanced'))
  LOOP
    EXECUTE format('ALTER FUNCTION %s SECURITY DEFINER SET search_path = pg_catalog, pg_temp', f);
  END LOOP;
END $$;

REVOKE EXECUTE ON FUNCTION catalog.reserve_stock(uuid, uuid, int, interval),
                           catalog.release_reservation(uuid),
                           catalog.commit_reservation(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog.reserve_stock(uuid, uuid, int, interval),
                          catalog.release_reservation(uuid),
                          catalog.commit_reservation(uuid) TO app_user, app_service;

-- ---------------------------------------------------------------- grants
GRANT USAGE ON SCHEMA identity, catalog, orders, payments, rfq, platform TO app_user, app_service;
GRANT USAGE ON SCHEMA identity, catalog, orders TO app_public;

GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA identity, catalog, orders, payments, rfq, platform
  TO app_user, app_service;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA identity, catalog, orders, payments, rfq, platform
  TO app_user, app_service;

-- The only two routes that delete rows (ADR 0003).
GRANT DELETE ON orders.cart_lines, orders.addresses TO app_user, app_service;

-- Views run with their owner's rights and would show every tenant's rows.
REVOKE ALL ON payments.account_balances, rfq.bid_ranking FROM app_user;
GRANT SELECT ON payments.account_balances, rfq.bid_ranking TO app_service;

-- A member may edit profile fields only: never verification status, seller flags, TIN or account status.
REVOKE UPDATE ON identity.organisations, identity.users FROM app_user;
GRANT UPDATE (legal_name, trade_name, district, sector, address_note, updated_at)
  ON identity.organisations TO app_user;
GRANT UPDATE (full_name, locale, email, phone_e164, updated_at) ON identity.users TO app_user;

GRANT SELECT ON catalog.categories, catalog.products, catalog.variants, catalog.price_rules,
                catalog.stock_items, identity.organisations, identity.trust_scores, orders.reviews
  TO app_public;

-- ---------------------------------------------------------------- enable RLS everywhere
-- Every table in the six schemas gets RLS and an app_service policy that sees all rows. A table with RLS
-- and no policy for a role and command refuses it, so app_user and app_public see only what follows.
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT schemaname, tablename FROM pg_tables
            WHERE schemaname IN ('identity', 'catalog', 'orders', 'payments', 'rfq', 'platform')
  LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', t.schemaname, t.tablename);
    EXECUTE format('CREATE POLICY service_all ON %I.%I FOR ALL TO app_service USING (true) WITH CHECK (true)',
                   t.schemaname, t.tablename);
  END LOOP;
END $$;

-- ---------------------------------------------------------------- identity
CREATE POLICY user_select ON identity.users FOR SELECT TO app_user USING (
  id = platform.current_user_id()
  OR EXISTS (SELECT 1 FROM identity.memberships m
              WHERE m.user_id = users.id AND m.organisation_id = platform.current_org_id() AND m.status = 'active'));
CREATE POLICY user_update ON identity.users FOR UPDATE TO app_user
  USING (id = platform.current_user_id()) WITH CHECK (id = platform.current_user_id());

CREATE POLICY user_select ON identity.organisations FOR SELECT TO app_user USING (
  id = platform.current_org_id()
  OR EXISTS (SELECT 1 FROM identity.memberships m
              WHERE m.organisation_id = organisations.id AND m.user_id = platform.current_user_id()
                AND m.status = 'active')
  OR (is_seller AND verification_status = 'verified'));
CREATE POLICY user_update ON identity.organisations FOR UPDATE TO app_user
  USING (id = platform.current_org_id()) WITH CHECK (id = platform.current_org_id());
CREATE POLICY public_select ON identity.organisations FOR SELECT TO app_public
  USING (is_seller AND verification_status = 'verified');

CREATE POLICY user_select ON identity.memberships FOR SELECT TO app_user
  USING (organisation_id = platform.current_org_id() OR user_id = platform.current_user_id());
CREATE POLICY user_insert ON identity.memberships FOR INSERT TO app_user
  WITH CHECK (organisation_id = platform.current_org_id());
CREATE POLICY user_update ON identity.memberships FOR UPDATE TO app_user
  USING (organisation_id = platform.current_org_id()) WITH CHECK (organisation_id = platform.current_org_id());

CREATE POLICY user_select ON identity.staff_roles FOR SELECT TO app_user
  USING (user_id = platform.current_user_id());

CREATE POLICY user_select ON identity.verification_cases FOR SELECT TO app_user
  USING (organisation_id = platform.current_org_id());
CREATE POLICY user_insert ON identity.verification_cases FOR INSERT TO app_user
  WITH CHECK (organisation_id = platform.current_org_id());

CREATE POLICY user_select ON identity.documents FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM identity.verification_cases c
                  WHERE c.id = documents.case_id AND c.organisation_id = platform.current_org_id()));
CREATE POLICY user_insert ON identity.documents FOR INSERT TO app_user
  WITH CHECK (EXISTS (SELECT 1 FROM identity.verification_cases c
                       WHERE c.id = documents.case_id AND c.organisation_id = platform.current_org_id()));

CREATE POLICY user_select ON identity.consents FOR SELECT TO app_user
  USING (user_id = platform.current_user_id());
CREATE POLICY user_insert ON identity.consents FOR INSERT TO app_user
  WITH CHECK (user_id = platform.current_user_id());

CREATE POLICY user_select ON identity.trust_events FOR SELECT TO app_user USING (
  (subject_type = 'organisation' AND subject_id = platform.current_org_id())
  OR (subject_type = 'user' AND subject_id = platform.current_user_id()));

CREATE POLICY user_select ON identity.trust_scores FOR SELECT TO app_user USING (true);
CREATE POLICY public_select ON identity.trust_scores FOR SELECT TO app_public USING (true);

-- ---------------------------------------------------------------- catalog
CREATE POLICY user_select ON catalog.categories FOR SELECT TO app_user USING (true);
CREATE POLICY public_select ON catalog.categories FOR SELECT TO app_public USING (true);

-- Own products in any status; other sellers' active products sold in B2C, or in any channel for a
-- verified organisation. Publishing (status active) needs a verified seller: the verification lock.
CREATE POLICY user_select ON catalog.products FOR SELECT TO app_user USING (
  seller_org_id = platform.current_org_id()
  OR (status = 'active' AND ('b2c' = ANY (channels) OR platform.org_is_verified(platform.current_org_id()))));
CREATE POLICY user_insert ON catalog.products FOR INSERT TO app_user WITH CHECK (
  seller_org_id = platform.current_org_id()
  AND (status <> 'active' OR platform.org_is_verified(seller_org_id)));
CREATE POLICY user_update ON catalog.products FOR UPDATE TO app_user
  USING (seller_org_id = platform.current_org_id())
  WITH CHECK (seller_org_id = platform.current_org_id()
              AND (status <> 'active' OR platform.org_is_verified(seller_org_id)));
CREATE POLICY public_select ON catalog.products FOR SELECT TO app_public
  USING (status = 'active' AND 'b2c' = ANY (channels));

CREATE POLICY user_select ON catalog.variants FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM catalog.products p WHERE p.id = variants.product_id));
CREATE POLICY user_insert ON catalog.variants FOR INSERT TO app_user
  WITH CHECK (EXISTS (SELECT 1 FROM catalog.products p
                       WHERE p.id = variants.product_id AND p.seller_org_id = platform.current_org_id()));
CREATE POLICY user_update ON catalog.variants FOR UPDATE TO app_user
  USING (EXISTS (SELECT 1 FROM catalog.products p
                  WHERE p.id = variants.product_id AND p.seller_org_id = platform.current_org_id()));
CREATE POLICY public_select ON catalog.variants FOR SELECT TO app_public
  USING (active AND EXISTS (SELECT 1 FROM catalog.products p WHERE p.id = variants.product_id));

-- Seller: all rules on its own variants. Others: B2C list prices; B2B and B2E list prices and their own
-- buyer-specific prices only when their organisation is verified (DB spec 11.2).
CREATE POLICY user_select ON catalog.price_rules FOR SELECT TO app_user USING (
  EXISTS (SELECT 1 FROM catalog.variants v JOIN catalog.products p ON p.id = v.product_id
           WHERE v.id = price_rules.variant_id AND p.seller_org_id = platform.current_org_id())
  OR (EXISTS (SELECT 1 FROM catalog.variants v WHERE v.id = price_rules.variant_id)
      AND ((buyer_org_id IS NULL AND channel = 'b2c')
           OR ((buyer_org_id IS NULL OR buyer_org_id = platform.current_org_id())
               AND platform.org_is_verified(platform.current_org_id())))));
CREATE POLICY user_insert ON catalog.price_rules FOR INSERT TO app_user
  WITH CHECK (EXISTS (SELECT 1 FROM catalog.variants v JOIN catalog.products p ON p.id = v.product_id
                       WHERE v.id = price_rules.variant_id AND p.seller_org_id = platform.current_org_id()));
CREATE POLICY user_update ON catalog.price_rules FOR UPDATE TO app_user
  USING (EXISTS (SELECT 1 FROM catalog.variants v JOIN catalog.products p ON p.id = v.product_id
                  WHERE v.id = price_rules.variant_id AND p.seller_org_id = platform.current_org_id()));
CREATE POLICY public_select ON catalog.price_rules FOR SELECT TO app_public
  USING (channel = 'b2c' AND buyer_org_id IS NULL
         AND EXISTS (SELECT 1 FROM catalog.variants v WHERE v.id = price_rules.variant_id));

CREATE POLICY user_select ON catalog.stock_items FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM catalog.variants v WHERE v.id = stock_items.variant_id));
CREATE POLICY user_insert ON catalog.stock_items FOR INSERT TO app_user
  WITH CHECK (EXISTS (SELECT 1 FROM catalog.variants v JOIN catalog.products p ON p.id = v.product_id
                       WHERE v.id = stock_items.variant_id AND p.seller_org_id = platform.current_org_id()));
CREATE POLICY user_update ON catalog.stock_items FOR UPDATE TO app_user
  USING (EXISTS (SELECT 1 FROM catalog.variants v JOIN catalog.products p ON p.id = v.product_id
                  WHERE v.id = stock_items.variant_id AND p.seller_org_id = platform.current_org_id()));
CREATE POLICY public_select ON catalog.stock_items FOR SELECT TO app_public
  USING (EXISTS (SELECT 1 FROM catalog.variants v WHERE v.id = stock_items.variant_id));

CREATE POLICY user_select ON catalog.stock_movements FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM catalog.variants v JOIN catalog.products p ON p.id = v.product_id
                  WHERE v.id = stock_movements.variant_id AND p.seller_org_id = platform.current_org_id()));
CREATE POLICY user_insert ON catalog.stock_movements FOR INSERT TO app_user
  WITH CHECK (EXISTS (SELECT 1 FROM catalog.variants v JOIN catalog.products p ON p.id = v.product_id
                       WHERE v.id = stock_movements.variant_id AND p.seller_org_id = platform.current_org_id()));

CREATE POLICY user_select ON catalog.stock_reservations FOR SELECT TO app_user USING (
  EXISTS (SELECT 1 FROM catalog.variants v JOIN catalog.products p ON p.id = v.product_id
           WHERE v.id = stock_reservations.variant_id AND p.seller_org_id = platform.current_org_id())
  OR EXISTS (SELECT 1 FROM orders.orders o WHERE o.id = stock_reservations.order_id));

-- ---------------------------------------------------------------- orders
-- Addresses: the owner, and the seller of an order delivered there (Architecture 6.1).
CREATE POLICY user_select ON orders.addresses FOR SELECT TO app_user USING (
  user_id = platform.current_user_id()
  OR EXISTS (SELECT 1 FROM orders.checkouts c JOIN orders.orders o ON o.checkout_id = c.id
              WHERE c.address_id = addresses.id AND o.seller_org_id = platform.current_org_id()));
CREATE POLICY user_write ON orders.addresses FOR ALL TO app_user
  USING (user_id = platform.current_user_id()) WITH CHECK (user_id = platform.current_user_id());

CREATE POLICY user_all ON orders.carts FOR ALL TO app_user
  USING (user_id = platform.current_user_id()) WITH CHECK (user_id = platform.current_user_id());
CREATE POLICY user_all ON orders.cart_lines FOR ALL TO app_user
  USING (EXISTS (SELECT 1 FROM orders.carts c WHERE c.id = cart_lines.cart_id))
  WITH CHECK (EXISTS (SELECT 1 FROM orders.carts c WHERE c.id = cart_lines.cart_id));

CREATE POLICY user_select ON orders.checkouts FOR SELECT TO app_user USING (
  buyer_user_id = platform.current_user_id()
  OR buyer_org_id = platform.current_org_id()
  OR EXISTS (SELECT 1 FROM orders.orders o
              WHERE o.checkout_id = checkouts.id AND o.seller_org_id = platform.current_org_id()));
CREATE POLICY user_insert ON orders.checkouts FOR INSERT TO app_user
  WITH CHECK (buyer_user_id = platform.current_user_id());
CREATE POLICY user_update ON orders.checkouts FOR UPDATE TO app_user
  USING (buyer_user_id = platform.current_user_id()) WITH CHECK (buyer_user_id = platform.current_user_id());

CREATE POLICY user_select ON orders.orders FOR SELECT TO app_user USING (
  seller_org_id = platform.current_org_id()
  OR buyer_user_id = platform.current_user_id()
  OR buyer_org_id = platform.current_org_id());
CREATE POLICY user_insert ON orders.orders FOR INSERT TO app_user
  WITH CHECK (buyer_user_id = platform.current_user_id());
CREATE POLICY user_update ON orders.orders FOR UPDATE TO app_user USING (
  seller_org_id = platform.current_org_id()
  OR buyer_user_id = platform.current_user_id()
  OR buyer_org_id = platform.current_org_id());

CREATE POLICY user_select ON orders.order_lines FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM orders.orders o WHERE o.id = order_lines.order_id));
CREATE POLICY user_insert ON orders.order_lines FOR INSERT TO app_user
  WITH CHECK (EXISTS (SELECT 1 FROM orders.orders o
                       WHERE o.id = order_lines.order_id AND o.buyer_user_id = platform.current_user_id()));

CREATE POLICY user_select ON orders.order_status_history FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM orders.orders o WHERE o.id = order_status_history.order_id));
CREATE POLICY user_insert ON orders.order_status_history FOR INSERT TO app_user
  WITH CHECK (EXISTS (SELECT 1 FROM orders.orders o WHERE o.id = order_status_history.order_id));

CREATE POLICY user_select ON orders.order_transitions FOR SELECT TO app_user USING (true);

CREATE POLICY user_all ON orders.shipments FOR ALL TO app_user
  USING (EXISTS (SELECT 1 FROM orders.orders o WHERE o.id = shipments.order_id))
  WITH CHECK (EXISTS (SELECT 1 FROM orders.orders o
                       WHERE o.id = shipments.order_id AND o.seller_org_id = platform.current_org_id()));

CREATE POLICY user_select ON orders.disputes FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM orders.orders o WHERE o.id = disputes.order_id));
CREATE POLICY user_insert ON orders.disputes FOR INSERT TO app_user
  WITH CHECK (opened_by = platform.current_user_id()
              AND EXISTS (SELECT 1 FROM orders.orders o WHERE o.id = disputes.order_id));

CREATE POLICY user_select ON orders.reviews FOR SELECT TO app_user USING (
  status = 'published'
  OR author_id = platform.current_user_id()
  OR EXISTS (SELECT 1 FROM orders.orders o WHERE o.id = reviews.order_id));
CREATE POLICY user_insert ON orders.reviews FOR INSERT TO app_user
  WITH CHECK (author_id = platform.current_user_id()
              AND EXISTS (SELECT 1 FROM orders.orders o
                           WHERE o.id = reviews.order_id AND o.buyer_user_id = platform.current_user_id()));
CREATE POLICY public_select ON orders.reviews FOR SELECT TO app_public USING (status = 'published');

-- ---------------------------------------------------------------- payments (read-only for app_user)
CREATE POLICY user_select ON payments.payments FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM orders.checkouts c WHERE c.id = payments.checkout_id));
CREATE POLICY user_select ON payments.refunds FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM orders.orders o WHERE o.id = refunds.order_id));
CREATE POLICY user_select ON payments.payouts FOR SELECT TO app_user
  USING (seller_org_id = platform.current_org_id());
CREATE POLICY user_select ON payments.fee_rules FOR SELECT TO app_user USING (true);
CREATE POLICY user_select ON payments.ledger_accounts FOR SELECT TO app_user
  USING (owner_type = 'seller' AND owner_id = platform.current_org_id());
CREATE POLICY user_select ON payments.ledger_entries FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM payments.ledger_accounts a WHERE a.id = ledger_entries.account_id));
CREATE POLICY user_select ON payments.invoices FOR SELECT TO app_user USING (
  seller_org_id = platform.current_org_id()
  OR buyer_user_id = platform.current_user_id()
  OR buyer_org_id = platform.current_org_id());
-- payments.reconciliation_items: staff only (app_service).

-- ---------------------------------------------------------------- rfq
CREATE POLICY user_all ON rfq.requisitions FOR ALL TO app_user
  USING (enterprise_org_id = platform.current_org_id())
  WITH CHECK (enterprise_org_id = platform.current_org_id());

CREATE POLICY user_select ON rfq.approvals FOR SELECT TO app_user USING (
  approver_user_id = platform.current_user_id()
  OR rfq.approval_org(subject_type, subject_id) = platform.current_org_id());
CREATE POLICY user_insert ON rfq.approvals FOR INSERT TO app_user
  WITH CHECK (rfq.approval_org(subject_type, subject_id) = platform.current_org_id());
CREATE POLICY user_update ON rfq.approvals FOR UPDATE TO app_user
  USING (approver_user_id = platform.current_user_id())
  WITH CHECK (approver_user_id = platform.current_user_id());

-- The enterprise always; invited suppliers; any verified seller once the RFQ is open or later (the feed).
CREATE POLICY user_select ON rfq.rfqs FOR SELECT TO app_user USING (
  enterprise_org_id = platform.current_org_id()
  OR rfq.is_invited(id, platform.current_org_id())
  OR (status IN ('open', 'closed', 'evaluation', 'awarded', 'po_issued', 'delivery', 'completed')
      AND platform.org_is_verified_seller(platform.current_org_id())));
CREATE POLICY user_insert ON rfq.rfqs FOR INSERT TO app_user
  WITH CHECK (enterprise_org_id = platform.current_org_id());
CREATE POLICY user_update ON rfq.rfqs FOR UPDATE TO app_user
  USING (enterprise_org_id = platform.current_org_id())
  WITH CHECK (enterprise_org_id = platform.current_org_id());

CREATE POLICY user_select ON rfq.rfq_lines FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM rfq.rfqs r WHERE r.id = rfq_lines.rfq_id));
CREATE POLICY user_write ON rfq.rfq_lines FOR INSERT TO app_user
  WITH CHECK (rfq.owner_of(rfq_id) = platform.current_org_id());
CREATE POLICY user_update ON rfq.rfq_lines FOR UPDATE TO app_user
  USING (rfq.owner_of(rfq_id) = platform.current_org_id());

CREATE POLICY user_select ON rfq.rfq_invites FOR SELECT TO app_user USING (
  supplier_org_id = platform.current_org_id() OR rfq.owner_of(rfq_id) = platform.current_org_id());
CREATE POLICY user_insert ON rfq.rfq_invites FOR INSERT TO app_user
  WITH CHECK (rfq.owner_of(rfq_id) = platform.current_org_id());

-- A bid: its supplier and the RFQ's enterprise, never another bidder.
CREATE POLICY user_select ON rfq.bids FOR SELECT TO app_user USING (
  supplier_org_id = platform.current_org_id() OR rfq.owner_of(rfq_id) = platform.current_org_id());
CREATE POLICY user_insert ON rfq.bids FOR INSERT TO app_user
  WITH CHECK (supplier_org_id = platform.current_org_id());
CREATE POLICY user_update ON rfq.bids FOR UPDATE TO app_user USING (
  supplier_org_id = platform.current_org_id() OR rfq.owner_of(rfq_id) = platform.current_org_id());

CREATE POLICY user_select ON rfq.bid_lines FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM rfq.bids b WHERE b.id = bid_lines.bid_id));
CREATE POLICY user_insert ON rfq.bid_lines FOR INSERT TO app_user
  WITH CHECK (EXISTS (SELECT 1 FROM rfq.bids b
                       WHERE b.id = bid_lines.bid_id AND b.supplier_org_id = platform.current_org_id()));

CREATE POLICY user_select ON rfq.awards FOR SELECT TO app_user USING (
  supplier_org_id = platform.current_org_id() OR rfq.owner_of(rfq_id) = platform.current_org_id());
CREATE POLICY user_insert ON rfq.awards FOR INSERT TO app_user
  WITH CHECK (rfq.owner_of(rfq_id) = platform.current_org_id());

CREATE POLICY user_select ON rfq.award_lines FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM rfq.awards a WHERE a.id = award_lines.award_id));
CREATE POLICY user_insert ON rfq.award_lines FOR INSERT TO app_user
  WITH CHECK (EXISTS (SELECT 1 FROM rfq.awards a
                       WHERE a.id = award_lines.award_id AND rfq.owner_of(a.rfq_id) = platform.current_org_id()));

CREATE POLICY user_select ON rfq.purchase_orders FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM rfq.awards a WHERE a.id = purchase_orders.award_id));
CREATE POLICY user_insert ON rfq.purchase_orders FOR INSERT TO app_user
  WITH CHECK (EXISTS (SELECT 1 FROM rfq.awards a
                       WHERE a.id = purchase_orders.award_id
                         AND rfq.owner_of(a.rfq_id) = platform.current_org_id()));
CREATE POLICY user_update ON rfq.purchase_orders FOR UPDATE TO app_user
  USING (EXISTS (SELECT 1 FROM rfq.awards a WHERE a.id = purchase_orders.award_id));

-- ---------------------------------------------------------------- platform
-- Audit log and outbox are write-only for app_user: inserts must not use RETURNING.
CREATE POLICY user_insert ON platform.audit_log FOR INSERT TO app_user
  WITH CHECK (actor_user_id = platform.current_user_id());
CREATE POLICY user_insert ON platform.outbox FOR INSERT TO app_user WITH CHECK (true);

CREATE POLICY user_select ON platform.notifications FOR SELECT TO app_user
  USING (user_id = platform.current_user_id());
CREATE POLICY user_update ON platform.notifications FOR UPDATE TO app_user
  USING (user_id = platform.current_user_id()) WITH CHECK (user_id = platform.current_user_id());

CREATE POLICY user_all ON platform.notification_preferences FOR ALL TO app_user
  USING (user_id = platform.current_user_id()) WITH CHECK (user_id = platform.current_user_id());

CREATE POLICY user_all ON platform.assistant_sessions FOR ALL TO app_user
  USING (user_id = platform.current_user_id()) WITH CHECK (user_id = platform.current_user_id());
CREATE POLICY user_all ON platform.assistant_messages FOR ALL TO app_user
  USING (EXISTS (SELECT 1 FROM platform.assistant_sessions s WHERE s.id = assistant_messages.session_id))
  WITH CHECK (EXISTS (SELECT 1 FROM platform.assistant_sessions s WHERE s.id = assistant_messages.session_id));

CREATE POLICY user_select ON platform.settings FOR SELECT TO app_user USING (true);
-- Stored responses for Idempotency-Key replays (ADR 0004, DB spec 10.1).
-- A row is written in the same transaction as the change it protects; a failed request rolls back with it.
CREATE TABLE platform.idempotency_keys (
  user_id         uuid NOT NULL REFERENCES identity.users,
  idempotency_key uuid NOT NULL,
  route           text NOT NULL,
  request_hash    text NOT NULL,
  response_status int CHECK (response_status BETWEEN 100 AND 599),
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  PRIMARY KEY (user_id, idempotency_key),
  CHECK (expires_at > created_at)
);
CREATE INDEX idempotency_keys_expiry ON platform.idempotency_keys (expires_at);

GRANT SELECT, INSERT, UPDATE ON platform.idempotency_keys TO app_user, app_service;
GRANT DELETE ON platform.idempotency_keys TO app_service;

ALTER TABLE platform.idempotency_keys ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_all ON platform.idempotency_keys FOR ALL TO app_service USING (true) WITH CHECK (true);
CREATE POLICY user_all ON platform.idempotency_keys FOR ALL TO app_user
  USING (user_id = platform.current_user_id()) WITH CHECK (user_id = platform.current_user_id());
-- Tamper-evident audit hashes (NFR-SEC-06, TC-NFR-SEC-06; ADR 0005).
-- The hash in 06_platform.sql could not be recomputed reliably: it read occurred_at in the session's time
-- zone, joined fields without separators and left actor_org_id out. audit_first_break() only compared links,
-- so a row whose content changed still looked intact. Each row's hash is now a fixed function of its stored
-- columns, and the check recomputes it.

-- One field of the hash input: '~' for NULL, otherwise its length, a colon and the value, so no two
-- different rows can produce the same input by moving text from one field into the next.
CREATE FUNCTION platform.audit_field(p_value text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN p_value IS NULL THEN '~' ELSE length(p_value)::text || ':' || p_value END
$$;

-- The hash of one audit row. Time is written in UTC to the microsecond, so the session time zone
-- cannot change it; jsonb prints in one canonical form, so details hash the same however they were sent.
CREATE FUNCTION platform.audit_row_hash(
  p_prev_hash bytea, p_occurred_at timestamptz, p_actor_user_id uuid, p_actor_org_id uuid,
  p_action text, p_subject_type text, p_subject_id uuid, p_details jsonb
) RETURNS bytea
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT sha256(convert_to(
    'audit-v2|' ||
    platform.audit_field(encode(p_prev_hash, 'hex')) ||
    platform.audit_field(to_char(p_occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) ||
    platform.audit_field(p_actor_user_id::text) ||
    platform.audit_field(p_actor_org_id::text) ||
    platform.audit_field(p_action) ||
    platform.audit_field(p_subject_type) ||
    platform.audit_field(p_subject_id::text) ||
    platform.audit_field(p_details::text),
    'UTF8'))
$$;

-- Replaces the 06 trigger function. The database sets the time, so a caller cannot backdate a row.
-- SECURITY DEFINER as in 07_rls.sql: app_user may insert but not read the log, and the trigger must read
-- the previous row's hash.
CREATE OR REPLACE FUNCTION platform.audit_chain() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_prev bytea;
BEGIN
  PERFORM pg_advisory_xact_lock(727001);
  SELECT row_hash INTO v_prev FROM platform.audit_log ORDER BY id DESC LIMIT 1;
  NEW.occurred_at := now();
  NEW.prev_hash := v_prev;
  NEW.row_hash := platform.audit_row_hash(v_prev, NEW.occurred_at, NEW.actor_user_id, NEW.actor_org_id,
                                          NEW.action, NEW.subject_type, NEW.subject_id, NEW.details);
  RETURN NEW;
END $$;

-- The first row whose link to its predecessor is wrong or whose own hash does not match its content;
-- NULL when the chain is intact. Removing the newest rows leaves no break: ADR 0005 covers anchoring.
CREATE OR REPLACE FUNCTION platform.audit_first_break() RETURNS bigint
LANGUAGE sql STABLE AS $$
  SELECT id FROM (
    SELECT id, prev_hash, row_hash,
           lag(row_hash) OVER (ORDER BY id) AS expected_prev,
           platform.audit_row_hash(prev_hash, occurred_at, actor_user_id, actor_org_id,
                                   action, subject_type, subject_id, details) AS expected_hash
      FROM platform.audit_log
  ) t
  WHERE prev_hash IS DISTINCT FROM expected_prev OR row_hash IS DISTINCT FROM expected_hash
  ORDER BY id LIMIT 1
$$;
-- Accounts and sign-in (ADR 0007): the 18+ declaration as a consent purpose (NFR-CMP-10) and
-- authenticator-app factors with recovery codes (NFR-SEC-03). Sessions, one-time codes and attempt
-- counters live in Redis, not here.

-- "I am 18 or older" is recorded like every other consent: versioned, timed, append-only (NFR-CMP-01).
ALTER TABLE identity.consents DROP CONSTRAINT consents_purpose_check;
ALTER TABLE identity.consents ADD CONSTRAINT consents_purpose_check CHECK (purpose IN
  ('terms', 'privacy', 'marketing_sms', 'marketing_email', 'ai_assistant', 'age_18'));

-- One authenticator app per user. The secret is encrypted by the API with a key from the secret store;
-- the database never holds it in the clear. confirmed_at stays null until the user enters a first code.
-- last_step is the last accepted 30-second step, so a code cannot be used twice.
CREATE TABLE identity.mfa_factors (
  user_id       uuid PRIMARY KEY REFERENCES identity.users,
  kind          text NOT NULL DEFAULT 'totp' CHECK (kind = 'totp'),
  secret_cipher bytea NOT NULL,
  key_version   int NOT NULL DEFAULT 1 CHECK (key_version > 0),
  confirmed_at  timestamptz,
  last_step     bigint,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Single-use recovery codes, stored hashed. A used code keeps its row with used_at set.
CREATE TABLE identity.mfa_recovery_codes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES identity.users,
  code_hash  text NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, code_hash)
);
CREATE INDEX mfa_recovery_codes_unused ON identity.mfa_recovery_codes (user_id) WHERE used_at IS NULL;

-- Signed-in users manage their own factor; sign-in (app_service) checks it.
GRANT SELECT, INSERT, UPDATE, DELETE ON identity.mfa_factors, identity.mfa_recovery_codes TO app_user, app_service;

ALTER TABLE identity.mfa_factors ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.mfa_recovery_codes ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_all ON identity.mfa_factors FOR ALL TO app_service USING (true) WITH CHECK (true);
CREATE POLICY service_all ON identity.mfa_recovery_codes FOR ALL TO app_service USING (true) WITH CHECK (true);
CREATE POLICY user_all ON identity.mfa_factors FOR ALL TO app_user
  USING (user_id = platform.current_user_id()) WITH CHECK (user_id = platform.current_user_id());
CREATE POLICY user_all ON identity.mfa_recovery_codes FOR ALL TO app_user
  USING (user_id = platform.current_user_id()) WITH CHECK (user_id = platform.current_user_id());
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
-- Sprint 3 task 9 (FR-PLT-45, TC-PLT-45; SRS 9.3): audit rows are kept at least 24 months, so nothing may purge
-- them. 06_platform.sql refuses UPDATE and DELETE row by row, but row triggers do not fire on TRUNCATE, and the
-- table owner (the role that runs migrations) holds TRUNCATE. This statement trigger refuses it for every role.
-- The application roles hold no DELETE or TRUNCATE grant (07_rls.sql). A purge of rows older than 24 months
-- would be a decided exception to this rule, built with the retention jobs (ADR 0005, Limits).
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON platform.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION platform.forbid_change();
-- Catalogue rules (Sprint 4 task 1; FR-PLT-14, FR-PLT-16, FR-SEL-02; ADR 0009).
-- 1. Categories: the shape of a required attribute, a tree without loops, and changes by admins only.
-- 2. Products: a new product goes into an active category; sending it for review needs every required
--    attribute of its category and an RWF price for each channel it is visible in.
-- 3. catalog.variant_costs: the seller's unit cost, which buyers never see (TC-SEL-02).
-- 4. catalog.product_images: a product's photos in order, up to the configured number.

INSERT INTO platform.settings (setting_key, setting_value) VALUES ('catalog.max_images_per_product', '8');

-- ---------------------------------------------------------------- 1. categories
-- A required attribute is {"key", "label", "type"} with type text, number or choice; a choice lists its
-- options. Keys are unique within a category (ADR 0009).
CREATE FUNCTION catalog.valid_required_attributes(p jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_typeof(p) = 'array'
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(p) a
        WHERE jsonb_typeof(a) <> 'object'
           OR coalesce(a ->> 'key', '') !~ '^[a-z][a-z0-9_]{0,39}$'
           OR coalesce(btrim(a ->> 'label'), '') = ''
           OR coalesce(a ->> 'type', '') NOT IN ('text', 'number', 'choice')
           OR (a ->> 'type' = 'choice' AND (jsonb_typeof(a -> 'options') IS DISTINCT FROM 'array'
                                            OR jsonb_array_length(a -> 'options') = 0
                                            OR EXISTS (SELECT 1 FROM jsonb_array_elements(a -> 'options') o
                                                        WHERE jsonb_typeof(o) <> 'string' OR btrim(o #>> '{}') = '')))
           OR (a ->> 'type' <> 'choice' AND a ? 'options')
           OR EXISTS (SELECT 1 FROM jsonb_object_keys(a) k WHERE k NOT IN ('key', 'label', 'type', 'options')))
     AND (SELECT count(*) FROM jsonb_array_elements(p)) = (SELECT count(DISTINCT a ->> 'key') FROM jsonb_array_elements(p) a)
$$;

ALTER TABLE catalog.categories
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT categories_required_attributes_shape CHECK (catalog.valid_required_attributes(required_attributes)),
  ADD CONSTRAINT categories_slug_format CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  ADD CONSTRAINT categories_name_given CHECK (btrim(name) <> '');

-- A parent cannot be the category itself or one of its descendants.
CREATE FUNCTION catalog.category_tree_rules() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.parent_id IS NOT NULL AND EXISTS (
    WITH RECURSIVE up AS (
      SELECT id, parent_id FROM catalog.categories WHERE id = NEW.parent_id
      UNION
      SELECT c.id, c.parent_id FROM catalog.categories c JOIN up ON c.id = up.parent_id
    ) SELECT 1 FROM up WHERE id = NEW.id) THEN
    RAISE EXCEPTION 'a category cannot sit under itself or one of its own subcategories' USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER category_tree_rules BEFORE INSERT OR UPDATE ON catalog.categories
  FOR EACH ROW EXECUTE FUNCTION catalog.category_tree_rules();

-- Categories change only through these functions, and only for an admin (FR-PLT-16). The API calls them
-- as app_service and writes the audit row in the same transaction (ADR 0005). A category is turned off,
-- never deleted: products keep pointing at it.
CREATE FUNCTION catalog.require_category_admin(p_actor uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF p_actor IS NULL OR NOT identity.is_staff(p_actor, 'admin') THEN
    RAISE EXCEPTION 'permission denied: only an admin manages categories' USING ERRCODE = 'insufficient_privilege';
  END IF;
END $$;

CREATE FUNCTION catalog.create_category(p_actor uuid, p_slug text, p_name text, p_parent uuid,
                                        p_sort_order int, p_required_attributes jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  PERFORM catalog.require_category_admin(p_actor);
  INSERT INTO catalog.categories (slug, name, parent_id, sort_order, required_attributes)
  VALUES (p_slug, btrim(p_name), p_parent, coalesce(p_sort_order, 0), coalesce(p_required_attributes, '[]'))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- A NULL argument leaves that field unchanged; p_clear_parent moves the category to the top level.
CREATE FUNCTION catalog.update_category(p_actor uuid, p_id uuid, p_name text, p_parent uuid, p_clear_parent boolean,
                                        p_sort_order int, p_required_attributes jsonb, p_active boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM catalog.require_category_admin(p_actor);
  UPDATE catalog.categories
     SET name = coalesce(btrim(p_name), name),
         parent_id = CASE WHEN p_clear_parent THEN NULL ELSE coalesce(p_parent, parent_id) END,
         sort_order = coalesce(p_sort_order, sort_order),
         required_attributes = coalesce(p_required_attributes, required_attributes),
         active = coalesce(p_active, active)
   WHERE id = p_id;
  RETURN FOUND;
END $$;

REVOKE INSERT, UPDATE ON catalog.categories FROM app_user;

-- ---------------------------------------------------------------- 2. products
-- The required keys of a category that a product's attributes leave empty, in the category's order.
CREATE FUNCTION catalog.missing_attributes(p_category uuid, p_attributes jsonb) RETURNS text[]
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(array_agg(a.def ->> 'key' ORDER BY a.n), ARRAY[]::text[])
    FROM catalog.categories c, jsonb_array_elements(c.required_attributes) WITH ORDINALITY a(def, n)
   WHERE c.id = p_category
     AND coalesce(btrim(p_attributes ->> (a.def ->> 'key')), '') = ''
$$;

-- The channels of a product that have no active variant with a list price (minimum quantity 1, no
-- buyer, valid now) in that channel.
CREATE FUNCTION catalog.unpriced_channels(p_product uuid, p_channels text[]) RETURNS text[]
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(array_agg(ch ORDER BY ch), ARRAY[]::text[])
    FROM unnest(p_channels) ch
   WHERE NOT EXISTS (
     SELECT 1 FROM catalog.variants v JOIN catalog.price_rules r ON r.variant_id = v.id
      WHERE v.product_id = p_product AND v.active AND r.channel = ch AND r.buyer_org_id IS NULL
        AND r.min_qty = 1 AND r.valid_from <= now() AND (r.valid_to IS NULL OR r.valid_to > now()))
$$;

CREATE FUNCTION catalog.product_rules() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_missing text[];
BEGIN
  IF (TG_OP = 'INSERT' OR NEW.category_id IS DISTINCT FROM OLD.category_id)
     AND NOT EXISTS (SELECT 1 FROM catalog.categories WHERE id = NEW.category_id AND active) THEN
    RAISE EXCEPTION 'category % is turned off', NEW.category_id USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'pending_review' AND (TG_OP = 'INSERT' OR OLD.status <> 'pending_review') THEN
    v_missing := catalog.missing_attributes(NEW.category_id, NEW.attributes);
    IF cardinality(v_missing) > 0 THEN
      RAISE EXCEPTION 'missing required attributes: %', array_to_string(v_missing, ', ')
        USING ERRCODE = 'check_violation', DETAIL = 'missing_attributes:' || array_to_string(v_missing, ',');
    END IF;
    v_missing := catalog.unpriced_channels(NEW.id, NEW.channels);
    IF cardinality(v_missing) > 0 THEN
      RAISE EXCEPTION 'no RWF price for channels: %', array_to_string(v_missing, ', ')
        USING ERRCODE = 'check_violation', DETAIL = 'unpriced_channels:' || array_to_string(v_missing, ',');
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER product_rules BEFORE INSERT OR UPDATE OF category_id, status ON catalog.products
  FOR EACH ROW EXECUTE FUNCTION catalog.product_rules();

-- ---------------------------------------------------------------- 3. unit cost (TC-SEL-02)
-- In its own table because the public role reads variants: a cost must never reach a buyer.
CREATE TABLE catalog.variant_costs (
  variant_id uuid PRIMARY KEY REFERENCES catalog.variants,
  unit_cost  bigint NOT NULL CHECK (unit_cost >= 0),
  updated_by uuid REFERENCES identity.users,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- 4. images
-- The file has passed the upload checks (ADR 0008) and sits in the public images bucket.
CREATE TABLE catalog.product_images (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id   uuid NOT NULL REFERENCES catalog.products,
  storage_key  text NOT NULL UNIQUE,
  sha256       text NOT NULL,
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes   int NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  width        int CHECK (width > 0),
  height       int CHECK (height > 0),
  alt_text     text NOT NULL DEFAULT '',
  sort_order   int NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  created_by   uuid REFERENCES identity.users,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX product_images_product ON catalog.product_images (product_id, sort_order);

CREATE FUNCTION catalog.product_image_limit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_max int;
BEGIN
  SELECT (setting_value #>> '{}')::int INTO v_max FROM platform.settings WHERE setting_key = 'catalog.max_images_per_product';
  PERFORM 1 FROM catalog.products WHERE id = NEW.product_id FOR UPDATE;
  IF (SELECT count(*) FROM catalog.product_images WHERE product_id = NEW.product_id) >= v_max THEN
    RAISE EXCEPTION 'a product has at most % images', v_max USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER product_image_limit BEFORE INSERT ON catalog.product_images
  FOR EACH ROW EXECUTE FUNCTION catalog.product_image_limit();

-- ---------------------------------------------------------------- grants and RLS (ADR 0003)
GRANT SELECT, INSERT, UPDATE ON catalog.variant_costs TO app_user, app_service;
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.product_images TO app_user, app_service;
GRANT SELECT ON catalog.product_images TO app_public;
ALTER TABLE catalog.variant_costs ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog.product_images ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_all ON catalog.variant_costs FOR ALL TO app_service USING (true) WITH CHECK (true);
CREATE POLICY service_all ON catalog.product_images FOR ALL TO app_service USING (true) WITH CHECK (true);

-- Costs: the seller's own organisation only.
CREATE POLICY user_select ON catalog.variant_costs FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM catalog.variants v JOIN catalog.products p ON p.id = v.product_id
                  WHERE v.id = variant_costs.variant_id AND p.seller_org_id = platform.current_org_id()));
CREATE POLICY user_insert ON catalog.variant_costs FOR INSERT TO app_user
  WITH CHECK (EXISTS (SELECT 1 FROM catalog.variants v JOIN catalog.products p ON p.id = v.product_id
                       WHERE v.id = variant_costs.variant_id AND p.seller_org_id = platform.current_org_id()));
CREATE POLICY user_update ON catalog.variant_costs FOR UPDATE TO app_user
  USING (EXISTS (SELECT 1 FROM catalog.variants v JOIN catalog.products p ON p.id = v.product_id
                  WHERE v.id = variant_costs.variant_id AND p.seller_org_id = platform.current_org_id()));

-- Images follow their product: whoever may see the product sees its photos; the seller changes them.
CREATE POLICY user_select ON catalog.product_images FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM catalog.products p WHERE p.id = product_images.product_id));
CREATE POLICY public_select ON catalog.product_images FOR SELECT TO app_public
  USING (EXISTS (SELECT 1 FROM catalog.products p WHERE p.id = product_images.product_id));
CREATE POLICY user_insert ON catalog.product_images FOR INSERT TO app_user
  WITH CHECK (EXISTS (SELECT 1 FROM catalog.products p
                       WHERE p.id = product_images.product_id AND p.seller_org_id = platform.current_org_id()));
CREATE POLICY user_update ON catalog.product_images FOR UPDATE TO app_user
  USING (EXISTS (SELECT 1 FROM catalog.products p
                  WHERE p.id = product_images.product_id AND p.seller_org_id = platform.current_org_id()));
CREATE POLICY user_delete ON catalog.product_images FOR DELETE TO app_user
  USING (EXISTS (SELECT 1 FROM catalog.products p
                  WHERE p.id = product_images.product_id AND p.seller_org_id = platform.current_org_id()));

REVOKE ALL ON FUNCTION catalog.require_category_admin(uuid),
                       catalog.create_category(uuid, text, text, uuid, int, jsonb),
                       catalog.update_category(uuid, uuid, text, uuid, boolean, int, jsonb, boolean),
                       catalog.missing_attributes(uuid, jsonb), catalog.unpriced_channels(uuid, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog.create_category(uuid, text, text, uuid, int, jsonb),
                          catalog.update_category(uuid, uuid, text, uuid, boolean, int, jsonb, boolean) TO app_service;
GRANT EXECUTE ON FUNCTION catalog.missing_attributes(uuid, jsonb), catalog.unpriced_channels(uuid, text[])
  TO app_user, app_service;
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
