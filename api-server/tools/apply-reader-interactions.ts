import { pool } from '@workspace/db';
import { readFileSync } from 'node:fs';
import { assertDevelopmentDatabaseTarget } from './development-db-guard';

assertDevelopmentDatabaseTarget('Reader-interaction schema setup');
try {
  await pool.query(readFileSync(new URL('./reader-interactions.sql', import.meta.url), 'utf8'));
  await pool.query(readFileSync(new URL('./writer-book-copies.sql', import.meta.url), 'utf8'));
  const result = await pool.query(`SELECT to_regclass('reader_paragraphs') IS NOT NULL
    AND to_regclass('reader_comment_targets') IS NOT NULL AND to_regclass('reader_likes') IS NOT NULL
    AND to_regclass('reader_chapter_reads') IS NOT NULL AND to_regclass('writer_book_copies') IS NOT NULL
    AND to_regclass('reader_reports') IS NOT NULL AND to_regclass('reader_comment_events') IS NOT NULL
    AND to_regclass('reader_paragraph_highlights') IS NOT NULL
    AND to_regclass('reader_chapter_applause') IS NOT NULL
    AND to_regclass('reader_book_ratings') IS NOT NULL AS ok`);
  if (!result.rows[0]?.ok) throw new Error('Reader interaction tables were not installed.');
  console.log('Additive reader interaction schema verified; existing books and comments were not rewritten.');
} finally { await pool.end(); }
