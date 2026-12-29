import { createHash } from 'node:crypto';
import { pool } from '@workspace/db';
import { getReaderParagraphs } from '@workspace/reader-core';
import type { ReaderBookRating, ReaderChapter, ReaderParagraph } from '@workspace/api-zod';
import { fail, type Transaction } from './community';
import { writerRow } from './writer-service';
import { legacyDocument } from './writer-document';
import { commentTree } from './book-comment-query';
import { socialNotify } from './social';
import { hasVerifiedWebIbanPremiumMembership } from './premium-features';
import { assertDirectContactOpen, directContactOpenSql } from './direct-contact';

type Db = Transaction | typeof pool;
export type ReaderContext = { bookId: string; chapterId: string; chapterTitle: string; html: string; chapters: string[]; authorId: string };
const digest = (text: string) => createHash('sha256').update(text).digest('hex');

export async function readerContext(bookId: string, chapterId: string, db: Db = pool, lock = false, viewerId: string | null = null): Promise<ReaderContext> {
  const book = await writerRow(bookId, db, lock);
  if (!book.public_visible) return fail(404, 'Yayınlanmış kitap bulunamadı.');
  const doc = book.published_data ?? legacyDocument(book);
  const supporterAccess = book.author_id === viewerId
    || (!!viewerId && await hasVerifiedWebIbanPremiumMembership(viewerId, db));
  const supporterChapters = supporterAccess ? book.supporter_data?.chapters ?? [] : [];
  const chapters = [...doc.chapters, ...supporterChapters.filter(item => !doc.chapters.some(pub => pub.id === item.id))];
  const chapter = chapters.find(item => item.id === chapterId);
  if (!chapter) return fail(404, 'Bu bölüm henüz yayında değil.');
  return { bookId, chapterId, chapterTitle: chapter.title, html: chapter.html, chapters: chapters.map(item => item.id), authorId: book.author_id };
}

/** Unique unchanged text survives insertions elsewhere. Duplicate text is tied to
 * the exact snapshot: ambiguity must archive a thread, never move it elsewhere. */
async function paragraphRegistry(context: ReaderContext, db: Db) {
  const contentHash = digest(context.html);
  const paragraphs = getReaderParagraphs(context.html).map(item => ({
    ...item, text: item.text.normalize('NFC').trim().replace(/\s+/g, ' '),
  })).filter(item => !!item.text);
  const frequencies = new Map<string, number>(), occurrences = new Map<string, number>();
  const previous = (await db.query<{ content_key: string }>(
    'SELECT content_key FROM reader_paragraphs WHERE book_id=$1 AND chapter_id=$2',
    [context.bookId, context.chapterId])).rows;
  const ambiguous = new Set(previous.filter(row => row.content_key.includes(':')).map(row => row.content_key.split(':')[0]));
  for (const item of paragraphs) frequencies.set(item.text, (frequencies.get(item.text) ?? 0) + 1);
  const keys = paragraphs.map(item => {
    const occurrence = occurrences.get(item.text) ?? 0;
    occurrences.set(item.text, occurrence + 1);
    const fingerprint = digest(item.text);
    return fingerprint + ((frequencies.get(item.text) ?? 0) > 1 || ambiguous.has(fingerprint) ? `:${contentHash}:${occurrence}` : '');
  });
  if (keys.length) await db.query(`INSERT INTO reader_paragraphs(book_id,chapter_id,content_key,quote)
    SELECT $1,$2,k,q FROM unnest($3::text[],$4::text[]) AS source(k,q) ON CONFLICT DO NOTHING`,
  [context.bookId, context.chapterId, keys, paragraphs.map(item => Array.from(item.text).slice(0, 200).join(''))]);
  const rows = (await db.query<{ id: string; content_key: string; quote: string }>(
    'SELECT id,content_key,quote FROM reader_paragraphs WHERE book_id=$1 AND chapter_id=$2',
    [context.bookId, context.chapterId])).rows;
  const byKey = new Map(rows.map(row => [row.content_key, row]));
  const current = paragraphs.map((item, i) => ({ ...byKey.get(keys[i])!, path: item.path }));
  return { contentHash, current, rows };
}

