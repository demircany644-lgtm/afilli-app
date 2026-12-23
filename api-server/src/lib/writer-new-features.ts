import { pool } from '@workspace/db';
import type {
  WriterBookReview, WriterBookReviewDecisionInput, WriterBookReviewPage,
  WriterBookSeriesAssignment, WriterDocument, WriterSeries, WriterShareIntentInput,
  WriterShareIntentResult, WriterShareRankingResponse,
} from '@workspace/api-zod';
import type { Transaction } from './community';
import { fail } from './community';
import { ownWriter } from './writer-service';
import { legacyDocument, normalizeDocument, validateBookDocument } from './writer-document';

type Db = Transaction | typeof pool;
export async function getWriterSeries(ownerId: string, db: Db = pool): Promise<WriterSeries[]> {
  const result = await db.query<{
    id: string; title: string; createdAt: Date; bookIds: string[] | null;
  }>(`SELECT s.id,s.title,s.created_at AS "createdAt",
      coalesce(array_agg(sb.book_id::text ORDER BY sb.position,sb.created_at,sb.book_id)
        FILTER (WHERE b.id IS NOT NULL),'{}') AS "bookIds"
    FROM writer_book_series s
    LEFT JOIN writer_book_series_books sb ON sb.series_id=s.id
    LEFT JOIN authored_books b ON b.id=sb.book_id AND b.deleted_at IS NULL
    WHERE s.owner_id=$1 GROUP BY s.id ORDER BY s.created_at,s.id`, [ownerId]);
  return result.rows.map(row => ({
    id: row.id, title: row.title, createdAt: new Date(row.createdAt),
    bookIds: row.bookIds ?? [],
  }));
}

export async function createWriterSeries(ownerId: string, titleValue: string, db: Transaction): Promise<WriterSeries> {
  const title = titleValue.trim();
  if (!title || title.length > 80) return fail(400, 'Seri adı 1–80 karakter olmalı.');
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`writer-series:${ownerId}`]);
  const existing = await db.query('SELECT 1 FROM writer_book_series WHERE owner_id=$1 AND lower(title)=lower($2) LIMIT 1', [ownerId, title]);
  if (existing.rowCount) return fail(409, 'Bu seri adı zaten kullanılıyor.');
  const inserted = await db.query<{ id: string; title: string; createdAt: Date }>(`INSERT INTO writer_book_series(owner_id,title)
    VALUES($1,$2) RETURNING id,title,created_at AS "createdAt"`, [ownerId, title]);
  const series = inserted.rows[0];
  return { id: series.id, title: series.title, createdAt: new Date(series.createdAt), bookIds: [] };
}

export async function setWriterBookSeries(
  ownerId: string, bookId: string, seriesId: string | null, db: Transaction,
): Promise<WriterBookSeriesAssignment> {
  await ownWriter(bookId, ownerId, db, true);
  if (seriesId === null) {
    await db.query('DELETE FROM writer_book_series_books WHERE book_id=$1', [bookId]);
    return { bookId, seriesId: null };
  }
  const series = await db.query('SELECT id FROM writer_book_series WHERE id=$1 AND owner_id=$2', [seriesId, ownerId]);
  if (!series.rowCount) return fail(404, 'Seri bulunamadı.');
  await db.query(`INSERT INTO writer_book_series_books(series_id,book_id,position)
    VALUES($1,$2,coalesce((SELECT max(position)+1 FROM writer_book_series_books WHERE series_id=$1),0))
    ON CONFLICT(book_id) DO UPDATE SET series_id=excluded.series_id,position=excluded.position`,
  [seriesId, bookId]);
  return { bookId, seriesId };
}

type ReviewRow = {
  id: string; bookId: string; authorId: string; authorName: string; title: string; revision: number;
  status: 'pending' | 'approved' | 'rejected'; copyrightConsentAt: Date; requestedAt: Date;
  reviewedAt: Date | null; reviewerName: string | null; note: string | null; document: WriterDocument;
};
function reviewRecord(row: ReviewRow): WriterBookReview {
  return {
    ...row,
    revision: Number(row.revision),
    copyrightConsentAt: new Date(row.copyrightConsentAt),
    requestedAt: new Date(row.requestedAt),
    reviewedAt: row.reviewedAt ? new Date(row.reviewedAt) : null,
  };
}

const REVIEW_SELECT = `SELECT r.id,r.book_id AS "bookId",r.owner_id AS "authorId",
  author.nickname AS "authorName",r.document->>'title' AS title,r.revision,r.status,
  r.copyright_accepted_at AS "copyrightConsentAt",r.requested_at AS "requestedAt",
  r.reviewed_at AS "reviewedAt",reviewer.nickname AS "reviewerName",r.note,r.document
  FROM writer_book_reviews r
  JOIN community_users author ON author.id=r.owner_id
  LEFT JOIN community_users reviewer ON reviewer.id=r.reviewer_id`;

