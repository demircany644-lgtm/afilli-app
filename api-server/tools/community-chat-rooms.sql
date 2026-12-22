ALTER TABLE community_chat_rooms
  ADD COLUMN IF NOT EXISTS reopened_at timestamptz,
  ADD COLUMN IF NOT EXISTS expires_at timestamptz;

ALTER TABLE community_chat_room_requests
  ADD COLUMN IF NOT EXISTS fee_try integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS duration_days integer NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS receipt_client_id uuid,
  ADD COLUMN IF NOT EXISTS receipt_content_type text,
  ADD COLUMN IF NOT EXISTS receipt_size integer,
  ADD COLUMN IF NOT EXISTS receipt_ready boolean NOT NULL DEFAULT false;

ALTER TABLE community_chat_room_requests
  ALTER COLUMN fee_try SET DEFAULT 0,
  DROP CONSTRAINT IF EXISTS community_chat_room_request_fee,
  ADD CONSTRAINT community_chat_room_request_fee CHECK (fee_try BETWEEN 0 AND 1000000);

CREATE TABLE IF NOT EXISTS community_chat_room_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid,
  recipient_id text NOT NULL,
  kind text NOT NULL,
  event_key text NOT NULL,
  message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  CONSTRAINT community_chat_room_notices_kind
    CHECK (kind IN (
      'room_closed','room_reopened','room_expired','room_expiring','room_request_approved','room_request_rejected',
      'membership_approved','membership_rejected','membership_revoked','room_payment_rejected',
      'book_promotion_approved','book_promotion_rejected')),
  CONSTRAINT community_chat_room_notices_message_length
    CHECK (length(message) BETWEEN 1 AND 500),
  CONSTRAINT community_chat_room_notices_room_id_community_chat_rooms_id_fk
    FOREIGN KEY (room_id) REFERENCES community_chat_rooms(id) ON DELETE CASCADE,
  CONSTRAINT community_chat_room_notices_recipient_id_community_users_id_fk
    FOREIGN KEY (recipient_id) REFERENCES community_users(id) ON DELETE CASCADE
);

-- Development setup/upgrade, including installations where CREATE IF NOT
-- EXISTS retained the previous constraint. This atomic ALTER preserves rows
-- and is safe to repeat. Managed production receives the schema via Publish,
-- never by running this file at application startup.
ALTER TABLE community_chat_room_notices
  DROP CONSTRAINT IF EXISTS community_chat_room_notices_kind,
  ADD CONSTRAINT community_chat_room_notices_kind CHECK (
    kind IN (
      'room_closed','room_reopened','room_expired','room_expiring','room_request_approved','room_request_rejected',
      'membership_approved','membership_rejected','membership_revoked','room_payment_rejected',
      'book_promotion_approved','book_promotion_rejected')
  );

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='community_chat_room_notices'::regclass
      AND conname='community_chat_room_notices_room_id_community_chat_rooms_id_fk'
  ) THEN
    ALTER TABLE community_chat_room_notices
      ADD CONSTRAINT community_chat_room_notices_room_id_community_chat_rooms_id_fk
      FOREIGN KEY (room_id) REFERENCES community_chat_rooms(id) ON DELETE CASCADE;
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS community_chat_room_payment_settings (
  id boolean PRIMARY KEY DEFAULT true,
  fee_try integer NOT NULL DEFAULT 100,
  duration_days integer NOT NULL DEFAULT 30,
  payment_in text NOT NULL DEFAULT '',
  payee_name text NOT NULL DEFAULT '',
  payment_description text NOT NULL DEFAULT '',
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT community_chat_room_payment_settings_singleton CHECK (id = true),
  CONSTRAINT community_chat_room_payment_settings_fee CHECK (fee_try BETWEEN 1 AND 1000000),
  CONSTRAINT community_chat_room_payment_settings_duration CHECK (duration_days BETWEEN 1 AND 365),
  CONSTRAINT community_chat_room_payment_settings_payment_in_length CHECK (length(payment_in) <= 200),
  CONSTRAINT community_chat_room_payment_settings_payee_length CHECK (length(payee_name) <= 160),
  CONSTRAINT community_chat_room_payment_settings_description_length CHECK (length(payment_description) <= 1000),
  CONSTRAINT community_chat_room_payment_settings_updated_by_community_users
    FOREIGN KEY (updated_by) REFERENCES community_users(id) ON DELETE SET NULL
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='community_chat_room_requests'::regclass AND conname='community_chat_room_request_fee') THEN
    ALTER TABLE community_chat_room_requests ADD CONSTRAINT community_chat_room_request_fee
      CHECK (fee_try BETWEEN 0 AND 1000000);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='community_chat_room_requests'::regclass AND conname='community_chat_room_request_duration') THEN
    ALTER TABLE community_chat_room_requests ADD CONSTRAINT community_chat_room_request_duration
      CHECK (duration_days BETWEEN 1 AND 365);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='community_chat_room_requests'::regclass AND conname='community_chat_room_request_receipt_size') THEN
    ALTER TABLE community_chat_room_requests ADD CONSTRAINT community_chat_room_request_receipt_size
      CHECK (receipt_size IS NULL OR receipt_size BETWEEN 1 AND 5242880);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='community_chat_room_requests'::regclass AND conname='community_chat_room_request_receipt_ready') THEN
    ALTER TABLE community_chat_room_requests ADD CONSTRAINT community_chat_room_request_receipt_ready
      CHECK (NOT receipt_ready OR (
        receipt_client_id IS NOT NULL AND receipt_content_type IS NOT NULL
        AND receipt_content_type IN ('image/jpeg','image/png','image/webp')
        AND receipt_size IS NOT NULL AND receipt_size BETWEEN 1 AND 5242880
      ));
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS community_chat_rooms_expiry
  ON community_chat_rooms(expires_at,id);
CREATE UNIQUE INDEX IF NOT EXISTS community_chat_room_notices_event
  ON community_chat_room_notices(event_key);
CREATE INDEX IF NOT EXISTS community_chat_room_notices_recipient
  ON community_chat_room_notices(recipient_id,read_at,created_at);

