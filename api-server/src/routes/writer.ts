import { Router, type IRouter } from 'express';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { SaveWriterBookBody, PatchWriterBookBody, PatchWriterBookResponse, DeleteWriterBookBody, ChangeWriterPublicationBody, ChangeWriterPublicationResponse, CopyWriterBookBody, SaveAuthoredBookBody,
  SetAuthoredBookLikeBody, AddAuthoredBookCommentBody } from '@workspace/api-zod';
import { route, requirePerson, parse, uuid, fail, viewer, transaction } from '../lib/community';
import { authoredBook, authoredCards, copyWriterBook, deletedLibrarySummaries, librarySummaries, ownWriter, patchWriter, publishWriter, requirePublished, restoreWriter, saveWriter, writerRow } from '../lib/writer-service';
import { legacyDocument, writerBook } from '../lib/writer-document';
import { addComment, commentNode, commentScope } from '../lib/book-comments';
import { commentTree } from '../lib/book-comment-query';
import { socialNotify } from '../lib/social';
import { writerPopularityHistory } from '../lib/writer-achievements';
import { assertCanCommunicate } from '../lib/account-restrictions';
import {
  checkAndRecordUserTextViolation, communityChatModerationFailure,
  getCommunityChatTermViolationReplay, isCommunityChatModerationResult, moderationPayloadHash,
} from '../lib/community-chat-term-moderation';
import { createBookSharePreviewHtml, PUBLIC_WEB_ORIGIN } from '../lib/writer-publication-share';
import {
  CreateWriterSeriesBody, RequestWriterBookReviewBody, SetWriterBookSeriesBody,
  RecordWriterShareIntentBody, GetWriterShareRankingResponse, RequestWriterBookReviewResponse,
  GetWriterSeriesResponse, CreateWriterSeriesResponse, SetWriterBookSeriesResponse,
  RecordWriterShareIntentResponse, ImportWriterDocumentBody, ImportWriterDocumentResponse,
} from '@workspace/api-zod';
import {
  createWriterSeries, getWriterSeries, recordWriterShareIntent, requestWriterBookReview,
  getWriterShareRanking, setWriterBookSeries,
} from '../lib/writer-new-features';
import { importWriterDocument } from '../lib/writer-import';