export async function requestWriterBookReview(
  ownerId: string, bookId: string, copyrightAccepted: boolean, db: Transaction,
): Promise<WriterBookReview> {
  if (!copyrightAccepted) return fail(400, 'Onaya göndermeden önce telif ve içerik sorumluluğunu onayla.');
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`writer-book:${bookId}`]);
  const row = await ownWriter(bookId, ownerId, db, true);
  const document = normalizeDocument(row.writer_data ?? legacyDocument(row));
  validateBookDocument(document);
  const pending = await db.query<{ id: string }>(`SELECT id FROM writer_book_reviews
    WHERE book_id=$1 AND status='pending' LIMIT 1`, [bookId]);
  if (pending.rowCount) return fail(409, 'Bu kitabın bekleyen bir onay isteği var. Sonuçlandıktan sonra yeni sürümü gönderebilirsin.');
  const inserted = await db.query<{ id: string }>(`INSERT INTO writer_book_reviews
    (book_id,owner_id,revision,document,status,copyright_accepted_at)
    VALUES($1,$2,$3,$4,'pending',clock_timestamp()) RETURNING id`, [bookId, ownerId, row.writer_revision, document]);
  const created = await db.query<ReviewRow>(`${REVIEW_SELECT} WHERE r.id=$1`, [inserted.rows[0].id]);
  return reviewRecord(created.rows[0]);
}

export async function getAdminWriterBookReviews(
  status: 'pending' | 'approved' | 'rejected' | 'all', offset: number, db: Db = pool,
): Promise<WriterBookReviewPage> {
  const pageSize = 25;
  const filter = status === 'all' ? null : status;
  const rows = await db.query<ReviewRow>(`${REVIEW_SELECT}
    WHERE ($1::text IS NULL OR r.status=$1)
    ORDER BY CASE WHEN r.status='pending' THEN 0 ELSE 1 END,r.requested_at DESC,r.id DESC
    LIMIT $2 OFFSET $3`, [filter, pageSize, offset]);
  const total = (await db.query<{ total: number }>(`SELECT count(*)::int AS total
    FROM writer_book_reviews WHERE ($1::text IS NULL OR status=$1)`, [filter])).rows[0].total;
  return {
    items: rows.rows.map(reviewRecord),
    total,
    nextOffset: offset + pageSize < total ? offset + pageSize : null,
  };
}

export async function decideAdminWriterBookReview(
  reviewId: string, adminId: string, decision: WriterBookReviewDecisionInput['decision'],
  noteValue: string | undefined, db: Transaction,
): Promise<WriterBookReview> {
  const note = noteValue?.trim() || null;
  if (decision === 'reject' && (!note || note.length < 3)) return fail(400, 'Ret kararı için en az 3 karakterlik açıklama yaz.');
  const current = await db.query<{ status: string }>('SELECT status FROM writer_book_reviews WHERE id=$1 FOR UPDATE', [reviewId]);
  if (!current.rowCount) return fail(404, 'Onay isteği bulunamadı.');
  if (current.rows[0].status !== 'pending') return fail(409, 'Bu onay isteği daha önce sonuçlandırılmış.');
  await db.query(`UPDATE writer_book_reviews SET status=$2,reviewer_id=$3,reviewed_at=clock_timestamp(),note=$4
    WHERE id=$1`, [reviewId, decision === 'approve' ? 'approved' : 'rejected', adminId, note]);
  const result = await db.query<ReviewRow>(`${REVIEW_SELECT} WHERE r.id=$1`, [reviewId]);
  return reviewRecord(result.rows[0]);
}

async function rankingRows(userId: string, db: Db) {
  return db.query<{
    monthStart: string; monthEnd: string; rewardWindowOpen: boolean;
    rank: number | null; authorId: string; authorName: string; shareCount: number;
  }>(`WITH bounds AS (
      SELECT date_trunc('month',clock_timestamp() AT TIME ZONE 'UTC')::date AS month_start
    ), totals AS (
      SELECT e.user_id,count(*)::int AS share_count,min(e.created_at) AS first_share
      FROM writer_share_intents e,bounds
      WHERE e.month_start=bounds.month_start GROUP BY e.user_id
    ), ranked AS (
      SELECT t.user_id,t.share_count,row_number() OVER(
        ORDER BY t.share_count DESC,t.first_share ASC,t.user_id ASC)::int AS rank
      FROM totals t
    )
    SELECT bounds.month_start::text AS "monthStart",
      (bounds.month_start+interval '1 month')::date::text AS "monthEnd",
      ((clock_timestamp() AT TIME ZONE 'UTC') < bounds.month_start+interval '7 days') AS "rewardWindowOpen",
      ranked.rank,u.id AS "authorId",u.nickname AS "authorName",ranked.share_count AS "shareCount"
    FROM bounds
    LEFT JOIN ranked ON ranked.user_id=$1
    LEFT JOIN community_users u ON u.id=ranked.user_id`, [userId]);
}

