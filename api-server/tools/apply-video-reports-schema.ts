import { readFile } from 'node:fs/promises';
import { pool } from '@workspace/db';

import { assertDevelopmentDatabaseTarget } from './development-db-guard';

assertDevelopmentDatabaseTarget('Video-report schema setup');

const client = await pool.connect();
try {
  await client.query(await readFile(new URL('./video-reports.sql', import.meta.url), 'utf8'));
  const result = await client.query(`SELECT
    (SELECT count(*) FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='videos'
      AND column_name IN ('deleted_by','moderation_hidden','moderation_hidden_at','moderation_hidden_by','moderation_reason'))=5
    AND to_regclass('video_reports') IS NOT NULL
    AND to_regclass('video_reports_video_reporter_once') IS NOT NULL
    AND to_regclass('video_moderation_audit') IS NOT NULL AS ok`);
  if (!result.rows[0]?.ok) throw new Error('Video report development schema verification failed.');
  console.log('Development video-report schema verified; no production database was changed.');
} finally {
  client.release();
  await pool.end();
}
