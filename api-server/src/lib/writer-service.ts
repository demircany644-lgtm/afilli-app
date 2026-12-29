import { pool } from '@workspace/db';
import type { AuthoredBook, DeletedWriterSummary, WriterDocument, WriterSaveInput, WriterDeltaInput, WriterSaveAck, WriterPublicationInput, WriterSummary } from '@workspace/api-zod';
import { createHash, randomUUID } from 'node:crypto';
import { fail, type Transaction } from './community';
import { publicBook } from './book-access';
import { commentTree, publicCommentCount } from './book-comment-query';
import { writerBadgesSql } from './writer-achievements';
import { purchasedWriterBadgesSql } from './wallet-queries';
import { hasVerifiedWebIbanPremiumMembership, premiumNameAvailabilitySql } from './premium-features';
import { staffIdentitySql } from './staff-styling';
import { notifyAdminPublication } from './admin-publication-notifications';
import { notifyBookRecommendations } from './book-recommendation-events';
import { audioIds, coverUrl, deltaMediaIds, legacyDocument, mediaIds, normalizeDocument, plain, validateBookDocument, validatePublication, writerBook, writerMediaIds, type WriterRow } from './writer-document';
import { writerObject } from './bulletin-storage';
import { checkAndRecordProhibitedImage, prohibitedImageFailure } from './prohibited-images';
import { isFirstPublicRelease } from './writer-publication-share';
import { WRITER_BOOK_RETENTION_DAYS } from './writer-book-retention';

type Db = Transaction | typeof pool;
export async function writerRow(id: string, db: Db = pool, lock = false): Promise<WriterRow> {
  const result = await db.query<WriterRow>(`SELECT b.*,${publicBook()} AS public_visible,
      (b.writer_data IS NULL AND EXISTS(SELECT 1 FROM bulletins WHERE book_id=b.id)) AS legacy_public,
      coalesce(review.status,'not_requested') AS review_status,review.revision AS review_revision,review.note AS review_note,
      series.id AS series_id,series.title AS series_title
    FROM authored_books b
    LEFT JOIN LATERAL (SELECT r.status,r.revision,r.note FROM writer_book_reviews r
      WHERE r.book_id=b.id ORDER BY r.requested_at DESC,r.id DESC LIMIT 1) review ON true
    LEFT JOIN writer_book_series_books series_book ON series_book.book_id=b.id
    LEFT JOIN writer_book_series series ON series.id=series_book.series_id
     WHERE b.id=$1 AND b.book_type='normal' AND b.deleted_at IS NULL ${lock ? 'FOR UPDATE OF b' : ''}`, [id]);
  return result.rows[0] ?? fail(404, 'Kitap bulunamadı.');
}
export async function ownWriter(id: string, owner: string, db: Db = pool, lock = false) {
  const row = await writerRow(id, db, lock);
  if (row.author_id !== owner) return fail(404, 'Taslak bulunamadı.');
  return row;
}
export function isPublished(row: WriterRow) { return row.publication === 'published' || row.legacy_public; }
export async function syncMediaRefs(db: Transaction, bookId: string, owner: string, version: 'draft' | 'published' | 'supporter', doc: WriterDocument) {
  const ids = writerMediaIds(doc), imageIds = new Set(mediaIds(doc)), audioIdsSet = new Set(audioIds(doc));
  if (ids.length) {
    const result = await db.query<{ id: string; content_type: string }>('SELECT id,content_type FROM writer_uploads WHERE owner_id=$1 AND ready AND deleting_at IS NULL AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE', [owner, ids]);
    if (result.rowCount !== ids.length) return fail(403, 'Görsel yüklemesi tamamlanmadı veya bu görsel sana ait değil.');
    const alreadyReferenced = await db.query<{ media_id: string }>(
      'SELECT media_id FROM writer_media_refs WHERE book_id=$1 AND version=$2 AND media_id=ANY($3::uuid[])', [bookId, version, ids],
    );
    const existing = new Set(alreadyReferenced.rows.map(row => row.media_id));
    for (const id of ids) {
      if (existing.has(id)) continue;
      const contentType = result.rows.find(row => row.id === id)?.content_type;
      if (imageIds.has(id) && contentType?.startsWith('image/')) {
        const [image] = await writerObject(`${id}/image`).download();
        const hit = await checkAndRecordProhibitedImage(owner, 'book', image);
        if (hit) prohibitedImageFailure(hit.id);
      } else if (!audioIdsSet.has(id) || !contentType?.startsWith('audio/')) {
        return fail(400, 'Dosya türü bu bölüm alanıyla eşleşmiyor.');
      }
    }
    await db.query('UPDATE writer_uploads SET orphaned_at=NULL WHERE id=ANY($1::uuid[]) AND orphaned_at IS NOT NULL', [ids]);
  }
  await db.query('DELETE FROM writer_media_refs WHERE book_id=$1 AND version=$2', [bookId, version]);
  if (ids.length) await db.query(`INSERT INTO writer_media_refs(media_id,book_id,version) SELECT unnest($1::uuid[]),$2,$3`, [ids, bookId, version]);
}
/** Existing refs protect untouched chapters. Only inspect the full document when
 * a removed image might still be used by an unchanged chapter or the cover. */
