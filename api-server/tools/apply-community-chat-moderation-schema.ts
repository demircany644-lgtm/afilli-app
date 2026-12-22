import { readFile } from 'node:fs/promises';
import { pool } from '@workspace/db';
import { assertDevelopmentDatabaseTarget } from './development-db-guard';

assertDevelopmentDatabaseTarget('Community-chat term moderation schema setup');

const client = await pool.connect();
try {
  await client.query('BEGIN');
  try {
    const migration = await readFile(new URL('./community-chat-moderation.sql', import.meta.url), 'utf8');
    await client.query(migration);
    const verified = await client.query(`SELECT
      to_regclass('community_chat_banned_terms') IS NOT NULL
      AND to_regclass('community_chat_term_states') IS NOT NULL
      AND to_regclass('community_chat_term_violations') IS NOT NULL
       AND (SELECT count(*)=4 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname=current_schema() AND c.relkind IN ('i','I')
          AND c.relname IN ('community_chat_banned_terms_normalized','community_chat_term_states_reset',
             'community_chat_term_violations_user_client','community_chat_term_violations_source_recent'))
       AND (SELECT count(*)=10 FROM information_schema.columns WHERE table_schema=current_schema()
         AND table_name='community_chat_term_violations'
         AND column_name IN ('user_id','client_id','payload_hash','matched_term','source','target_id',
           'muted_until','lifted_at','lifted_by','room_id'))
       AND (SELECT is_nullable='YES' FROM information_schema.columns
         WHERE table_schema=current_schema() AND table_name='community_chat_term_violations' AND column_name='room_id') AS ready`);
    if (!verified.rows[0]?.ready) throw new Error('Community-chat term moderation schema verification failed.');
    await client.query('COMMIT');
    console.log('Community-chat term moderation schema applied and verified; existing chat records were not modified.');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
} finally {
  client.release();
  await pool.end();
}
