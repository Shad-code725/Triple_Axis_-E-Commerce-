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
