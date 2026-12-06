import { pool, type PoolClient } from '@workspace/db';
import { GetAdminBookPublicationResponse, type BookPublicationInput, type BookPublicationState, type BookRemovalHealth } from '@workspace/api-zod';
import { audit } from './admin';
import { fail, transaction } from './community';
import { notifyBookRecommendations } from './book-recommendation-events';
import { bookRemovalWorkerHealth, bookRemovalHealthStatus, BOOK_REMOVAL_WARNING_SECONDS,
  BOOK_REMOVAL_CRITICAL_SECONDS, type BookRemovalWorkerHealth } from './book-removal-worker-health';

/** Read-only: never call applyDue here; monitoring must also work for broken plans. */
export async function getBookRemovalHealth(db: PoolClient | typeof pool = pool,
  worker: BookRemovalWorkerHealth = bookRemovalWorkerHealth): Promise<BookRemovalHealth> {
  const { rows } = await db.query<{ checkedAt: Date; pendingCount: number; oldestScheduledAt: Date | null; oldestDelaySeconds: number }>(`
    WITH instant AS MATERIALIZED (SELECT clock_timestamp() AS at),
    pending AS (
      SELECT b.removal_scheduled_at FROM authored_books b,instant
      WHERE b.removal_scheduled_at<=instant.at AND b.admin_removed_at IS NULL
    )
    SELECT instant.at AS "checkedAt",count(p.removal_scheduled_at)::int AS "pendingCount",
      min(p.removal_scheduled_at) AS "oldestScheduledAt",
      coalesce(greatest(0,floor(extract(epoch FROM instant.at-min(p.removal_scheduled_at)))))::int AS "oldestDelaySeconds"
    FROM instant LEFT JOIN pending p ON true GROUP BY instant.at`);
  const row = rows[0], state = worker.snapshot();
  return {
    checkedAt: row.checkedAt, pendingCount: row.pendingCount,
    oldestScheduledAt: iso(row.oldestScheduledAt), oldestDelaySeconds: row.oldestDelaySeconds,
    status: bookRemovalHealthStatus(row.pendingCount, row.oldestDelaySeconds, state.workerConsecutiveFailures),
    warningAfterSeconds: BOOK_REMOVAL_WARNING_SECONDS, criticalAfterSeconds: BOOK_REMOVAL_CRITICAL_SECONDS,
    ...state,
  };
}

type Book = {
  id: string; title: string; author_id: string; author_name: string;
  publication: string; moderation_hidden: boolean; legacy_public: boolean; has_public_snapshot: boolean;
  published_at: Date | null; publication_first_at: Date | null; publication_cycle_at: Date | null;
  publication_total_seconds: number; admin_removed_at: Date | null; removal_scheduled_at: Date | null;
  now: Date;
};
const iso = (date: Date | null) => date?.toISOString() ?? null;
const cycle = (book: Book) => book.publication_cycle_at ?? book.published_at;
const released = (book: Book) => book.publication === 'published' || book.legacy_public;
const seconds = (start: Date | null, end: Date) => start ? Math.max(0, Math.floor((end.getTime() - start.getTime()) / 1000)) : 0;

async function lockedBook(db: PoolClient, id: string): Promise<Book> {
  const book = (await db.query<Book>(`SELECT b.*,u.nickname AS author_name,clock_timestamp() AS now,
    (b.writer_data IS NULL AND EXISTS(SELECT 1 FROM bulletins WHERE book_id=b.id)) AS legacy_public,
    (b.publication='published' OR (b.writer_data IS NULL AND EXISTS(SELECT 1 FROM bulletins WHERE book_id=b.id))
      OR jsonb_array_length(coalesce(b.published_data->'chapters','[]'::jsonb))>0) AS has_public_snapshot
    FROM authored_books b JOIN community_users u ON u.id=b.author_id WHERE b.id=$1 FOR UPDATE OF b`, [id])).rows[0];
  return book ?? fail(404, 'Kitap bulunamadı.');
}