async function syncDeltaMediaRefs(db: Transaction, row: WriterRow, owner: string, document: WriterDocument, delta: WriterDeltaInput) {
  const { next: nextIds, removed } = deltaMediaIds(row.writer_data!, document, delta.upserts.map(ch => ch.id), delta.deletedChapterIds);
  // Same upload-row locks and checks as full saves, before modifying any refs.
  if (nextIds.length) {
    const uploads = await db.query<{ id: string; content_type: string }>('SELECT id,content_type FROM writer_uploads WHERE owner_id=$1 AND ready AND deleting_at IS NULL AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE', [owner, nextIds]);
    if (uploads.rowCount !== nextIds.length) return fail(403, 'Görsel yüklemesi tamamlanmadı veya bu görsel sana ait değil.');
    const alreadyReferenced = await db.query<{ media_id: string }>(
      `SELECT media_id FROM writer_media_refs WHERE book_id=$1 AND version='draft' AND media_id=ANY($2::uuid[])`,
      [row.id, nextIds],
    );
    const existing = new Set(alreadyReferenced.rows.map(item => item.media_id));
    for (const mediaId of nextIds) {
      if (existing.has(mediaId)) continue;
      const contentType = uploads.rows.find(item => item.id === mediaId)?.content_type;
      if (mediaIds(document).includes(mediaId) && contentType?.startsWith('image/')) {
        const [image] = await writerObject(`${mediaId}/image`).download();
        const hit = await checkAndRecordProhibitedImage(owner, 'book', image);
        if (hit) prohibitedImageFailure(hit.id);
      } else if (!audioIds(document).includes(mediaId) || !contentType?.startsWith('audio/')) {
        return fail(400, 'Dosya türü bu bölüm alanıyla eşleşmiyor.');
      }
    }
    await db.query('UPDATE writer_uploads SET orphaned_at=NULL WHERE id=ANY($1::uuid[]) AND orphaned_at IS NOT NULL', [nextIds]);
  }
  if (removed.length) await db.query('DELETE FROM writer_media_refs WHERE book_id=$1 AND version=$2 AND media_id=ANY($3::uuid[])', [row.id, 'draft', removed]);
  if (nextIds.length) await db.query(`INSERT INTO writer_media_refs(media_id,book_id,version)
    SELECT unnest($1::uuid[]),$2,'draft' ON CONFLICT DO NOTHING`, [nextIds, row.id]);
}
export async function saveWriter(db: Transaction, id: string, owner: string, input: WriterSaveInput) {
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`writer-book:${id}`]);
  const deleted = (await db.query<{ owner_id: string }>('SELECT owner_id FROM writer_book_deletions WHERE book_id=$1', [id])).rows[0];
  if (deleted) return fail(deleted.owner_id === owner ? 410 : 404, 'Bu kitap sunucuda silinmiş. Cihazındaki metni yeni bir taslağa kopyalayabilirsin.');
  const document = normalizeDocument(input.document);
  if (input.expectedRevision === 0 && !document.title.trim()
    && !document.description.trim() && !document.chapters.some(chapter => plain(chapter.html).trim())) {
    return fail(422, 'Sunucu taslağı için kitap adı veya bölüm metni ekle.');
  }
  const hash = createHash('sha256').update(JSON.stringify([input.expectedRevision, document])).digest('hex');
  if (input.expectedRevision === 0) {
    await db.query(`INSERT INTO authored_books(id,author_id,local_id,title,body,created_at,source_platform)
      VALUES($1,$2,$3,'','',now(),$4) ON CONFLICT DO NOTHING`, [id, owner, input.localId ?? id, input.sourcePlatform ?? null]);
  }
  const row = await ownWriter(id, owner, db, true);
  if (row.last_save_id === input.saveId) {
    if (row.last_save_hash !== hash) return fail(409, 'Bu kayıt kimliği başka içerikle kullanılmış. Yerel sürümünü koruyup yeniden dene.');
    return writerBook(row);
  }
  if (row.writer_revision !== input.expectedRevision) return fail(409, 'Başka bir cihazda değişiklik var. Yerel metnin korunuyor; sürümleri karşılaştır.');
  return persistWriter(db, row, owner, document, input.saveId, hash);
}

