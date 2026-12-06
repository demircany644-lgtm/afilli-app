CREATE TABLE IF NOT EXISTS afilli_wallets (
  user_id text PRIMARY KEY REFERENCES community_users(id) ON DELETE CASCADE,
  balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS afilli_wallet_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES community_users(id) ON DELETE CASCADE,
  entry_type text NOT NULL CHECK (entry_type IN ('daily_reward','purchase','coin_premium_purchase','wallet_transfer_out','wallet_transfer_in','wallet_transfer_correction_in','wallet_transfer_correction_out','admin_credit','admin_debit','refund')),
  delta integer NOT NULL CHECK (delta <> 0),
  balance_after integer NOT NULL CHECK (balance_after >= 0),
  item_id text,
  local_day date,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 120),
  description text NOT NULL,
  reason text,
  actor_id text REFERENCES community_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT afilli_wallet_daily_reward_shape CHECK (
    (entry_type = 'daily_reward' AND local_day IS NOT NULL AND delta = 1)
    OR (entry_type <> 'daily_reward' AND local_day IS NULL)
  ),
  CONSTRAINT afilli_wallet_ledger_owner_key UNIQUE (user_id, idempotency_key)
);
ALTER TABLE afilli_wallet_ledger DROP CONSTRAINT IF EXISTS afilli_wallet_ledger_valid_type;
ALTER TABLE afilli_wallet_ledger ADD CONSTRAINT afilli_wallet_ledger_valid_type
  CHECK (entry_type IN ('daily_reward','purchase','coin_premium_purchase','wallet_transfer_out','wallet_transfer_in','wallet_transfer_correction_in','wallet_transfer_correction_out','admin_credit','admin_debit','refund'));

CREATE UNIQUE INDEX IF NOT EXISTS afilli_wallet_daily_reward_once
  ON afilli_wallet_ledger(user_id, local_day) WHERE entry_type = 'daily_reward';
CREATE INDEX IF NOT EXISTS afilli_wallet_ledger_owner_created
  ON afilli_wallet_ledger(user_id, created_at, id);

CREATE TABLE IF NOT EXISTS afilli_wallet_owned_items (
  user_id text NOT NULL REFERENCES community_users(id) ON DELETE CASCADE,
  item_id text NOT NULL,
  source_ledger_id uuid NOT NULL REFERENCES afilli_wallet_ledger(id) ON DELETE CASCADE,
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, item_id)
);
CREATE INDEX IF NOT EXISTS afilli_wallet_owned_items_item ON afilli_wallet_owned_items(item_id);

CREATE TABLE IF NOT EXISTS afilli_wallet_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id text NOT NULL REFERENCES community_users(id) ON DELETE CASCADE,
  recipient_id text NOT NULL REFERENCES community_users(id) ON DELETE CASCADE,
  amount integer NOT NULL CHECK (amount > 0),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 120),
  sender_ledger_id uuid NOT NULL UNIQUE REFERENCES afilli_wallet_ledger(id) ON DELETE CASCADE,
  recipient_ledger_id uuid NOT NULL UNIQUE REFERENCES afilli_wallet_ledger(id) ON DELETE CASCADE,
  outcome text NOT NULL DEFAULT 'completed' CHECK (outcome = 'completed'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT afilli_wallet_transfer_sender_key UNIQUE (sender_id,idempotency_key),
  CONSTRAINT afilli_wallet_transfer_parties CHECK (sender_id <> recipient_id)
);
CREATE INDEX IF NOT EXISTS afilli_wallet_transfer_sender_order ON afilli_wallet_transfers(sender_id,created_at,id);
CREATE INDEX IF NOT EXISTS afilli_wallet_transfer_recipient_order ON afilli_wallet_transfers(recipient_id,created_at,id);
CREATE INDEX IF NOT EXISTS afilli_wallet_transfer_admin_order ON afilli_wallet_transfers(created_at,id);

