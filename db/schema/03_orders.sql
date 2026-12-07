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