export async function getWriterShareRanking(userId: string, db: Db = pool): Promise<WriterShareRankingResponse> {
  const own = (await rankingRows(userId, db)).rows[0];
  const leaders = await db.query<{ rank: number; authorId: string; authorName: string; shareCount: number; isCurrentUser: boolean }>(
    `WITH bounds AS (
       SELECT date_trunc('month',clock_timestamp() AT TIME ZONE 'UTC')::date AS month_start
     ), totals AS (
       SELECT e.user_id,count(*)::int AS share_count,min(e.created_at) AS first_share
       FROM writer_share_intents e,bounds WHERE e.month_start=bounds.month_start GROUP BY e.user_id
     ), ranked AS (
       SELECT t.user_id,t.share_count,row_number() OVER(
         ORDER BY t.share_count DESC,t.first_share ASC,t.user_id ASC)::int AS rank FROM totals t
     )
     SELECT r.rank,u.id AS "authorId",u.nickname AS "authorName",r.share_count AS "shareCount",
       (r.user_id=$1) AS "isCurrentUser"
     FROM ranked r JOIN community_users u ON u.id=r.user_id
     WHERE r.rank<=10 ORDER BY r.rank`, [userId]);
  const previous = await db.query<{ rank: number; authorId: string; authorName: string; shareCount: number }>(
    `WITH bounds AS (
       SELECT (date_trunc('month',clock_timestamp() AT TIME ZONE 'UTC')::date-interval '1 month')::date AS month_start
     ), totals AS (
       SELECT e.user_id,count(*)::int AS share_count,min(e.created_at) AS first_share
       FROM writer_share_intents e,bounds WHERE e.month_start=bounds.month_start GROUP BY e.user_id
     ), ranked AS (
       SELECT t.user_id,t.share_count,row_number() OVER(
         ORDER BY t.share_count DESC,t.first_share ASC,t.user_id ASC)::int AS rank FROM totals t
     )
     SELECT r.rank,u.id AS "authorId",u.nickname AS "authorName",r.share_count AS "shareCount"
     FROM ranked r JOIN community_users u ON u.id=r.user_id
     WHERE r.rank<=3 ORDER BY r.rank`);
  const rewardWinners = previous.rows;
  const rewardWindowOpen = !!own.rewardWindowOpen;
  return {
    monthStart: new Date(`${String(own.monthStart).slice(0, 10)}T00:00:00.000Z`),
    monthEnd: new Date(`${String(own.monthEnd).slice(0, 10)}T00:00:00.000Z`),
    items: leaders.rows,
    ownRank: own.rank == null ? null : Number(own.rank),
    ownShareCount: Number(own.shareCount ?? 0),
    rewardWinners,
    rewardDurationDays: 7,
    rewardWindowOpen,
    ownRewardActive: rewardWindowOpen && rewardWinners.some(winner => winner.authorId === userId),
  };
}

export async function recordWriterShareIntent(
  ownerId: string, bookId: string, input: WriterShareIntentInput, db: Transaction,
): Promise<WriterShareIntentResult> {
  const book = await ownWriter(bookId, ownerId, db, true);
  const document = book.published_data ?? (book.legacy_public ? legacyDocument(book) : null);
  if (!document || !book.public_visible) return fail(409, 'Sadece herkese açık kitaplar paylaşım sıralamasına katılır.');
  if (input.chapterId && !document.chapters.some(chapter => chapter.id === input.chapterId && chapter.status === 'published')) {
    return fail(404, 'Herkese açık bölüm bulunamadı.');
  }
  const inserted = await db.query(`INSERT INTO writer_share_intents(user_id,book_id,chapter_id,intent_id,platform,month_start)
    VALUES($1,$2,$3,$4,$5,date_trunc('month',clock_timestamp() AT TIME ZONE 'UTC')::date)
    ON CONFLICT(user_id,intent_id) DO NOTHING RETURNING id`,
  [ownerId, bookId, input.chapterId, input.intentId, input.platform]);
  if (!inserted.rowCount) {
    const prior = await db.query<{ book_id: string; chapter_id: string | null; platform: string }>(
      'SELECT book_id,chapter_id,platform FROM writer_share_intents WHERE user_id=$1 AND intent_id=$2',
      [ownerId, input.intentId]);
    const event = prior.rows[0];
    if (!event || event.book_id !== bookId || event.chapter_id !== input.chapterId || event.platform !== input.platform) {
      return fail(409, 'Paylaşım kimliği başka bir işlemde kullanılmış.');
    }
  }
  const ranking = await getWriterShareRanking(ownerId, db);
  return {
    monthStart: ranking.monthStart,
    shareCount: ranking.ownShareCount,
    rank: ranking.ownRank,
    countsAsShareIntent: true,
  };
}