export async function assertReaderParagraph(db: Db, context: ReaderContext, paragraphId: string, allowArchived = false) {
  const registry = await paragraphRegistry(context, db);
  const found = registry.rows.find(row => row.id === paragraphId);
  if (!found) return fail(404, 'Paragraf bu bölüme ait değil.');
  if (!allowArchived && !registry.current.some(row => row.id === paragraphId)) return fail(409, 'Bu paragrafın metni değişti. Önceki konuşma arşivde korunuyor; bölümü yenile.');
}

export async function readerChapter(context: ReaderContext, actor: string | null, db: Db = pool): Promise<ReaderChapter> {
  if (actor) await assertDirectContactOpen(db, actor, context.authorId);
  const registry = await paragraphRegistry(context, db);
  const counts = (await db.query<{ paragraph_id: string | null; count: number }>(`WITH RECURSIVE ${commentTree()}
    SELECT t.paragraph_id,count(*)::int AS count FROM visible_comment_nodes n JOIN writer_comments c ON c.id=n.id
    LEFT JOIN reader_comment_targets t ON t.comment_id=n.id WHERE n.chapter_id=$3
      AND ($4::text IS NULL OR ${directContactOpenSql('$4', 'c.author_id')}) GROUP BY t.paragraph_id`,
  [context.bookId, context.chapters, context.chapterId, actor])).rows;
  const likes = (await db.query<{ paragraph_id: string | null; count: number; liked: boolean }>(`SELECT paragraph_id,
    count(*)::int AS count,coalesce(bool_or(user_id=$3),false) AS liked FROM reader_likes
    WHERE book_id=$1 AND chapter_id=$2
      AND ($4::text IS NULL OR ${directContactOpenSql('$4', 'user_id')}) GROUP BY paragraph_id`,
  [context.bookId, context.chapterId, actor, actor])).rows;
  const applause = (await db.query<{ count: number; applauded: boolean }>(`SELECT count(*)::int AS count,
    coalesce(bool_or(user_id=$3),false) AS applauded FROM reader_chapter_applause
    WHERE book_id=$1 AND chapter_id=$2
      AND ($4::text IS NULL OR ${directContactOpenSql('$4', 'user_id')})`,
  [context.bookId, context.chapterId, actor, actor])).rows[0];
  const highlights = actor ? (await db.query<{ paragraph_id: string }>(`SELECT h.paragraph_id FROM reader_paragraph_highlights h
    JOIN reader_paragraphs p ON p.id=h.paragraph_id
    WHERE p.book_id=$1 AND p.chapter_id=$2 AND h.user_id=$3`, [context.bookId, context.chapterId, actor])).rows : [];
  const reads = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM reader_chapter_reads
    WHERE book_id=$1 AND chapter_id=$2
      AND ($3::text IS NULL OR ${directContactOpenSql('$3', 'reader_id')})`,
  [context.bookId, context.chapterId, actor]);
  const countMap = new Map(counts.map(row => [row.paragraph_id, row.count]));
  const likeMap = new Map(likes.map(row => [row.paragraph_id, row]));
  const highlighted = new Set(highlights.map(row => row.paragraph_id));
  const item = (row: { id: string; quote: string; path?: string }, archived: boolean): ReaderParagraph => ({
    id: row.id, path: row.path ?? '', quote: row.quote, archived,
    commentCount: countMap.get(row.id) ?? 0, likeCount: likeMap.get(row.id)?.count ?? 0, liked: likeMap.get(row.id)?.liked ?? false,
    highlighted: highlighted.has(row.id),
  });
  const currentIds = new Set(registry.current.map(row => row.id));
  return {
    bookId: context.bookId, chapterId: context.chapterId, contentHash: registry.contentHash,
    likeCount: likeMap.get(null)?.count ?? 0, liked: likeMap.get(null)?.liked ?? false,
    applauseCount: applause?.count ?? 0, applauded: applause?.applauded ?? false,
    readCount: reads.rows[0]?.count ?? 0,
    commentCount: counts.reduce((sum, row) => sum + row.count, 0), chapterCommentCount: countMap.get(null) ?? 0,
    paragraphs: registry.current.map(row => item(row, false)),
    archived: registry.rows.filter(row => !currentIds.has(row.id) && ((countMap.get(row.id) ?? 0) > 0 || (likeMap.get(row.id)?.count ?? 0) > 0 || highlighted.has(row.id)))
      .map(row => item(row, true)),
  };
}

/** Counts a published chapter once per reader and day; authors' own reads stay out of public totals. */
export async function recordChapterRead(db: Transaction, context: ReaderContext, actor: string) {
  if (context.authorId !== actor) await db.query(`INSERT INTO reader_chapter_reads(book_id,chapter_id,reader_id)
    VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, [context.bookId, context.chapterId, actor]);
  return readerChapter(context, actor, db);
}

