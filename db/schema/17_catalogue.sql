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
