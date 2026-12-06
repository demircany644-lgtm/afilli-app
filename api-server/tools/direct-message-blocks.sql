BEGIN;
CREATE TABLE IF NOT EXISTS direct_message_blocks (
  blocker_id text NOT NULL REFERENCES community_users(id) ON DELETE CASCADE,
  blocked_id text NOT NULL REFERENCES community_users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT direct_message_blocks_not_self CHECK (blocker_id <> blocked_id),
  PRIMARY KEY (blocker_id, blocked_id)
);
CREATE INDEX IF NOT EXISTS direct_message_blocks_blocked_by
  ON direct_message_blocks(blocked_id, blocker_id);
COMMIT;
