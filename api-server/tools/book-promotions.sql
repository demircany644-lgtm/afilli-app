-- Additive schema for free requests and paid-price configuration. Existing books and request history are unchanged.
BEGIN;
SELECT pg_advisory_xact_lock(hashtext('afilli-book-promotions-schema'));

CREATE TABLE IF NOT EXISTS book_promotion_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id=true),
  enabled boolean NOT NULL DEFAULT true,
  allowed_durations integer[] NOT NULL DEFAULT ARRAY[3,7,15,30],
  paid_price_3_kurus integer,
  paid_price_5_kurus integer,
  paid_price_7_kurus integer,
  paid_price_10_kurus integer,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text REFERENCES community_users(id) ON DELETE SET NULL,
  CONSTRAINT book_promotion_duration_values CHECK (
    cardinality(allowed_durations) BETWEEN 1 AND 4
    AND allowed_durations <@ ARRAY[3,7,15,30]::integer[]
  ),
  CONSTRAINT book_promotion_paid_price_values CHECK (
    (paid_price_3_kurus IS NULL OR paid_price_3_kurus > 0)
    AND (paid_price_5_kurus IS NULL OR paid_price_5_kurus > 0)
    AND (paid_price_10_kurus IS NULL OR paid_price_10_kurus > 0)
  )
);
ALTER TABLE book_promotion_settings ADD COLUMN IF NOT EXISTS paid_price_3_kurus integer;
ALTER TABLE book_promotion_settings ADD COLUMN IF NOT EXISTS paid_price_5_kurus integer;
ALTER TABLE book_promotion_settings ADD COLUMN IF NOT EXISTS paid_price_7_kurus integer;
ALTER TABLE book_promotion_settings ADD COLUMN IF NOT EXISTS paid_price_10_kurus integer;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='book_promotion_paid_price_7_values') THEN
    ALTER TABLE book_promotion_settings ADD CONSTRAINT book_promotion_paid_price_7_values
      CHECK (paid_price_7_kurus IS NULL OR paid_price_7_kurus > 0);
  END IF;
END $$;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='book_promotion_paid_price_values') THEN
    ALTER TABLE book_promotion_settings ADD CONSTRAINT book_promotion_paid_price_values CHECK (
      (paid_price_3_kurus IS NULL OR paid_price_3_kurus > 0)
      AND (paid_price_5_kurus IS NULL OR paid_price_5_kurus > 0)
      AND (paid_price_10_kurus IS NULL OR paid_price_10_kurus > 0)
    );
  END IF;
END $$;
INSERT INTO book_promotion_settings(id,enabled,allowed_durations)
VALUES(true,true,ARRAY[3,7,15,30]) ON CONFLICT(id) DO NOTHING;

CREATE TABLE IF NOT EXISTS book_promotion_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  book_id uuid REFERENCES authored_books(id) ON DELETE SET NULL,
  author_id text REFERENCES community_users(id) ON DELETE SET NULL,
  client_request_id uuid NOT NULL,
  book_title text NOT NULL,
  cover_snapshot text,
  author_nickname text NOT NULL,
  author_avatar text,
  duration_days integer NOT NULL CHECK (duration_days IN (3,7,10,15,30)),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','rejected','expired')),
  decision text CHECK (decision IS NULL OR decision IN ('free','paid','reject')),
  decision_note text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  decided_by text REFERENCES community_users(id) ON DELETE SET NULL,
  starts_at timestamptz,
  expires_at timestamptz,
  CONSTRAINT book_promotion_active_dates CHECK (
    status <> 'active' OR (starts_at IS NOT NULL AND expires_at IS NOT NULL)
  ),
  CONSTRAINT book_promotion_author_request_id UNIQUE(author_id,client_request_id)
);
ALTER TABLE book_promotion_requests ADD COLUMN IF NOT EXISTS payment_request_id uuid
  REFERENCES community_chat_payment_requests(id) ON DELETE SET NULL;
ALTER TABLE book_promotion_requests DROP CONSTRAINT IF EXISTS book_promotion_duration;
ALTER TABLE book_promotion_requests DROP CONSTRAINT IF EXISTS book_promotion_requests_duration_days_check;
ALTER TABLE book_promotion_requests ADD CONSTRAINT book_promotion_duration
  CHECK (duration_days IN (3,7,10,15,30));
ALTER TABLE book_promotion_requests DROP CONSTRAINT IF EXISTS book_promotion_decision;
ALTER TABLE book_promotion_requests DROP CONSTRAINT IF EXISTS book_promotion_requests_decision_check;
ALTER TABLE book_promotion_requests ADD CONSTRAINT book_promotion_decision
  CHECK (decision IS NULL OR decision IN ('free','paid','reject'));
CREATE UNIQUE INDEX IF NOT EXISTS book_promotion_payment_request
  ON book_promotion_requests(payment_request_id) WHERE payment_request_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS book_promotion_one_open_per_book
  ON book_promotion_requests(book_id)
  WHERE book_id IS NOT NULL AND status IN ('pending','active');
CREATE INDEX IF NOT EXISTS book_promotion_requests_queue ON book_promotion_requests(status,requested_at,id);
CREATE INDEX IF NOT EXISTS book_promotion_requests_author ON book_promotion_requests(author_id,requested_at,id);
CREATE INDEX IF NOT EXISTS book_promotion_requests_expiry ON book_promotion_requests(status,expires_at);

ALTER TABLE community_chat_payment_requests
  ADD COLUMN IF NOT EXISTS amount_kurus integer,
  ADD COLUMN IF NOT EXISTS promotion_book_id uuid REFERENCES authored_books(id) ON DELETE SET NULL;
ALTER TABLE community_chat_payment_requests
  DROP CONSTRAINT IF EXISTS community_chat_payment_requests_purpose,
  ADD CONSTRAINT community_chat_payment_requests_purpose
    CHECK (purpose IN ('membership','room','book_promotion'));
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='community_chat_payment_requests_amount_kurus') THEN
    ALTER TABLE community_chat_payment_requests ADD CONSTRAINT community_chat_payment_requests_amount_kurus
      CHECK (amount_kurus IS NULL OR amount_kurus BETWEEN 1 AND 100000000);
  END IF;
END $$;
ALTER TABLE community_chat_room_notices
  DROP CONSTRAINT IF EXISTS community_chat_room_notices_kind;
ALTER TABLE community_chat_room_notices
  ADD CONSTRAINT community_chat_room_notices_kind CHECK (kind IN (
    'room_closed','room_reopened','room_expired','room_expiring','room_request_approved','room_request_rejected',
    'membership_approved','membership_rejected','membership_revoked','room_payment_rejected',
    'book_promotion_approved','book_promotion_rejected'));
COMMIT;