/** Copies only the owner's manuscript and owned media refs; all interaction tables remain attached to the source ID. */
export async function copyWriterBook(db: Transaction, sourceId: string, owner: string, clientRequestId: string, sourcePlatform?: 'web' | 'app') {
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`writer-book:${sourceId}`]);
  const source = await ownWriter(sourceId, owner, db, true);
  const previous = await db.query<{ copy_book_id: string | null }>(
    `SELECT copy_book_id FROM writer_book_copies
     WHERE owner_id=$1 AND source_book_id=$2 AND client_request_id=$3 FOR UPDATE`,
    [owner, sourceId, clientRequestId]);
  if (previous.rows[0]) {
    if (!previous.rows[0].copy_book_id) return fail(410, 'Bu kopya daha önce oluşturulup silinmiş; kaynak kitap değişmedi.');
    return writerBook(await writerRow(previous.rows[0].copy_book_id, db, true));
  }

  const original = source.writer_data ?? source.published_data ?? legacyDocument(source);
  const document = normalizeDocument({
    ...structuredClone(original),
    chapters: original.chapters.map(chapter => ({ ...chapter, id: randomUUID(), status: 'draft' as const })),
  });
  const id = randomUUID();
  const display = {
    title: document.title,
    body: document.chapters.map(chapter => plain(chapter.html)).join('\n\n'),
    cover: coverUrl(document.cover),
    genre: document.genres.join(' · ') || null,
  };
  await db.query(`INSERT INTO authored_books(
    id,author_id,local_id,title,body,cover,genre,writer_data,published_data,writer_revision,publication,created_at,writer_updated_at,source_platform
  ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,NULL,1,'draft',now(),now(),$9)`,
  [id, owner, id, display.title, display.body, display.cover, display.genre, document, sourcePlatform ?? null]);
  await syncMediaRefs(db, id, owner, 'draft', document);
  await db.query(`INSERT INTO writer_book_copies(owner_id,source_book_id,client_request_id,copy_book_id)
    VALUES($1,$2,$3,$4)`, [owner, sourceId, clientRequestId, id]);
  return writerBook(await writerRow(id, db, true));
}

/** The patch identity is hashed independently of the current document, so lost-response
 * retries can be acknowledged BEFORE attempting to merge against the now-newer revision. */
export async function patchWriter(db: Transaction, id: string, owner: string, input: WriterDeltaInput): Promise<WriterSaveAck> {
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`writer-book:${id}`]);
  const deleted = (await db.query<{ owner_id: string }>('SELECT owner_id FROM writer_book_deletions WHERE book_id=$1', [id])).rows[0];
  if (deleted) return fail(deleted.owner_id === owner ? 410 : 404, 'Bu kitap sunucuda silinmiş.');
  const row = await ownWriter(id, owner, db, true);
  const hash = createHash('sha256').update(JSON.stringify(['chapter-delta-v1', input.expectedRevision,
    input.metadata ?? null, input.upserts, input.deletedChapterIds, input.chapterOrder ?? null])).digest('hex');
  const ack = (saved: WriterRow): WriterSaveAck => ({ id, saveId: input.saveId, revision: saved.writer_revision,
    updatedAt: saved.writer_updated_at?.toISOString() ?? null });
  if (row.last_save_id === input.saveId) {
    if (row.last_save_hash !== hash) return fail(409, 'Bu kayıt kimliği başka içerikle kullanılmış.');
    return ack(row);
  }
  if (row.writer_revision !== input.expectedRevision) return fail(409, 'Başka bir cihazda değişiklik var. Yerel metnin korunuyor; sürümleri karşılaştır.');
  const base = row.writer_data ?? legacyDocument(row);
  const baseIds = new Set(base.chapters.map(ch => ch.id));
  const removed = new Set(input.deletedChapterIds);
  const upsertIds = new Set(input.upserts.map(c => c.id));
  if (upsertIds.size !== input.upserts.length || removed.size !== input.deletedChapterIds.length
    || input.upserts.some(c => removed.has(c.id)) || input.deletedChapterIds.some(id => !baseIds.has(id))) {
    return fail(400, 'Bölüm değişiklikleri tutarsız.');
  }
  const structural = removed.size > 0 || input.upserts.some(c => !baseIds.has(c.id));
  if (structural && input.chapterOrder === undefined) return fail(400, 'Bölüm eklerken veya silerken son sıralamayı gönder.');
  // Only changed HTML is sanitized again. Existing chapters already passed validation.
  const normalized = normalizeDocument({ ...base, ...input.metadata, chapters: input.upserts });
  const chapters = new Map(base.chapters.filter(c => !removed.has(c.id)).map(c => [c.id, c]));
  normalized.chapters.forEach(c => chapters.set(c.id, c));
  const order = input.chapterOrder ?? base.chapters.map(c => c.id);
  if (order.length !== chapters.size || new Set(order).size !== order.length || order.some(id => !chapters.has(id))) {
    return fail(400, 'Bölüm sıralaması kitaptaki her bölümü tam bir kez içermeli.');
  }
  const document: WriterDocument = { ...normalized, chapters: order.map(id => chapters.get(id)!) };
  const saved = await persistWriter(db, row, owner, document, input.saveId, hash, input);
  return { id, saveId: input.saveId, revision: saved.revision, updatedAt: saved.updatedAt };
}

