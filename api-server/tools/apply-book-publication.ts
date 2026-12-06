import { pool } from '@workspace/db';
import { assertDevelopmentDatabaseTarget } from './development-db-guard';

// Development only. Managed production receives this schema through Publish.
assertDevelopmentDatabaseTarget('Book publication lifecycle schema');
const db = await pool.connect();
const fingerprint = () => db.query(`SELECT count(*)::int AS books,
  coalesce(sum(hashtextextended((to_jsonb(b)-ARRAY['publication_first_at','publication_cycle_at',
    'publication_total_seconds','admin_removed_at','removal_scheduled_at'])::text,0)::numeric),0)::text AS fingerprint
  FROM authored_books b`);
try {
  await db.query('BEGIN');
  await db.query("SELECT pg_advisory_xact_lock(hashtext('book-publication-schema-development'))");
  await db.query('LOCK TABLE authored_books IN SHARE ROW EXCLUSIVE MODE');
  const before = (await fingerprint()).rows[0];
  await db.query(`ALTER TABLE authored_books
    ADD COLUMN IF NOT EXISTS publication_first_at timestamptz,
    ADD COLUMN IF NOT EXISTS publication_cycle_at timestamptz,
    ADD COLUMN IF NOT EXISTS publication_total_seconds integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS admin_removed_at timestamptz,
    ADD COLUMN IF NOT EXISTS removal_scheduled_at timestamptz;
    CREATE TABLE IF NOT EXISTS book_publication_actions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      book_id uuid,
      title text NOT NULL,
      author_id text NOT NULL,
      author_name text NOT NULL,
      first_published_at timestamptz,
      published_since timestamptz,
      scheduled_for timestamptz NOT NULL,
      removed_at timestamptz,
      published_seconds integer,
      total_published_seconds integer,
      reason text NOT NULL,
      explanation text NOT NULL DEFAULT '',
      actor_id text NOT NULL,
      actor_name text NOT NULL,
      status text NOT NULL DEFAULT 'scheduled',
      republished_at timestamptz,
      republished_by_id text,
      republished_by_name text,
      cancelled_at timestamptz,
      cancelled_by_id text,
      cancelled_by_name text,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT book_publication_actions_status CHECK (status IN ('scheduled','removed','cancelled')),
      CONSTRAINT book_publication_actions_reason CHECK (reason IN ('content_rules','copyright','book_information','user_report','admin_decision','other'))
    );
    DO $$ BEGIN
      IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='book_publication_actions'::regclass
        AND conname='book_publication_actions_book_id_authored_books_id_fk') THEN
        ALTER TABLE book_publication_actions ADD CONSTRAINT book_publication_actions_book_id_authored_books_id_fk
          FOREIGN KEY(book_id) REFERENCES authored_books(id) ON DELETE SET NULL;
      END IF;
    END $$;
    CREATE INDEX IF NOT EXISTS book_publication_actions_book ON book_publication_actions(book_id,created_at);
    CREATE INDEX IF NOT EXISTS book_publication_actions_due ON book_publication_actions(status,scheduled_for);
    CREATE UNIQUE INDEX IF NOT EXISTS book_publication_one_pending ON book_publication_actions(book_id) WHERE status='scheduled';
    CREATE INDEX IF NOT EXISTS authored_books_removal_due ON authored_books(removal_scheduled_at);`);
  const after = (await fingerprint()).rows[0];
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('Book contents changed during additive schema setup');
  const verify = (await db.query(`SELECT
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema=current_schema()
      AND table_name='authored_books' AND column_name=ANY(ARRAY['publication_first_at','publication_cycle_at',
      'publication_total_seconds','admin_removed_at','removal_scheduled_at'])) AS columns,
    (SELECT count(*)::int FROM pg_constraint WHERE conrelid='book_publication_actions'::regclass) AS constraints,
    (SELECT count(*)::int FROM pg_indexes WHERE schemaname=current_schema() AND
      indexname=ANY(ARRAY['book_publication_actions_book','book_publication_actions_due',
        'book_publication_one_pending','authored_books_removal_due'])) AS indexes`)).rows[0];
  if (verify.columns !== 5 || verify.constraints !== 4 || verify.indexes !== 4) throw new Error(`Incomplete book publication schema: ${JSON.stringify(verify)}`);
  await db.query('COMMIT');
  console.log(`PASS: additive development schema verified; ${after.books} existing books preserved (content fingerprint unchanged).`);
} catch (error) {
  await db.query('ROLLBACK');
  throw error;
} finally {
  db.release();
  await pool.end();
}
