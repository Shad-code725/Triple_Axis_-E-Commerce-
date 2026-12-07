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
