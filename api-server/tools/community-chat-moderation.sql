CREATE TABLE IF NOT EXISTS community_chat_banned_terms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  term text NOT NULL,
  normalized_term text NOT NULL,
  created_by text,
  updated_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT community_chat_banned_terms_term_length CHECK (length(trim(term)) BETWEEN 2 AND 80),
  CONSTRAINT community_chat_banned_terms_normalized_length CHECK (length(normalized_term) BETWEEN 2 AND 80),
  CONSTRAINT community_chat_banned_terms_created_by_community_users_id_fk
    FOREIGN KEY (created_by) REFERENCES community_users(id) ON DELETE SET NULL,
  CONSTRAINT community_chat_banned_terms_updated_by_community_users_id_fk
    FOREIGN KEY (updated_by) REFERENCES community_users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS community_chat_term_states (
  user_id text PRIMARY KEY,
  violation_count integer NOT NULL DEFAULT 0,
  reset_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT community_chat_term_states_count CHECK (violation_count BETWEEN 0 AND 2),
  CONSTRAINT community_chat_term_states_user_id_community_users_id_fk
    FOREIGN KEY (user_id) REFERENCES community_users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS community_chat_term_violations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  client_id uuid NOT NULL,
  payload_hash text NOT NULL,
  room_id uuid,
  source text NOT NULL DEFAULT 'public_chat',
  target_id text,
  banned_term_id uuid,
  matched_term text NOT NULL,
  violation_number integer NOT NULL,
  muted_until timestamptz,
  lifted_at timestamptz,
  lifted_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT community_chat_term_violations_user_client UNIQUE (user_id, client_id),
  CONSTRAINT community_chat_term_violations_payload_hash CHECK (length(payload_hash) = 64),
  CONSTRAINT community_chat_term_violations_matched_term_length CHECK (length(matched_term) BETWEEN 2 AND 80),
  CONSTRAINT community_chat_term_violations_number CHECK (violation_number IN (1,2)),
  CONSTRAINT community_chat_term_violations_source CHECK
    (source IN ('public_chat','direct_message','room_private_message','book_comment','bulletin_comment')),
  CONSTRAINT community_chat_term_violations_user_id_community_users_id_fk
    FOREIGN KEY (user_id) REFERENCES community_users(id) ON DELETE CASCADE,
  CONSTRAINT community_chat_term_violations_room_id_community_chat_rooms_id_fk
    FOREIGN KEY (room_id) REFERENCES community_chat_rooms(id) ON DELETE CASCADE,
  CONSTRAINT community_chat_term_violations_banned_term_id_community_chat_banned_terms_id_fk
    FOREIGN KEY (banned_term_id) REFERENCES community_chat_banned_terms(id) ON DELETE SET NULL,
  CONSTRAINT community_chat_term_violations_lifted_by_community_users_id_fk
    FOREIGN KEY (lifted_by) REFERENCES community_users(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS community_chat_banned_terms_normalized
  ON community_chat_banned_terms(normalized_term);
CREATE INDEX IF NOT EXISTS community_chat_banned_terms_created
  ON community_chat_banned_terms(created_at,id);
CREATE INDEX IF NOT EXISTS community_chat_term_states_reset
  ON community_chat_term_states(reset_at);
CREATE INDEX IF NOT EXISTS community_chat_term_violations_recent
  ON community_chat_term_violations(created_at,id);
CREATE INDEX IF NOT EXISTS community_chat_term_violations_user_recent
  ON community_chat_term_violations(user_id,created_at);
CREATE INDEX IF NOT EXISTS community_chat_term_violations_source_recent
  ON community_chat_term_violations(source,created_at);
