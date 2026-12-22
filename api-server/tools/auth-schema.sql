-- Additive only. Existing account IDs, books, drafts and roles are not deleted.
CREATE TABLE IF NOT EXISTS afilli_auth_accounts (
  user_id text PRIMARY KEY REFERENCES community_users(id),
  email text NOT NULL UNIQUE CHECK (email=lower(trim(email))),
  password_hash text,
  email_verified boolean NOT NULL DEFAULT false,
  email_verification_skipped boolean NOT NULL DEFAULT false,
  role text NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
  disabled boolean NOT NULL DEFAULT false,
  migrated boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE afilli_auth_accounts
  ADD COLUMN IF NOT EXISTS email_verification_skipped boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS afilli_auth_sessions (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES afilli_auth_accounts(user_id),
  access_mode text NOT NULL DEFAULT 'normal'
    CONSTRAINT afilli_auth_sessions_access_mode CHECK (access_mode IN ('normal','appeal')),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS afilli_auth_sessions_user ON afilli_auth_sessions(user_id);
ALTER TABLE afilli_auth_sessions
  ADD COLUMN IF NOT EXISTS parent_session_hash text;
CREATE INDEX IF NOT EXISTS afilli_auth_sessions_parent ON afilli_auth_sessions(parent_session_hash);
CREATE TABLE IF NOT EXISTS afilli_auth_codes (
  id uuid PRIMARY KEY,
  user_id text NOT NULL REFERENCES afilli_auth_accounts(user_id),
  purpose text NOT NULL DEFAULT 'password_reset'
    CONSTRAINT afilli_auth_codes_purpose_check_v2
    CHECK (purpose IN ('password_reset','email_verification','web_session_handoff')),
  source_session_hash text,
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
ALTER TABLE afilli_auth_codes
  ADD COLUMN IF NOT EXISTS source_session_hash text;
ALTER TABLE afilli_auth_codes
  ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'password_reset'
    CHECK (purpose IN ('password_reset','email_verification','web_session_handoff'));
ALTER TABLE afilli_auth_codes
  DROP CONSTRAINT IF EXISTS afilli_auth_codes_purpose_check,
  DROP CONSTRAINT IF EXISTS afilli_auth_codes_purpose_check_v2,
  ADD CONSTRAINT afilli_auth_codes_purpose_check_v2
    CHECK (purpose IN ('password_reset','email_verification','web_session_handoff'));
CREATE TABLE IF NOT EXISTS afilli_auth_limits (
  key text PRIMARY KEY,
  count integer NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS afilli_auth_migration (
  id text PRIMARY KEY,
  complete boolean NOT NULL DEFAULT false
);
