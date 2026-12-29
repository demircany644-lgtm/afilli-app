import { pool } from '@workspace/db';
import { transaction } from './community';

export const WRITER_BOOK_RETENTION_DAYS = 2;
export const MAX_WRITER_BOOK_PURGE_BATCH = 25;

type DeletedBookCandidate = { book_id: string; owner_id: string };

function validateBatchSize(limit: number) {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_WRITER_BOOK_PURGE_BATCH) {
    throw new Error(`Silinen kitap temizleme sınırı 1–${MAX_WRITER_BOOK_PURGE_BATCH} arasında olmalı.`);
  }
}

async function purgeOne(candidate: DeletedBookCandidate): Promise<boolean> {
  return transaction(async db => {
    // Use the same lock and order as save, delete, and restore operations.
    // A concurrent author action wins without making the scheduled job wait.
    const lock = await db.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked',
      [`writer-book:${candidate.book_id}`],
    );
    if (!lock.rows[0]?.locked) return false;

    const book = (await db.query<{ author_id: string; deleted_at: Date | null }>(
      'SELECT author_id,deleted_at FROM authored_books WHERE id=$1 FOR UPDATE',
      [candidate.book_id],
    )).rows[0];
    if (!book || book.author_id !== candidate.owner_id || !book.deleted_at) return false;

    const tombstone = (await db.query<{ owner_id: string; expired: boolean }>(`
      SELECT owner_id,deleted_at <= now()-($2::int * interval '1 day') AS expired
      FROM writer_book_deletions WHERE book_id=$1 FOR UPDATE
    `, [candidate.book_id, WRITER_BOOK_RETENTION_DAYS])).rows[0];
    if (!tombstone || tombstone.owner_id !== candidate.owner_id || !tombstone.expired) return false;

    const media = (await db.query<{ media_id: string }>(
      'SELECT DISTINCT media_id::text AS media_id FROM writer_media_refs WHERE book_id=$1',
      [candidate.book_id],
    )).rows.map(row => row.media_id);

    // Keep community posts and their snapshots, but remove the now-dead book
    // link. A link-only post receives a short explanation to satisfy the
    // existing non-empty bulletin constraint.
    await db.query(`UPDATE bulletins SET book_id=NULL,deep_link=NULL,
      body=CASE WHEN length(trim(body))=0 AND cardinality(photo_ids)=0
        THEN 'Kitap bağlantısı kaldırıldı.' ELSE body END
      WHERE book_id=$1`, [candidate.book_id]);

    const removed = await db.query(
      'DELETE FROM authored_books WHERE id=$1 AND author_id=$2 AND deleted_at IS NOT NULL RETURNING id',
      [candidate.book_id, candidate.owner_id],
    );
    if (!removed.rowCount) throw new Error('Süresi dolan kitap silinemedi; işlem geri alındı.');

    if (media.length) {
      // This only starts the existing orphan grace period. The media worker
      // still checks document references and active offline reservations
      // before deleting any object from storage.
      await db.query(`UPDATE writer_uploads m
        SET released_at=coalesce(m.released_at,now()),orphaned_at=coalesce(m.orphaned_at,now())
        WHERE m.id=ANY($1::uuid[])
          AND NOT EXISTS (SELECT 1 FROM writer_media_refs r WHERE r.media_id=m.id)
          AND NOT EXISTS (SELECT 1 FROM writer_media_reservations r
            WHERE r.media_id=m.id AND r.released_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM authored_books b WHERE
            position(m.id::text in coalesce(b.writer_data::text,''))>0 OR
            position(m.id::text in coalesce(b.published_data::text,''))>0 OR
            position(m.id::text in coalesce(b.supporter_data::text,''))>0 OR
            position(m.id::text in coalesce(b.cover,''))>0 OR
            position(m.id::text in coalesce(b.body,''))>0)`,
      [media]);
    }
    // Keep the tombstone so delayed/offline clients cannot recreate this ID.
    return true;
  });
}

export async function purgeExpiredWriterBooks(limit = MAX_WRITER_BOOK_PURGE_BATCH) {
  validateBatchSize(limit);
  const candidates = (await pool.query<DeletedBookCandidate>(`
    SELECT d.book_id::text AS book_id,d.owner_id
    FROM writer_book_deletions d
    JOIN authored_books b ON b.id=d.book_id AND b.author_id=d.owner_id
    WHERE d.deleted_at <= now()-($2::int * interval '1 day') AND b.deleted_at IS NOT NULL
    ORDER BY d.deleted_at,d.book_id
    LIMIT $1
  `, [limit, WRITER_BOOK_RETENTION_DAYS])).rows;

  let purged = 0;
  let skipped = 0;
  for (const candidate of candidates) {
    if (await purgeOne(candidate)) purged += 1;
    else skipped += 1;
  }
  return { scanned: candidates.length, purged, skipped };
}
