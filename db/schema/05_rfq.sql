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
