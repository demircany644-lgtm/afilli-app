CREATE TABLE IF NOT EXISTS okey_league_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  novice_max integer NOT NULL DEFAULT 499,
  rookie_max integer NOT NULL DEFAULT 1499,
  master_max integer NOT NULL DEFAULT 3499,
  updated_by text REFERENCES community_users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT okey_league_settings_order_check CHECK (novice_max >= 0 AND rookie_max > novice_max AND master_max > rookie_max)
);
INSERT INTO okey_league_settings(id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS okey_vip_memberships (
  user_id text PRIMARY KEY REFERENCES community_users(id) ON DELETE CASCADE,
  starts_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  source text NOT NULL DEFAULT 'admin' CHECK (source IN ('admin','payment','migration')),
  created_by text REFERENCES community_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS okey_vip_memberships_expiry_idx ON okey_vip_memberships(expires_at);

CREATE TABLE IF NOT EXISTS okey_admin_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id text NOT NULL,
  action text NOT NULL,
  target_user_id text REFERENCES community_users(id) ON DELETE SET NULL,
  game_id uuid REFERENCES okey_games(id) ON DELETE SET NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS okey_admin_audit_created_idx ON okey_admin_audit(created_at DESC);

DO $$
DECLARE actor_foreign_key text;
BEGIN
  SELECT constraint_row.conname INTO actor_foreign_key
  FROM pg_constraint constraint_row
  JOIN pg_attribute column_row
    ON column_row.attrelid=constraint_row.conrelid
    AND column_row.attnum=ANY(constraint_row.conkey)
  WHERE constraint_row.conrelid='public.okey_admin_audit'::regclass
    AND constraint_row.contype='f'
    AND column_row.attname='actor_id'
  LIMIT 1;
  IF actor_foreign_key IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.okey_admin_audit DROP CONSTRAINT %I', actor_foreign_key);
  END IF;
END $$;
