import { randomUUID } from 'node:crypto';
import { pool, type PoolClient } from '@workspace/db';

type Db = PoolClient | typeof pool;

/**
 * JSON array of earned writer badge keys, evaluated from published reads.
 * Caller supplies a trusted SQL author-id expression, never request text.
 */
export function writerRecentReadCountSql(authorId: string) {
  return `(SELECT count(*)::int FROM book_reads r JOIN authored_books b ON b.id=r.book_id
    WHERE b.author_id=${authorId} AND b.publication='published' AND NOT b.moderation_hidden
      AND r.reader_id<>b.author_id AND r.created_at>=now()-interval '30 days')`;
}

export function writerPublishedBookCountSql(authorId: string) {
  return `(SELECT count(*)::int FROM authored_books b WHERE b.author_id=${authorId}
    AND b.publication='published' AND NOT b.moderation_hidden)`;
}

export function writerLifetimeReadCountSql(authorId: string) {
  return `(SELECT count(*)::int FROM book_reads r JOIN authored_books b ON b.id=r.book_id
    WHERE b.author_id=${authorId} AND b.publication='published' AND NOT b.moderation_hidden
      AND r.reader_id<>b.author_id)`;
}

export function writerRecentReadRankSql(authorId: string) {
  return `(SELECT ranking.position FROM (
    SELECT top_authors.author_id,
      row_number() OVER (ORDER BY top_authors.read_count DESC,top_authors.author_id)::int AS position
    FROM (
      SELECT b.author_id,count(*) AS read_count FROM authored_books b
      JOIN book_reads r ON r.book_id=b.id
      WHERE b.publication='published' AND NOT b.moderation_hidden
        AND r.reader_id<>b.author_id AND r.created_at>=now()-interval '30 days'
      GROUP BY b.author_id ORDER BY count(*) DESC,b.author_id LIMIT 10
    ) top_authors
  ) ranking WHERE ranking.author_id=${authorId})`;
}

/**
 * Persist one daily snapshot for the top 100 authors. The optional date is
 * used by isolated tests; normal callers always use the current UTC date.
 */
export async function recordWriterPopularitySnapshot(db: Db = pool, snapshotDate?: string) {
  const inserted = await db.query(`WITH ranked_authors AS (
      SELECT b.author_id,count(*)::int AS recent_read_count,
        row_number() OVER (ORDER BY count(*) DESC,b.author_id)::int AS rank
      FROM authored_books b
      JOIN book_reads r ON r.book_id=b.id
      WHERE b.publication='published' AND NOT b.moderation_hidden
        AND r.reader_id<>b.author_id AND r.created_at>=now()-interval '30 days'
      GROUP BY b.author_id
    )
    INSERT INTO writer_popularity_snapshots(author_id,snapshot_date,rank,recent_read_count)
    SELECT author_id,coalesce($1::date,(now() AT TIME ZONE 'UTC')::date),rank,recent_read_count
    FROM ranked_authors WHERE rank<=100
    ON CONFLICT(author_id,snapshot_date) DO NOTHING
    RETURNING author_id`, [snapshotDate ?? null]);
  await db.query(`DELETE FROM writer_popularity_snapshots
    WHERE snapshot_date < (now() AT TIME ZONE 'UTC')::date - 89`);
  return inserted.rowCount ?? 0;
}