const router: IRouter = Router();
router.get('/writer-series', route(async (req, res) => {
  res.json(GetWriterSeriesResponse.parse(await getWriterSeries((await requirePerson(req)).id)));
}));
router.post('/writer-series', route(async (req, res) => {
  const owner = await requirePerson(req), input = parse(CreateWriterSeriesBody, req.body);
  res.status(201).json(CreateWriterSeriesResponse.parse(await transaction(db => createWriterSeries(owner.id, input.title, db))));
}));
router.put('/writer-books/:id/series', route(async (req, res) => {
  const owner = await requirePerson(req), id = uuid(req.params.id), input = parse(SetWriterBookSeriesBody, req.body);
  res.json(SetWriterBookSeriesResponse.parse(await transaction(db => setWriterBookSeries(owner.id, id, input.seriesId, db))));
}));
router.post('/writer-books/:id/review', route(async (req, res) => {
  const owner = await requirePerson(req), id = uuid(req.params.id), input = parse(RequestWriterBookReviewBody, req.body);
  res.json(RequestWriterBookReviewResponse.parse(await transaction(db =>
    requestWriterBookReview(owner.id, id, input.copyrightAccepted, db))));
}));
router.post('/writer-books/:id/share-intents', route(async (req, res) => {
  const owner = await requirePerson(req), id = uuid(req.params.id), input = parse(RecordWriterShareIntentBody, req.body);
  res.json(RecordWriterShareIntentResponse.parse(await transaction(db => recordWriterShareIntent(owner.id, id, input, db))));
}));
router.get('/writer-share-ranking', route(async (req, res) => {
  res.json(GetWriterShareRankingResponse.parse(await getWriterShareRanking((await requirePerson(req)).id)));
}));
router.post('/writer-import', route(async (req, res) => {
  await requirePerson(req);
  const input = parse(ImportWriterDocumentBody, req.body);
  res.json(ImportWriterDocumentResponse.parse(await importWriterDocument(input)));
}));
router.get('/writer-books', route(async (req, res) => res.json(await librarySummaries((await requirePerson(req)).id))));
router.get('/writer-books/deleted', route(async (req, res) => res.json(await deletedLibrarySummaries((await requirePerson(req)).id))));
router.get('/writer-popularity-history', route(async (req, res) => {
  const owner = await requirePerson(req);
  res.json({ items: await writerPopularityHistory(owner.id) });
}));
router.get('/writer-books/:id', route(async (req, res) => res.json(writerBook(await ownWriter(uuid(req.params.id), (await requirePerson(req)).id)))));
router.post('/writer-books/:id/restore', route(async (req, res) => {
  const owner = await requirePerson(req), id = uuid(req.params.id);
  res.json(await transaction(db => restoreWriter(db, id, owner.id)));
}));
router.put('/writer-books/:id', route(async (req, res) => {
  const owner = await requirePerson(req), id = uuid(req.params.id), input = parse(SaveWriterBookBody, req.body);
  res.json(await transaction(db => saveWriter(db, id, owner.id, input)));
}));
router.post('/writer-books/:id/copy', route(async (req, res) => {
  const owner = await requirePerson(req), id = uuid(req.params.id), input = parse(CopyWriterBookBody, req.body);
  res.json(await transaction(db => copyWriterBook(db, id, owner.id, input.clientRequestId, input.sourcePlatform)));
}));
router.patch('/writer-books/:id', route(async (req, res) => {
  const owner = await requirePerson(req), id = uuid(req.params.id), input = parse(PatchWriterBookBody, req.body);
  res.json(PatchWriterBookResponse.parse(await transaction(db => patchWriter(db, id, owner.id, input))));
}));
router.post('/writer-books/:id/publication', route(async (req, res) => {
  const owner = await requirePerson(req), id = uuid(req.params.id), input = parse(ChangeWriterPublicationBody, req.body);
  res.json(ChangeWriterPublicationResponse.parse(await transaction(db => publishWriter(db, id, owner.id, input))));
}));
router.get('/share/books/:id', route(async (req, res) => {
  const id = uuid(req.params.id);
  const book = await authoredBook(id, null);
  const author = await pool.query<{ handle: string | null }>('SELECT handle FROM community_users WHERE id=$1', [book.author.id]);
  const authorHandle = author.rows[0]?.handle || book.author.nickname;
  const html = createBookSharePreviewHtml({
    id,
    title: book.title,
    description: book.description ?? '',
    authorHandle,
    coverUrl: book.coverUrl ?? book.cover ?? '',
    origin: PUBLIC_WEB_ORIGIN,
  });
  res.set({
    'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
    'X-Robots-Tag': 'noindex, nofollow',
  }).type('html').send(html);
}));
router.delete('/writer-books/:id', route(async (req, res) => {
  const owner = await requirePerson(req), id = uuid(req.params.id), input = parse(DeleteWriterBookBody, req.body);
  await transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`writer-book:${id}`]);
    const deleted = (await db.query<{ owner_id: string }>('SELECT owner_id FROM writer_book_deletions WHERE book_id=$1', [id])).rows[0];
    if (deleted) {
      if (deleted.owner_id !== owner.id) return fail(404, 'Kitap bulunamadı.');
      return;
    }
    const existing = (await db.query<{ author_id: string; book_type: string; writer_revision: number; deleted_at: Date | null }>(
      'SELECT author_id,book_type,writer_revision,deleted_at FROM authored_books WHERE id=$1 FOR UPDATE', [id],
    )).rows[0];
    if (existing && existing.author_id !== owner.id) return fail(404, 'Kitap bulunamadı.');
    if (existing && existing.book_type !== 'normal') return fail(404, 'Kitap bulunamadı.');
    if (existing?.deleted_at) {
      await db.query('INSERT INTO writer_book_deletions(book_id,owner_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [id, owner.id]);
      return;
    }
    if (existing && existing.writer_revision !== input.expectedRevision) return fail(409, 'Kitap başka bir cihazda değişti. Yeniden yükleyip silme işlemini doğrula.');
    await db.query('INSERT INTO writer_book_deletions(book_id,owner_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [id, owner.id]);
    if (existing) await db.query(`UPDATE authored_books SET deleted_at=now(),writer_revision=writer_revision+1,writer_updated_at=now()
      WHERE id=$1 AND author_id=$2 AND deleted_at IS NULL`, [id, owner.id]);
  });
  res.status(204).end();
}));
router.get('/authored-books', route(async (req, res) => {
  res.json(await authoredCards((await requirePerson(req)).id));
}));
// Backward compatibility for older clients. This saves privately and CANNOT publish.
router.post('/authored-books', route(async (req, res) => {
  const owner = await requirePerson(req), input = parse(SaveAuthoredBookBody, req.body);
  if (!input.title.trim() || input.title.length > 100 || input.localId.length > 200) return fail(400, 'Kitap adı yaz. En fazla 100 karakter kullan.');
  const id = await transaction(async db => {
    const prior = await db.query<{ id: string }>('SELECT id FROM authored_books WHERE author_id=$1 AND local_id=$2', [owner.id, input.localId]);
    const bookId = prior.rows[0]?.id ?? randomUUID();
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`writer-book:${bookId}`]);
    if (!prior.rowCount) await db.query(`INSERT INTO authored_books(id,author_id,local_id,title,body,created_at) VALUES($1,$2,$3,'','',now()) ON CONFLICT DO NOTHING`,
      [bookId, owner.id, input.localId]);
    const row = await ownWriter(bookId, owner.id, db, true);
    if (row.writer_data) return fail(409, 'Bu kitabı bölümlü Kitap Yaz editöründen düzenle. Mevcut sürümün korunuyor.');
    const document = legacyDocument({ ...row, title: input.title, body: input.body });
    await saveWriter(db, bookId, owner.id, { document, expectedRevision: row.writer_revision, saveId: randomUUID(), localId: input.localId });
    return bookId;
  });
  res.json(await authoredBook(id, owner.id));
}));
router.get('/authored-books/:id', route(async (req, res) => {
  const id = uuid(req.params.id), who = viewer(req);
  const book = await authoredBook(id, who);
  if (who && !book.canEdit) {
    const reader = await requirePerson(req);
    await pool.query(`INSERT INTO book_reads(book_id,reader_id) VALUES($1,$2) ON CONFLICT DO NOTHING`, [id, reader.id]);
    res.json(await authoredBook(id, who)); return;
  }
  res.json(book);
}));
router.get('/published-books', route(async (req, res) => {
  // Feed cards never expose unpublished changes, even to the author.
  res.json(await authoredCards(null));
}));
router.put('/authored-books/:id/like', route(async (req, res) => {
  const owner = await requirePerson(req), id = uuid(req.params.id), input = parse(SetAuthoredBookLikeBody, req.body);
  await transaction(async db => {
    const book = await writerRow(id, db, true); await requirePublished(id, db);
    if (input.liked) {
      const inserted = await db.query('INSERT INTO writer_likes(book_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING book_id', [id, owner.id]);
      if (inserted.rowCount) await socialNotify(db, book.author_id, owner.id, 'book_like', `book_like:${id}:${owner.id}`, null, id);
    }
    else await db.query('DELETE FROM writer_likes WHERE book_id=$1 AND user_id=$2', [id, owner.id]);
  });
  res.json(await authoredBook(id, owner.id));
}));
router.get('/authored-books/:id/comments', route(async (req, res) => {
  const scope = await commentScope(uuid(req.params.id), pool, false, viewer(req));
  const rows = await pool.query<{ id: string }>(`WITH RECURSIVE ${commentTree()}
    SELECT n.id FROM visible_comment_nodes n JOIN writer_comments c ON c.id=n.id
    ORDER BY n.created_at DESC,n.id DESC LIMIT 100`, [scope.id, scope.chapters]);
  res.json(await Promise.all(rows.rows.map(row => commentNode(row.id, viewer(req), pool, scope))));
}));
router.post('/authored-books/:id/comments', route(async (req, res) => {
  const person = await requirePerson(req), id = uuid(req.params.id), input = parse(AddAuthoredBookCommentBody, req.body);
  const result = await transaction(async db => {
    const targetId = `${id}:${input.chapterId ?? ''}:${input.paragraphId ?? ''}:${input.parentId ?? ''}`;
    const payloadHash = moderationPayloadHash('book_comment', targetId, input.body);
    const replay = await getCommunityChatTermViolationReplay(db, person.id, input.clientId, payloadHash);
    if (replay) return replay;
    await assertCanCommunicate(db, person.id);
    const moderation = await checkAndRecordUserTextViolation(db, person.id, input, {
      source: 'book_comment', targetId, payloadHash,
    });
    if (moderation) return moderation;
    return addComment(db, id, person.id, input);
  });
  if (isCommunityChatModerationResult(result)) return communityChatModerationFailure(result);
  res.json(result);
}));
export default router;
