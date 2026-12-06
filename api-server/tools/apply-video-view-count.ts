import { readFile } from 'node:fs/promises';
import { pool } from '@workspace/db';
import { assertDevelopmentDatabaseTarget } from './development-db-guard';

assertDevelopmentDatabaseTarget('Video view-count schema setup');

const client = await pool.connect();
try {
  await client.query(await readFile(new URL('./video-view-count.sql', import.meta.url), 'utf8'));
  const result = await client.query(`SELECT
    (SELECT count(*) FROM information_schema.columns WHERE table_schema=current_schema()
      AND table_name='video_views' AND column_name IN ('video_id','viewer_id','created_at'))=3
    AND EXISTS (SELECT 1 FROM pg_constraint
      WHERE conname='video_views_once' AND contype='p' AND conrelid='video_views'::regclass)
    AND to_regclass('video_views_viewer_order') IS NOT NULL AS ok`);
  if (!result.rows[0]?.ok) throw new Error('Development video view-count schema verification failed.');
  console.log('Development video view-count schema verified; existing application data was not modified.');
} finally {
  client.release();
  await pool.end();
}
