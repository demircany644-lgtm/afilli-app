import { pool } from '@workspace/db';

/**
 * Development-only additive setup. Production must receive these columns
 * through the reviewed schema release; startup never mutates production.
 */
export async function ensureAuthWebSessionBindingSchema() {
  if (process.env.NODE_ENV === 'production') return;
  await pool.query('ALTER TABLE afilli_auth_sessions ADD COLUMN IF NOT EXISTS parent_session_hash text');
  await pool.query('CREATE INDEX IF NOT EXISTS afilli_auth_sessions_parent ON afilli_auth_sessions(parent_session_hash)');
  await pool.query('ALTER TABLE afilli_auth_codes ADD COLUMN IF NOT EXISTS source_session_hash text');
}
