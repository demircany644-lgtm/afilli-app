import { pool } from '@workspace/db';
import { assertDevelopmentDatabaseTarget } from './development-db-guard';
assertDevelopmentDatabaseTarget('Room workspace schema');
const db = await pool.connect();
try {
  await db.query('BEGIN');
  await db.query("SELECT pg_advisory_xact_lock(hashtext('chat-room-workspace-schema'))");
  await db.query('LOCK TABLE community_chat_rooms IN SHARE ROW EXCLUSIVE MODE');
  const before = (await db.query(`SELECT coalesce(sum(hashtextextended((to_jsonb(r)-'archived_at')::text,0)::numeric),0)::text AS checksum
    FROM community_chat_rooms r`)).rows[0].checksum;
  const oldIds = (await db.query('SELECT id FROM community_chat_rooms')).rows.map(r => r.id);
  await db.query(`
    ALTER TABLE community_chat_rooms ADD COLUMN IF NOT EXISTS archived_at timestamptz;
    CREATE TABLE IF NOT EXISTS chat_room_presence (
      room_id uuid NOT NULL CONSTRAINT chat_room_presence_room_id_community_chat_rooms_id_fk REFERENCES community_chat_rooms(id),
      user_id text NOT NULL CONSTRAINT chat_room_presence_user_id_community_users_id_fk REFERENCES community_users(id) ON DELETE CASCADE,
      connection_id uuid NOT NULL, expires_at timestamptz NOT NULL,
      CONSTRAINT chat_room_presence_room_id_user_id_connection_id_pk PRIMARY KEY(room_id,user_id,connection_id)
    );
    CREATE INDEX IF NOT EXISTS chat_room_presence_active ON chat_room_presence(room_id,expires_at);
    CREATE TABLE IF NOT EXISTS chat_room_bans (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), room_id uuid NOT NULL
        CONSTRAINT chat_room_bans_room_id_community_chat_rooms_id_fk REFERENCES community_chat_rooms(id),
      user_id text NOT NULL CONSTRAINT chat_room_bans_user_id_community_users_id_fk REFERENCES community_users(id) ON DELETE CASCADE,
      actor_id text NOT NULL,actor_name text NOT NULL,reason text NOT NULL,
      expires_at timestamptz,revoked_at timestamptz,revoked_by text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS chat_room_bans_one_open ON chat_room_bans(room_id,user_id) WHERE revoked_at IS NULL;
    CREATE INDEX IF NOT EXISTS chat_room_bans_history ON chat_room_bans(room_id,created_at);
    CREATE TABLE IF NOT EXISTS chat_room_themes (
      room_id uuid PRIMARY KEY CONSTRAINT chat_room_themes_room_id_community_chat_rooms_id_fk REFERENCES community_chat_rooms(id),
      background_color text NOT NULL DEFAULT '#130b23',
      background_upload_id uuid CONSTRAINT chat_room_themes_background_upload_id_community_chat_uploads_id_fk REFERENCES community_chat_uploads(id),
      updated_by text NOT NULL,updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT chat_room_theme_color CHECK (background_color ~ '^#[0-9A-Fa-f]{6}$')
    );
    CREATE TABLE IF NOT EXISTS chat_room_private_messages (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),sequence bigserial NOT NULL,
      room_id uuid NOT NULL CONSTRAINT chat_room_private_messages_room_id_community_chat_rooms_id_fk REFERENCES community_chat_rooms(id),
      sender_id text NOT NULL CONSTRAINT chat_room_private_messages_sender_id_community_users_id_fk REFERENCES community_users(id) ON DELETE CASCADE,
      recipient_id text NOT NULL CONSTRAINT chat_room_private_messages_recipient_id_community_users_id_fk REFERENCES community_users(id) ON DELETE CASCADE,
      client_id uuid NOT NULL,body text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT chat_room_private_body CHECK(length(trim(body)) BETWEEN 1 AND 4000),
      CONSTRAINT chat_room_private_not_self CHECK(sender_id<>recipient_id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS chat_room_private_retry ON chat_room_private_messages(room_id,sender_id,client_id);
    CREATE INDEX IF NOT EXISTS chat_room_private_pair ON chat_room_private_messages(room_id,sender_id,recipient_id,sequence);
    CREATE INDEX IF NOT EXISTS chat_room_private_recipient ON chat_room_private_messages(room_id,recipient_id,sender_id,sequence);
    INSERT INTO community_chat_rooms(id,title,description,is_system)
      VALUES('00000000-0000-0000-0000-000000000000','Yazar sohbeti','Afilli ortak sohbet odası',true)
      ON CONFLICT(id) DO NOTHING;
  `);
  const after = (await db.query(`SELECT coalesce(sum(hashtextextended((to_jsonb(r)-'archived_at')::text,0)::numeric),0)::text AS checksum
    FROM community_chat_rooms r WHERE id=ANY($1::uuid[])`, [oldIds])).rows[0].checksum;
  if (before !== after) throw new Error('Existing rooms changed during additive schema setup');
  await db.query('COMMIT');
  console.log(`PASS: room workspace development schema applied; ${oldIds.length} existing rooms unchanged; no messages, accounts, requests or payment records changed.`);
} catch (error) {
  await db.query('ROLLBACK'); throw error;
} finally { db.release(); await pool.end(); }
