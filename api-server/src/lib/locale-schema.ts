import { pool } from '@workspace/db';

export async function ensureLocaleSchema() {
  await pool.query(`
    ALTER TABLE community_users
      ADD COLUMN IF NOT EXISTS country_code text,
      ADD COLUMN IF NOT EXISTS preferred_language text,
      ADD COLUMN IF NOT EXISTS translation_consent boolean NOT NULL DEFAULT false
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS account_translations (
      user_id text NOT NULL REFERENCES community_users(id) ON DELETE CASCADE,
      source_hash text NOT NULL,
      target_language text NOT NULL,
      source_language text NOT NULL,
      translated_text text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      PRIMARY KEY (user_id, source_hash, target_language)
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS account_translations_expiry ON account_translations(expires_at)`);
}