// Visibility closes at the deadline in publicBook(), even between sweeps or
// while a server is down. The durable removal timestamp is that effective time.
async function applyDue(db: PoolClient, book: Book) {
  if (!book.removal_scheduled_at || book.removal_scheduled_at > book.now || book.admin_removed_at) return;
  const action = (await db.query<{ id: string; actor_id: string; reason: string }>(`SELECT id,actor_id,reason
    FROM book_publication_actions WHERE book_id=$1 AND status='scheduled' FOR UPDATE`, [book.id])).rows[0];
  if (!action) throw new Error('Scheduled book removal has no durable action record');
  const elapsed = released(book) ? seconds(cycle(book), book.removal_scheduled_at) : 0;
  const total = book.publication_total_seconds + elapsed;
  await db.query(`UPDATE authored_books SET admin_removed_at=$2,removal_scheduled_at=NULL,
    publication_first_at=coalesce(publication_first_at,published_at),
    publication_cycle_at=NULL,publication_total_seconds=$3 WHERE id=$1`,
  [book.id, book.removal_scheduled_at, total]);
  await db.query(`UPDATE book_publication_actions SET status='removed',removed_at=$2,
    published_seconds=$3,total_published_seconds=$4 WHERE id=$1`,
  [action.id, book.removal_scheduled_at, elapsed, total]);
  await audit(db, action.actor_id, 'book.publication.remove', 'book', book.id, action.reason,
    { removalId: action.id, effectiveAt: iso(book.removal_scheduled_at), processedAt: iso(book.now), totalPublishedSeconds: total });
  await notifyBookRecommendations(db);
}

export async function bookPublicationState(db: PoolClient, id: string): Promise<BookPublicationState> {
  let book = await lockedBook(db, id);
  await applyDue(db, book);
  book = await lockedBook(db, id);
  const history = (await db.query(`SELECT id,title,author_id AS "authorId",author_name AS "authorName",
    first_published_at AS "firstPublishedAt",published_since AS "publishedSince",scheduled_for AS "scheduledFor",
    removed_at AS "removedAt",published_seconds AS "publishedSeconds",total_published_seconds AS "totalPublishedSeconds",
    reason,explanation,actor_id AS "actorId",actor_name AS "actorName",status,
    republished_at AS "republishedAt",republished_by_id AS "republishedById",republished_by_name AS "republishedByName",
    cancelled_at AS "cancelledAt",cancelled_by_id AS "cancelledById",cancelled_by_name AS "cancelledByName",
    created_at AS "createdAt" FROM book_publication_actions WHERE book_id=$1 ORDER BY created_at DESC,id DESC`, [id])).rows
    .map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value instanceof Date ? value.toISOString() : value])));
  const active = released(book) && !book.admin_removed_at;
  return {
    id, firstPublishedAt: iso(book.publication_first_at ?? book.published_at),
    publishedAt: iso(book.publication_cycle_at ?? book.published_at), removedAt: iso(book.admin_removed_at),
    scheduledAt: iso(book.removal_scheduled_at),
    totalPublishedSeconds: book.publication_total_seconds + (active ? seconds(cycle(book), book.now) : 0),
    canRemove: active, canRepublish: !!book.admin_removed_at && book.has_public_snapshot,
    moderationHidden: book.moderation_hidden, history: GetAdminBookPublicationResponse.shape.history.parse(history),
  };
}

