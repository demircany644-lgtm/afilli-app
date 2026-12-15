import { readFile } from 'node:fs/promises';
import { pool } from '@workspace/db';
import { assertDevelopmentDatabaseTarget } from './development-db-guard';

assertDevelopmentDatabaseTarget('Book-promotion schema setup');

const client = await pool.connect();
try {
  await client.query(await readFile(new URL('./book-promotions.sql', import.meta.url), 'utf8'));
  const result = await client.query(`SELECT
    to_regclass('book_promotion_settings') IS NOT NULL
    AND to_regclass('book_promotion_requests') IS NOT NULL
    AND (SELECT cardinality(allowed_durations) BETWEEN 1 AND 4
      AND allowed_durations <@ ARRAY[3,7,15,30]::integer[] FROM book_promotion_settings WHERE id=true)
    AND (SELECT count(*)=3 FROM information_schema.columns
      WHERE table_schema=current_schema() AND table_name='book_promotion_settings'
        AND column_name=ANY(ARRAY['paid_price_3_kurus','paid_price_7_kurus','paid_price_10_kurus']))
    AND (SELECT count(*)=2 FROM information_schema.columns
      WHERE table_schema=current_schema() AND table_name='community_chat_payment_requests'
        AND column_name=ANY(ARRAY['amount_kurus','promotion_book_id']))
    AND EXISTS(SELECT 1 FROM information_schema.columns
      WHERE table_schema=current_schema() AND table_name='book_promotion_requests'
        AND column_name='payment_request_id')
    AS ok`);
  if (!result.rows[0]?.ok) throw new Error('Additive book promotion schema verification failed.');
  console.log('Development promotion tables verified; existing books and account data were not changed.');
} finally {
  client.release();
  await pool.end();
}