export async function readerLike(db: Transaction, book: string, chapter: string, actor: string, liked: boolean, paragraph: string | null) {
  const context = await readerContext(book, chapter, db, true, actor);
  if (paragraph) await assertReaderParagraph(db, context, paragraph, !liked);
  if (liked) {
    const inserted = await db.query(`INSERT INTO reader_likes(book_id,chapter_id,paragraph_id,user_id)
      VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING user_id`, [book, chapter, paragraph, actor]);
    if (!paragraph && inserted.rowCount) {
      await socialNotify(db, context.authorId, actor, 'book_like', `chapter_like:${book}:${chapter}:${actor}`, null, book, null, chapter);
    }
  }
  else await db.query(`DELETE FROM reader_likes WHERE book_id=$1 AND chapter_id=$2
    AND paragraph_id IS NOT DISTINCT FROM $3::uuid AND user_id=$4`, [book, chapter, paragraph, actor]);
  return readerChapter(context, actor, db);
}

export async function readerChapterApplause(db: Transaction, book: string, chapter: string, actor: string, applauded: boolean) {
  const context = await readerContext(book, chapter, db, true, actor);
  if (applauded) await db.query(`INSERT INTO reader_chapter_applause(book_id,chapter_id,user_id)
    VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, [book, chapter, actor]);
  else await db.query('DELETE FROM reader_chapter_applause WHERE book_id=$1 AND chapter_id=$2 AND user_id=$3', [book, chapter, actor]);
  return readerChapter(context, actor, db);
}

export async function readerParagraphHighlight(db: Transaction, book: string, chapter: string, paragraph: string, actor: string, highlighted: boolean) {
  const context = await readerContext(book, chapter, db, true, actor);
  await assertReaderParagraph(db, context, paragraph, !highlighted);
  if (highlighted) await db.query(`INSERT INTO reader_paragraph_highlights(paragraph_id,user_id)
    VALUES($1,$2) ON CONFLICT DO NOTHING`, [paragraph, actor]);
  else await db.query('DELETE FROM reader_paragraph_highlights WHERE paragraph_id=$1 AND user_id=$2', [paragraph, actor]);
  return readerChapter(context, actor, db);
}

export async function readerBookRating(book: string, actor: string | null, db: Db = pool): Promise<ReaderBookRating> {
  const row = await writerRow(book, db);
  if (!row.public_visible) return fail(404, 'Yayınlanmış kitap bulunamadı.');
  if (actor) await assertDirectContactOpen(db, actor, row.author_id);
  const result = await db.query<{ average_rating: number; rating_count: number; rating: number | null }>(`SELECT
    coalesce(round(avg(rating)::numeric,1),0)::float8 AS average_rating,
    count(*)::int AS rating_count,
    max(rating) FILTER (WHERE user_id=$2) AS rating
    FROM reader_book_ratings WHERE book_id=$1
      AND ($3::text IS NULL OR ${directContactOpenSql('$3', 'user_id')})`, [book, actor, actor]);
  const summary = result.rows[0];
  return { bookId: book, averageRating: summary?.average_rating ?? 0, ratingCount: summary?.rating_count ?? 0, rating: summary?.rating ?? null };
}

export async function setReaderBookRating(db: Transaction, book: string, actor: string, rating: number): Promise<ReaderBookRating> {
  const row = await writerRow(book, db, true);
  if (!row.public_visible) return fail(404, 'Yayınlanmış kitap bulunamadı.');
  if (row.author_id === actor) return fail(403, 'Yazar kendi kitabına puan veremez.');
  await assertDirectContactOpen(db, actor, row.author_id);
  await db.query(`INSERT INTO reader_book_ratings(book_id,user_id,rating)
    VALUES($1,$2,$3) ON CONFLICT(book_id,user_id) DO UPDATE SET rating=excluded.rating,updated_at=now()`, [book, actor, rating]);
  return readerBookRating(book, actor, db);
}
