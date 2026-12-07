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