/** Full and delta saves share publication, media authorization and atomic revision semantics. */
async function persistWriter(db: Transaction, row: WriterRow, owner: string, document: WriterDocument, saveId: string, hash: string, delta?: WriterDeltaInput) {
  const id = row.id;
  const published = isPublished(row);
  const snapshot = row.published_data ?? (published ? legacyDocument(row) : null);
  if (delta && row.writer_data) await syncDeltaMediaRefs(db, row, owner, document, delta);
  else await syncMediaRefs(db, id, owner, 'draft', document);
  if (snapshot && row.writer_data === null) await syncMediaRefs(db, id, owner, 'published', snapshot);
  const params: unknown[] = [id, saveId, hash];
  const bind = (value: unknown) => { params.push(value); return `$${params.length}`; };
  let draftSql: string;
  // jsonb_set still rewrites the draft's TOAST value, but avoids transferring the
  // entire book to PostgreSQL. Bound nesting for bulk/structural edits.
  if (delta && row.writer_data && !delta.chapterOrder && !delta.deletedChapterIds.length
    && delta.upserts.length <= 8 && delta.upserts.every(ch => row.writer_data!.chapters.some(old => old.id === ch.id))) {
    draftSql = 'writer_data';
    for (const chapter of delta.upserts) {
      const index = row.writer_data.chapters.findIndex(ch => ch.id === chapter.id);
      draftSql = `jsonb_set(${draftSql},${bind(['chapters', String(index)])}::text[],${bind(document.chapters[index])}::jsonb)`;
    }
    if (delta.metadata) {
      const { chapters: _chapters, ...metadata } = document;
      draftSql = `(${draftSql} || ${bind(metadata)}::jsonb)`;
    }
  } else draftSql = bind(document);
  const assignments = [`writer_data=${draftSql}`, 'writer_revision=writer_revision+1',
    'writer_updated_at=now()', 'last_save_id=$2', 'last_save_hash=$3'];
  // A release is immutable during autosave. Even an equal JSONB parameter would
  // create new TOAST/WAL data; leave the columns out of UPDATE altogether.
  if (row.writer_data === null) {
    assignments.push(`published_data=${bind(snapshot)}`, `publication=${bind(published ? 'published' : 'draft')}`);
  }
  if (!published || !snapshot) {
    // Draft readers already derive body from writer_data. The legacy body is
    // only authoritative before migration, or as the last released projection.
    const display = { title: document.title, cover: coverUrl(document.cover), genre: document.genres.join(' · ') || null };
    for (const key of ['title', 'cover', 'genre'] as const) {
      if (display[key] !== row[key]) assignments.push(`${key}=${bind(display[key])}`);
    }
  }
  const result = await db.query<Pick<WriterRow, 'writer_revision' | 'writer_updated_at'>>(`UPDATE authored_books SET ${assignments.join(',')}
    WHERE id=$1 RETURNING writer_revision,writer_updated_at`, params);
  // The normalized draft is already in memory; do not SELECT and parse both
  // multi-megabyte documents again just to return a revision acknowledgement.
  return writerBook({ ...row, ...result.rows[0], writer_data: document, publication: published ? 'published' : 'draft' });
}
export async function librarySummaries(owner: string): Promise<WriterSummary[]> {
  const rows = await pool.query<Omit<WriterSummary, 'coverUrl' | 'updatedAt'> & { cover_ref: string | null; saved_at: Date | null }>(`SELECT
    b.id,b.local_id AS "localId",CASE WHEN b.writer_data IS NULL THEN b.title ELSE b.writer_data->>'title' END AS title,
    CASE WHEN b.writer_data IS NULL THEN b.cover ELSE b.writer_data->>'cover' END AS cover_ref,
    CASE WHEN b.publication='published' OR (b.writer_data IS NULL AND EXISTS(
      SELECT 1 FROM bulletins legacy_share WHERE legacy_share.book_id=b.id AND NOT legacy_share.moderation_hidden
    )) THEN 'published' ELSE 'draft' END AS publication,
    CASE WHEN b.writer_data IS NULL THEN greatest(1,ceil(length(b.body)::numeric/50000))::int ELSE jsonb_array_length(b.writer_data->'chapters') END AS "chapterCount",
    (SELECT count(*)::int FROM book_reads r WHERE r.book_id=b.id) AS "readCount",
    (SELECT count(*)::int FROM writer_likes l WHERE l.book_id=b.id) AS "likeCount",
    b.writer_revision AS revision,b.writer_updated_at AS saved_at,b.source_platform AS "sourcePlatform",
    coalesce(review.status,'not_requested') AS "reviewStatus",review.revision AS "reviewRevision",review.note AS "reviewNote",
    series.id AS "seriesId",series.title AS "seriesTitle"
    FROM authored_books b
    LEFT JOIN LATERAL (SELECT r.status,r.revision,r.note FROM writer_book_reviews r
      WHERE r.book_id=b.id ORDER BY r.requested_at DESC,r.id DESC LIMIT 1) review ON true
    LEFT JOIN writer_book_series_books series_book ON series_book.book_id=b.id
    LEFT JOIN writer_book_series series ON series.id=series_book.series_id
     WHERE b.author_id=$1 AND b.book_type='normal' AND b.deleted_at IS NULL
     ORDER BY b.writer_updated_at DESC NULLS LAST,b.id DESC`, [owner]);
  return rows.rows.map(({ cover_ref, saved_at, ...row }) => ({ ...row, coverUrl: coverUrl(cover_ref), updatedAt: saved_at?.toISOString() ?? null }));
}
export async function deletedLibrarySummaries(owner: string): Promise<DeletedWriterSummary[]> {
  type DeletedRow = Omit<DeletedWriterSummary, 'coverUrl' | 'updatedAt' | 'deletedAt'> & {
    cover_ref: string | null; saved_at: Date | null; deletedAt: Date | string;
  };
  const rows = await pool.query<DeletedRow>(`SELECT b.id,b.local_id AS "localId",
    CASE WHEN b.writer_data IS NULL THEN b.title ELSE b.writer_data->>'title' END AS title,
    CASE WHEN b.writer_data IS NULL THEN b.cover ELSE b.writer_data->>'cover' END AS cover_ref,
    CASE WHEN b.publication='published' OR (b.writer_data IS NULL AND EXISTS(
      SELECT 1 FROM bulletins legacy_share WHERE legacy_share.book_id=b.id AND NOT legacy_share.moderation_hidden
    )) THEN 'published' ELSE 'draft' END AS publication,
    CASE WHEN b.writer_data IS NULL THEN greatest(1,ceil(length(b.body)::numeric/50000))::int ELSE jsonb_array_length(b.writer_data->'chapters') END AS "chapterCount",
    (SELECT count(*)::int FROM book_reads r WHERE r.book_id=b.id) AS "readCount",
    (SELECT count(*)::int FROM writer_likes l WHERE l.book_id=b.id) AS "likeCount",
    b.writer_revision AS revision,b.writer_updated_at AS saved_at,b.source_platform AS "sourcePlatform",
    coalesce(review.status,'not_requested') AS "reviewStatus",review.revision AS "reviewRevision",review.note AS "reviewNote",
    series.id AS "seriesId",series.title AS "seriesTitle",b.deleted_at AS "deletedAt"
    FROM authored_books b JOIN writer_book_deletions d ON d.book_id=b.id AND d.owner_id=b.author_id
    LEFT JOIN LATERAL (SELECT r.status,r.revision,r.note FROM writer_book_reviews r
      WHERE r.book_id=b.id ORDER BY r.requested_at DESC,r.id DESC LIMIT 1) review ON true
    LEFT JOIN writer_book_series_books series_book ON series_book.book_id=b.id
    LEFT JOIN writer_book_series series ON series.id=series_book.series_id
     WHERE b.author_id=$1 AND b.book_type='normal' AND b.deleted_at IS NOT NULL
      AND d.deleted_at > now()-($2::int * interval '1 day')
    ORDER BY b.deleted_at DESC,b.id DESC`, [owner, WRITER_BOOK_RETENTION_DAYS]);
  return rows.rows.map(({ cover_ref, saved_at, ...row }) => ({
    ...row, coverUrl: coverUrl(cover_ref), updatedAt: saved_at?.toISOString() ?? null,
    deletedAt: row.deletedAt instanceof Date ? row.deletedAt.toISOString() : new Date(row.deletedAt).toISOString(),
  }));
}
export async function restoreWriter(db: Transaction, id: string, owner: string) {
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`writer-book:${id}`]);
  const row = (await db.query<{ author_id: string; book_type: string; deleted_at: Date | null }>(
    'SELECT author_id,book_type,deleted_at FROM authored_books WHERE id=$1 FOR UPDATE', [id],
  )).rows[0];
  const tombstone = (await db.query<{ owner_id: string; expired: boolean }>(`
    SELECT owner_id,deleted_at <= now()-($2::int * interval '1 day') AS expired
    FROM writer_book_deletions WHERE book_id=$1 FOR UPDATE
  `, [id, WRITER_BOOK_RETENTION_DAYS],
  )).rows[0];
  if (!tombstone || tombstone.owner_id !== owner) return fail(404, 'Silinen kitap bulunamadı.');
  if (tombstone.expired) return fail(410, '2 günlük geri yükleme süresi doldu; kitap kalıcı olarak silindi.');
  if (!row || row.author_id !== owner || row.book_type !== 'normal' || !row.deleted_at) return fail(404, 'Silinen kitap bulunamadı.');
  await db.query(`UPDATE authored_books SET deleted_at=NULL,writer_revision=writer_revision+1,writer_updated_at=now() WHERE id=$1`, [id]);
  await db.query('DELETE FROM writer_book_deletions WHERE book_id=$1 AND owner_id=$2', [id, owner]);
  return writerBook(await writerRow(id, db, true));
}
export async function authoredCards(owner: string | null): Promise<AuthoredBook[]> {
  // Project scalar metadata in SQL: a feed must never transfer entire manuscripts.
  const identity = staffIdentitySql('u.id', '$1');
  const rows = await pool.query<AuthoredBook>(`SELECT b.id,
    b.title AS title,
    '' AS body,json_build_object('id',u.id,'nickname',u.nickname,'avatar',u.avatar,
      'staff',${identity.staff},'usernameColor',${identity.usernameColor},'isGuest',${identity.isGuest},'staffStyle',${identity.staffStyle},
      'writerBadges',${writerBadgesSql('u.id')},
      'purchasedWriterBadges',${purchasedWriterBadgesSql('u.id')},
      'premiumNameColor',(SELECT p.username_color FROM premium_style_preferences p WHERE p.user_id=u.id
        AND ${premiumNameAvailabilitySql('u.id', 'username_color')} LIMIT 1),
      'premiumNameEffect',(SELECT p.username_effect FROM premium_style_preferences p WHERE p.user_id=u.id
        AND ${premiumNameAvailabilitySql('u.id', 'username_effect')} LIMIT 1)) AS author,
    b.cover AS "coverUrl",(${publicBook()}) AS published,
    coalesce((CASE WHEN ${publicBook()} THEN b.published_data ELSE b.writer_data END)->>'cover',b.cover) AS cover,
    coalesce((CASE WHEN ${publicBook()} THEN b.published_data ELSE b.writer_data END)->>'description','') AS description,
    coalesce((CASE WHEN ${publicBook()} THEN b.published_data ELSE b.writer_data END)->'genres','[]'::jsonb) AS genres,
    coalesce((CASE WHEN ${publicBook()} THEN b.published_data ELSE b.writer_data END)->>'ageRating','all') AS "ageRating",
    coalesce((CASE WHEN ${publicBook()} THEN b.published_data ELSE b.writer_data END)->>'language','Türkçe') AS language,
    coalesce((CASE WHEN ${publicBook()} THEN b.published_data ELSE b.writer_data END)->>'completion','ongoing') AS completion,
    b.published_at AS "publishedAt",'[]'::json AS chapters,(b.author_id=$1) IS TRUE AS "canEdit",
    (SELECT count(*)::int FROM book_reads WHERE book_id=b.id) AS "readCount",
    (SELECT count(*)::int FROM writer_likes WHERE book_id=b.id) AS "likeCount",
    ${publicCommentCount()} AS "commentCount",
    EXISTS(SELECT 1 FROM writer_likes WHERE book_id=b.id AND user_id=$1) AS liked
    FROM authored_books b JOIN community_users u ON u.id=b.author_id
      WHERE b.book_type='normal'
        AND CASE WHEN $1::text IS NULL THEN ${publicBook()} ELSE b.author_id=$1 AND b.deleted_at IS NULL END
    ORDER BY b.published_at DESC NULLS LAST,b.writer_updated_at DESC NULLS LAST,b.id DESC
    LIMIT CASE WHEN $1::text IS NULL THEN 100 ELSE NULL END`, [owner]);
  return rows.rows.map(row => ({ ...row, coverUrl: coverUrl(row.cover) }));
}
async function notifyReaders(db: Transaction, row: WriterRow, before: WriterDocument | null, after: WriterDocument) {
  // A durable chapter ledger prevents an unpublish/re-publish or retry from
  // looking like a new chapter, even after notification read/subscription changes.
  for (const chapter of before?.chapters ?? []) await db.query(
    'INSERT INTO notified_book_chapters(book_id,chapter_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [row.id, chapter.id]);
  for (const chapter of after.chapters) {
    const fresh = await db.query(`INSERT INTO notified_book_chapters(book_id,chapter_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING chapter_id`,
      [row.id, chapter.id]);
    if (!fresh.rowCount || row.moderation_hidden) continue;
    await db.query(`INSERT INTO social_notifications(recipient_id,actor_id,kind,event_key,book_id,chapter_id)
      SELECT readers.reader_id,$2,'chapter',$3,$1,$4
      FROM (
        SELECT user_id AS reader_id FROM book_subscriptions WHERE book_id=$1
        UNION
        SELECT reader_id FROM book_reads WHERE book_id=$1
      ) readers
      WHERE readers.reader_id<>$2
      AND EXISTS(SELECT 1 FROM authored_books WHERE id=$1 AND admin_removed_at IS NULL
        AND (removal_scheduled_at IS NULL OR removal_scheduled_at>clock_timestamp()))
      ON CONFLICT(recipient_id,event_key) DO NOTHING`, [row.id, row.author_id, `chapter:${row.id}:${chapter.id}`, chapter.id]);
  }
}
async function notifyBookFollowers(db: Transaction, row: WriterRow) {
  if (row.moderation_hidden) return;
  await db.query(`INSERT INTO social_notifications(recipient_id,actor_id,kind,event_key,book_id)
    SELECT f.follower_id,$2,'book_published',$3,$1
    FROM profile_follows f
    WHERE f.followed_id=$2 AND f.follower_id<>$2
    ON CONFLICT(recipient_id,event_key) DO NOTHING`,
  [row.id, row.author_id, `book-published:${row.id}`]);
}
export async function publishWriter(db: Transaction, id: string, owner: string, input: WriterPublicationInput) {
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`writer-book:${id}`]);
  const row = await ownWriter(id, owner, db, true);
  if (row.writer_revision !== input.expectedRevision) return fail(409, 'Başka bir cihazda değişiklik var. Önce sürümleri karşılaştır.');
  const document = structuredClone(row.writer_data ?? legacyDocument(row));
  const before = row.published_data ?? (row.legacy_public ? legacyDocument(row) : null);
  let snapshot = before ? structuredClone(before) : null;
  let supporterSnapshot = row.supporter_data ? structuredClone(row.supporter_data) : null;
  const previouslyPublished = isPublished(row);
  let published = previouslyPublished;
  if (input.action === 'publish') {
    const chosen = document.chapters.filter(ch => ch.status === 'published');
    const hasSupporterChapters = document.chapters.some(ch => ch.status === 'supporter');
    const selected = chosen.length || hasSupporterChapters ? chosen : document.chapters;
    snapshot = { ...document, chapters: selected.map(ch => ({ ...ch, status: 'published' })) };
    validatePublication(snapshot);
    document.chapters.forEach(ch => { if (snapshot!.chapters.some(pub => pub.id === ch.id)) ch.status = 'published'; });
    const supporterChapters = document.chapters.filter(ch => ch.status === 'supporter');
    supporterSnapshot = document.supporterMode && supporterChapters.length
      ? { ...document, chapters: supporterChapters.map(ch => ({ ...ch, status: 'supporter' })) }
      : null;
    published = true;
  } else if (input.action === 'unpublish') {
    published = false;
  } else {
    const chapter = document.chapters.find(ch => ch.id === input.chapterId);
    if (!chapter) return fail(404, 'Bölüm bulunamadı.');
    if (input.action === 'supporterChapter' && (!previouslyPublished || !document.supporterMode)) {
      return fail(409, 'Destekçi bölümü için kitabı yayınla ve destekçi modunu aç.');
    }
    chapter.status = input.action === 'publishChapter' ? 'published'
      : input.action === 'supporterChapter' ? 'supporter' : 'draft';
    if (input.action === 'publishChapter') {
      validatePublication({ ...document, chapters: [chapter] });
      if (!previouslyPublished) {
        snapshot = { ...document, chapters: [{ ...chapter, status: 'published' }] };
        published = true;
      }
    }
    if (published && snapshot) {
      if (chapter.status === 'published') {
        const publishedIds = new Set([...snapshot.chapters.map(ch => ch.id), chapter.id]);
        snapshot = { ...snapshot, chapters: document.chapters.filter(ch => publishedIds.has(ch.id)).map(ch => {
          const saved = snapshot!.chapters.find(old => old.id === ch.id);
          return ch.id === chapter.id ? { ...chapter, status: 'published' as const } : saved!;
        }) };
        // Chapter publication does not implicitly publish edited book metadata.
      } else snapshot.chapters = snapshot.chapters.filter(ch => ch.id !== chapter.id);
      if (!snapshot.chapters.length) return fail(409, 'Kitabı herkese açık tutmak için en az bir bölümü herkese açık bırak.');
    }
    if (published) {
      const supporterChapters = document.chapters.filter(ch => ch.status === 'supporter');
      supporterSnapshot = supporterChapters.length && document.supporterMode
        ? { ...(row.published_data ?? document), supporterMode: true,
          chapters: supporterChapters.map(ch => ({ ...ch, status: 'supporter' })) }
        : null;
    }
  }
  await syncMediaRefs(db, id, owner, 'draft', document);
  if (published && snapshot) validatePublication(snapshot);
  if (snapshot) await syncMediaRefs(db, id, owner, 'published', snapshot);
  await syncMediaRefs(db, id, owner, 'supporter', supporterSnapshot ?? { ...document, cover: null, chapters: [] });
  if (published && snapshot) await notifyReaders(db, row, before, snapshot);
  if (published && !previouslyPublished) await notifyBookFollowers(db, row);
  const display = published && snapshot ? snapshot : document;
  await db.query(`UPDATE authored_books SET writer_data=$2,published_data=$3,supporter_data=$4,publication=$5,writer_revision=writer_revision+1,
    title=$6,body=$7,cover=$8,genre=$9,
    publication_first_at=CASE WHEN $5='published' THEN coalesce(publication_first_at,published_at,now()) ELSE coalesce(publication_first_at,published_at) END,
    publication_total_seconds=publication_total_seconds+
      CASE WHEN $10::boolean AND $5='draft' AND admin_removed_at IS NULL
        THEN greatest(0,floor(extract(epoch FROM least(now(),coalesce(removal_scheduled_at,now()))-coalesce(publication_cycle_at,published_at,now()))))::int ELSE 0 END,
    publication_cycle_at=CASE WHEN $5='published' AND admin_removed_at IS NULL
      THEN CASE WHEN $10::boolean THEN coalesce(publication_cycle_at,published_at,now()) ELSE now() END ELSE NULL END,
    published_at=CASE WHEN $5='published' AND admin_removed_at IS NULL
      THEN CASE WHEN $10::boolean THEN coalesce(published_at,now()) ELSE now() END ELSE published_at END,
    writer_updated_at=now(),last_save_id=NULL,last_save_hash=NULL WHERE id=$1`,
  [id, document, snapshot, supporterSnapshot, published ? 'published' : 'draft', display.title,
    display.chapters.map(ch => plain(ch.html)).join('\n\n'), coverUrl(display.cover), display.genres.join(' · ') || null,
    previouslyPublished]);
  if (['publish', 'publishChapter'].includes(input.action)
    && row.review_status === 'approved' && row.review_revision === row.writer_revision) {
    await db.query(`UPDATE writer_book_reviews SET revision=$2
      WHERE book_id=$1 AND status='approved' AND revision=$3`, [id, row.writer_revision + 1, row.writer_revision]);
  }
  const released = await writerRow(id, db);
  const firstPublication = isFirstPublicRelease({
    action: input.action,
    previouslyPublished,
    publicationFirstAt: row.publication_first_at,
    publishedAt: row.published_at,
    hasPublishedSnapshot: !!row.published_data,
    publicVisible: released.public_visible === true,
  });
  // A new release cycle is not a first publication. In particular, joining
  // after the original release must not turn an old book into a new broadcast.
  if (firstPublication) {
    await notifyAdminPublication(db, owner, 'book', id);
  }
  await notifyBookRecommendations(db);
  return { ...writerBook(released), firstPublication };
}
export async function authoredBook(id: string, viewer: string | null, db: Db = pool): Promise<AuthoredBook> {
  const row = await writerRow(id, db), own = row.author_id === viewer, published = row.public_visible === true;
  if (!own && !published) return fail(404, 'Kitap bulunamadı.');
  // A public reader link always means the released snapshot, including for its
  // author. Private previews explicitly use the authenticated writer endpoint.
  const doc = published ? row.published_data ?? legacyDocument(row) : row.writer_data ?? legacyDocument(row);
  const supporterAccess = own || (!!viewer && published && await hasVerifiedWebIbanPremiumMembership(viewer, db));
  const supporterChapters = supporterAccess && published ? row.supporter_data?.chapters ?? [] : [];
  const chapters = [...doc.chapters, ...supporterChapters.filter(ch => !doc.chapters.some(pub => pub.id === ch.id))];
  const author = (await db.query('SELECT id,nickname,avatar FROM community_users WHERE id=$1', [row.author_id])).rows[0];
  const counts = (await db.query<{ read_count: number; like_count: number; comment_count: number; liked: boolean }>(`WITH RECURSIVE ${commentTree('$1', '$3')} SELECT
    (SELECT count(*)::int FROM book_reads WHERE book_id=$1) AS read_count,
    (SELECT count(*)::int FROM writer_likes WHERE book_id=$1) AS like_count,
    (SELECT count(*)::int FROM writer_comments c JOIN visible_comment_nodes n ON n.id=c.id) AS comment_count,
    EXISTS(SELECT 1 FROM writer_likes WHERE book_id=$1 AND user_id=$2) AS liked`, [id, viewer, chapters.map(c => c.id)])).rows[0];
  return { id, title: doc.title, body: chapters.map(ch => plain(ch.html)).join('\n\n'), author, cover: doc.cover, coverUrl: coverUrl(doc.cover),
    description: doc.description, genres: doc.genres, ageRating: doc.ageRating, language: doc.language, completion: doc.completion,
    published, chapters, characters: doc.characters ?? [], locations: doc.locations ?? [], themes: doc.themes ?? [],
    supporterMode: (doc.supporterMode ?? false) || !!row.supporter_data, supporterAccess,
    seriesId: row.series_id, seriesTitle: row.series_title,
    publishedAt: row.published_at?.toISOString() ?? null, readCount: counts.read_count,
    likeCount: counts.like_count, commentCount: counts.comment_count, liked: counts.liked, canEdit: own };
}
export async function requirePublished(id: string, db: Db = pool) {
  const rows = await db.query<{ id: string }>(`SELECT b.id FROM authored_books b WHERE b.id=$1 AND ${publicBook()}`, [id]);
  if (!rows.rowCount) return fail(404, 'Yayınlanmış kitap bulunamadı.');
}