async function syncWriterPopularityBadgeNotificationsInTransaction(db: Db) {
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['writer-popular-badge-notifications']);
  const current = await db.query<{ authorId: string }>(`WITH ranked_authors AS (
      SELECT b.author_id,
        row_number() OVER (ORDER BY count(*) DESC,b.author_id)::int AS position
      FROM authored_books b
      JOIN book_reads r ON r.book_id=b.id
      WHERE b.publication='published' AND NOT b.moderation_hidden
        AND r.reader_id<>b.author_id AND r.created_at>=now()-interval '30 days'
      GROUP BY b.author_id
    )
    SELECT author_id AS "authorId" FROM ranked_authors
    WHERE position<=10 ORDER BY position`);
  const initialized = await db.query('SELECT 1 FROM writer_popular_badge_sync WHERE id=true');

  // Establish a baseline on rollout so existing top-ten authors do not receive
  // a misleading "new badge" notice. Later empty-to-popular changes still notify.
  if (!initialized.rowCount) {
    if (current.rows.length) {
      await db.query(`INSERT INTO writer_popular_badge_authors(author_id,is_popular,updated_at)
        SELECT current.author_id,true,clock_timestamp()
        FROM unnest($1::text[]) AS current(author_id)
        ON CONFLICT(author_id) DO UPDATE SET is_popular=true,updated_at=clock_timestamp()`,
      [current.rows.map(row => row.authorId)]);
    }
    await db.query('INSERT INTO writer_popular_badge_sync(id) VALUES(true) ON CONFLICT(id) DO NOTHING');
    return 0;
  }

  const previous = await db.query<{ authorId: string }>(
    'SELECT author_id AS "authorId" FROM writer_popular_badge_authors WHERE is_popular=true');
  const currentIds = new Set(current.rows.map(row => row.authorId));
  const previousIds = new Set(previous.rows.map(row => row.authorId));
  const entered = [...currentIds].filter(authorId => !previousIds.has(authorId));
  const left = [...previousIds].filter(authorId => !currentIds.has(authorId));
  let notifications = 0;

  for (const [authors, earned] of [[entered, true], [left, false]] as const) {
    for (const authorId of authors) {
      const body = earned
        ? 'Afilli Popüler Yazar rozetini kazandın. Son 30 günlük sıralamada ilk 10 yazar arasındasın.'
        : 'Afilli Popüler Yazar rozetin, son 30 günlük sıralama ilk 10 dışında kaldığı için kaldırıldı.';
      const eventKey = `writer-badge:popular:${earned ? 'earned' : 'lost'}:${randomUUID()}`;
      const inserted = await db.query(`INSERT INTO social_notifications
        (recipient_id,actor_id,kind,event_key,notification_body)
        VALUES($1,$1,'writer_badge',$2,$3)
        ON CONFLICT(recipient_id,event_key) DO NOTHING`, [authorId, eventKey, body]);
      notifications += inserted.rowCount ?? 0;
    }
  }

  if (left.length) {
    await db.query(`UPDATE writer_popular_badge_authors
      SET is_popular=false,updated_at=clock_timestamp()
      WHERE is_popular=true AND author_id=ANY($1::text[])`, [left]);
  }
  if (currentIds.size) {
    await db.query(`INSERT INTO writer_popular_badge_authors(author_id,is_popular,updated_at)
      SELECT current.author_id,true,clock_timestamp()
      FROM unnest($1::text[]) AS current(author_id)
      ON CONFLICT(author_id) DO UPDATE SET is_popular=true,updated_at=clock_timestamp()
      WHERE writer_popular_badge_authors.is_popular=false`, [[...currentIds]]);
  }
  return notifications;
}

/**
 * Compare the live 30-day top ten with its persisted state and notify only
 * authors whose Popular Writer badge changed. The first run seeds a baseline.
 */
export async function syncWriterPopularityBadgeNotifications(db: Db = pool) {
  if (db !== pool) return syncWriterPopularityBadgeNotificationsInTransaction(db);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const count = await syncWriterPopularityBadgeNotificationsInTransaction(client);
    await client.query('COMMIT');
    return count;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * History is owner-scoped by the caller. Outside the top ten, ranks stay
 * private and are represented as null while the daily count remains visible.
 */
export async function writerPopularityHistory(authorId: string, db: Db = pool) {
  const result = await db.query<{
    date: string;
    rank: number | null;
    recentReadCount: number;
  }>(`SELECT snapshot_date::text AS date,
      CASE WHEN rank<=10 THEN rank ELSE NULL END AS rank,
      recent_read_count AS "recentReadCount"
    FROM writer_popularity_snapshots
    WHERE author_id=$1
      AND snapshot_date >= (now() AT TIME ZONE 'UTC')::date - 89
    ORDER BY snapshot_date DESC
    LIMIT 90`, [authorId]);
  return result.rows;
}

export function writerBadgesSql(authorId: string) {
  return `(SELECT coalesce(json_agg(badge ORDER BY sort_order),'[]'::json)
    FROM (
      SELECT 'successful'::text AS badge,1 AS sort_order
      WHERE ${writerPublishedBookCountSql(authorId)}>=1
        AND ${writerLifetimeReadCountSql(authorId)}>=10000
      UNION ALL
      SELECT 'master'::text,2
      WHERE ${writerPublishedBookCountSql(authorId)}>=3
        AND ${writerLifetimeReadCountSql(authorId)}>=50000
      UNION ALL
      SELECT 'popular'::text,3
      WHERE EXISTS(
        SELECT 1 FROM (
          SELECT b.author_id FROM authored_books b JOIN book_reads r ON r.book_id=b.id
          WHERE b.publication='published' AND NOT b.moderation_hidden
            AND r.reader_id<>b.author_id AND r.created_at>=now()-interval '30 days'
          GROUP BY b.author_id ORDER BY count(*) DESC,b.author_id LIMIT 10
        ) ranking WHERE ranking.author_id=${authorId}
      )
    ) achievements)`;
}
