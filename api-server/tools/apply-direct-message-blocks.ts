import { readFileSync } from 'node:fs';
import { pool } from '@workspace/db';
import { assertDevelopmentDatabaseTarget } from './development-db-guard';

assertDevelopmentDatabaseTarget('Private-message block schema setup');
try {
  await pool.query(readFileSync(new URL('./direct-message-blocks.sql', import.meta.url), 'utf8'));
  const result = await pool.query(`SELECT
      to_regclass('direct_message_blocks') IS NOT NULL
      AND to_regclass('direct_message_blocks_blocked_by') IS NOT NULL
      AND (SELECT count(*) FROM information_schema.columns
        WHERE table_schema=current_schema() AND table_name='direct_message_blocks'
          AND column_name=ANY($1))=3
      AND EXISTS(SELECT 1 FROM pg_constraint
        WHERE conrelid=to_regclass('direct_message_blocks') AND contype='p') AS ready`,
    [['blocker_id', 'blocked_id', 'created_at']]);
  if (!result.rows[0]?.ready) throw new Error('Private-message block schema verification failed.');
  console.log('Private-message block table, constraints, and lookup index are ready.');
} finally { await pool.end(); }