export async function changeBookPublication(db: PoolClient, id: string,
  actor: { id: string }, input: BookPublicationInput) {
  let book = await lockedBook(db, id);
  await applyDue(db, book);
  book = await lockedBook(db, id);
  const actorName = (await db.query('SELECT nickname FROM community_users WHERE id=$1', [actor.id])).rows[0]?.nickname;
  if (!actorName) return fail(403, 'Yönetici hesabı bulunamadı.');
  if (input.action === 'republish') {
    if (!book.admin_removed_at || !book.has_public_snapshot) return fail(409, 'Yalnızca yönetici tarafından kaldırılmış, yayın içeriği korunan kitap yeniden yayınlanabilir.');
    if (book.moderation_hidden) return fail(409, 'Önce ayrı içerik denetimi engelini kaldırın.');
    const last = (await db.query(`SELECT id FROM book_publication_actions
      WHERE book_id=$1 AND status='removed' AND republished_at IS NULL ORDER BY removed_at DESC,id DESC LIMIT 1 FOR UPDATE`, [id])).rows[0];
    if (!last) throw new Error('Removed book has no durable history record');
    await db.query(`UPDATE authored_books SET admin_removed_at=NULL,publication='published',
      publication_first_at=coalesce(publication_first_at,published_at),
      published_at=$2,publication_cycle_at=$2 WHERE id=$1`, [id, book.now]);
    await db.query(`UPDATE book_publication_actions SET republished_at=$2,republished_by_id=$3,republished_by_name=$4 WHERE id=$1`,
      [last.id, book.now, actor.id, actorName]);
    await audit(db, actor.id, 'book.publication.republish', 'book', id, 'Kitap yeniden yayınlandı.', { removalId: last.id });
  } else if (input.action === 'cancel') {
    if (!book.removal_scheduled_at) return fail(409, 'Bekleyen kaldırma planı yok.');
    await cancelPlan(db, book, actor.id, actorName);
  } else {
    if (!input.reason) return fail(400, 'Kaldırma nedeni seçmek zorunludur.');
    if (!released(book) || book.admin_removed_at) return fail(409, 'Kitap yayında değil.');
    let scheduledFor = book.now;
    if (input.action === 'schedule') {
      scheduledFor = new Date(input.scheduledFor ?? '');
      if (!Number.isFinite(scheduledFor.getTime()) || scheduledFor <= book.now)
        return fail(400, 'Geçerli ve gelecekte bir tarih ve saat seçin.');
    }
    if (book.removal_scheduled_at) {
      // Replacing a plan preserves the old record as cancelled, never erases it.
      await cancelPlan(db, book, actor.id, actorName);
    }
    await db.query(`INSERT INTO book_publication_actions(book_id,title,author_id,author_name,first_published_at,
      published_since,scheduled_for,reason,explanation,actor_id,actor_name)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [id, book.title, book.author_id, book.author_name, book.publication_first_at ?? book.published_at,
      cycle(book), scheduledFor, input.reason, input.explanation?.trim() ?? '', actor.id, actorName]);
    await db.query(`UPDATE authored_books SET removal_scheduled_at=$2,
      publication_first_at=coalesce(publication_first_at,published_at) WHERE id=$1`, [id, scheduledFor]);
    await audit(db, actor.id, 'book.publication.schedule', 'book', id, input.reason,
      { scheduledFor: iso(scheduledFor), explanation: input.explanation?.trim() ?? '' });
  }
  await notifyBookRecommendations(db);
  return bookPublicationState(db, id);
}

async function cancelPlan(db: PoolClient, book: Book, actorId: string, actorName: string) {
  await db.query(`UPDATE book_publication_actions SET status='cancelled',cancelled_at=$2,cancelled_by_id=$3,cancelled_by_name=$4
    WHERE book_id=$1 AND status='scheduled'`, [book.id, book.now, actorId, actorName]);
  await db.query('UPDATE authored_books SET removal_scheduled_at=NULL WHERE id=$1', [book.id]);
  await audit(db, actorId, 'book.publication.cancel', 'book', book.id, 'Kaldırma planı iptal edildi.', {});
}

export async function sweepScheduledBookRemovals() {
  return transaction(async db => {
    const due = await db.query<{ id: string }>(`SELECT id FROM authored_books
      WHERE removal_scheduled_at<=clock_timestamp() AND admin_removed_at IS NULL
      ORDER BY removal_scheduled_at,id LIMIT 100 FOR UPDATE SKIP LOCKED`);
    for (const { id } of due.rows) await applyDue(db, await lockedBook(db, id));
    return due.rowCount ?? 0;
  });
}