CREATE TABLE IF NOT EXISTS afilli_wallet_transfer_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id uuid NOT NULL UNIQUE REFERENCES afilli_wallet_transfers(id) ON DELETE CASCADE,
  admin_id text REFERENCES community_users(id) ON DELETE SET NULL,
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 300),
  sender_ledger_id uuid NOT NULL UNIQUE REFERENCES afilli_wallet_ledger(id) ON DELETE CASCADE,
  recipient_ledger_id uuid NOT NULL UNIQUE REFERENCES afilli_wallet_ledger(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS afilli_wallet_transfer_correction_admin_order
  ON afilli_wallet_transfer_corrections(created_at,id);

CREATE TABLE IF NOT EXISTS afilli_coin_credit_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  email_snapshot text NOT NULL,
  requested_amount integer NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  decided_by text,
  decision_reason text,
  ledger_id uuid,
  CONSTRAINT afilli_coin_credit_requests_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES community_users(id) ON DELETE CASCADE,
  CONSTRAINT afilli_coin_credit_requests_ledger_id_fkey
    FOREIGN KEY (ledger_id) REFERENCES afilli_wallet_ledger(id) ON DELETE CASCADE,
  CONSTRAINT afilli_coin_credit_requests_owner_key UNIQUE (user_id,idempotency_key),
  CONSTRAINT afilli_coin_credit_requests_ledger_key UNIQUE (ledger_id),
  CONSTRAINT afilli_coin_credit_requests_amount CHECK (requested_amount BETWEEN 1 AND 100000),
  CONSTRAINT afilli_coin_credit_requests_status CHECK (status IN ('pending','approved','rejected')),
  CONSTRAINT afilli_coin_credit_requests_state CHECK (
    (status = 'pending' AND decided_at IS NULL AND decided_by IS NULL AND ledger_id IS NULL)
    OR (status = 'approved' AND decided_at IS NOT NULL AND decided_by IS NOT NULL AND ledger_id IS NOT NULL)
    OR (status = 'rejected' AND decided_at IS NOT NULL AND decided_by IS NOT NULL AND ledger_id IS NULL)
  ),
  CONSTRAINT afilli_coin_credit_requests_email CHECK (length(trim(email_snapshot)) BETWEEN 3 AND 254),
  CONSTRAINT afilli_coin_credit_requests_key_size CHECK (length(idempotency_key) BETWEEN 1 AND 120),
  CONSTRAINT afilli_coin_credit_requests_reason CHECK (
    decision_reason IS NULL OR length(trim(decision_reason)) BETWEEN 3 AND 300
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS afilli_coin_credit_requests_pending_owner
  ON afilli_coin_credit_requests(user_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS afilli_coin_credit_requests_admin_order
  ON afilli_coin_credit_requests(status,created_at,id);
CREATE INDEX IF NOT EXISTS afilli_coin_credit_requests_user_order
  ON afilli_coin_credit_requests(user_id,created_at DESC,id DESC);

CREATE TABLE IF NOT EXISTS afilli_root_treasury (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS afilli_root_treasury_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_type text NOT NULL CHECK (entry_type IN ('reserve_credit','reserve_debit','transfer')),
  delta integer NOT NULL CHECK (delta <> 0),
  balance_after integer NOT NULL CHECK (balance_after >= 0),
  recipient_balance_after integer CHECK (recipient_balance_after IS NULL OR recipient_balance_after >= 0),
  idempotency_key uuid NOT NULL UNIQUE,
  actor_id text NOT NULL,
  actor_nickname text NOT NULL,
  recipient_id text,
  recipient_nickname text,
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT afilli_root_treasury_ledger_shape CHECK (
    (entry_type = 'reserve_credit' AND delta > 0
      AND recipient_id IS NULL AND recipient_nickname IS NULL AND recipient_balance_after IS NULL)
    OR (entry_type = 'reserve_debit' AND delta < 0
      AND recipient_id IS NULL AND recipient_nickname IS NULL AND recipient_balance_after IS NULL)
    OR (entry_type = 'transfer' AND delta < 0
      AND recipient_id IS NOT NULL AND recipient_nickname IS NOT NULL AND recipient_balance_after IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS afilli_root_treasury_ledger_order
  ON afilli_root_treasury_ledger(created_at, id);
