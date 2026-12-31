import { createHash, randomUUID } from 'node:crypto';
import { Router, type IRouter } from 'express';
import sharp from 'sharp';
import {
  AddVisualStorySceneCommentBody, AddVisualStorySceneCommentResponse,
  CompleteVisualStoryMediaUploadResponse, CompleteVisualStoryReceiptUploadBody,
  CompleteVisualStoryReceiptUploadParams, CompleteVisualStoryReceiptUploadResponse,
  CreateVisualStoryBody, CreateVisualStoryResponse, CreateVisualStoryChapterRequestBody,
  CreateVisualStoryChapterRequestResponse, CreateVisualStoryChapterResponse,
  DeleteVisualStoryCommentParams, DeleteVisualStoryCommentResponse,
  DeleteVisualStoryMediaParams, DeleteVisualStoryParams, DeleteVisualStoryResponse,
  EditVisualStoryCommentBody, EditVisualStoryCommentParams, EditVisualStoryCommentResponse,
  GetMyVisualStoriesResponse, GetMyVisualStoryChapterRequestsResponse,
  GetMyVisualStoryPaymentsResponse, GetVisualStoriesQueryParams, GetVisualStoriesResponse,
  GetVisualStoryAccessResponse, GetVisualStoryChapterParams, GetVisualStoryChapterResponse,
  GetVisualStoryChaptersParams, GetVisualStoryChaptersResponse, GetVisualStoryParams,
  GetVisualStoryResponse, GetVisualStorySceneCommentsQueryParams,
  GetVisualStorySceneCommentsResponse,
  GetVisualStoryMediaAccessResponse, ModerateVisualStoryCommentBody, ModerateVisualStoryCommentParams,
  ModerateVisualStoryCommentResponse, RecordVisualStoryChapterReadParams,
  RecordVisualStoryChapterReadResponse, RequestVisualStoryMediaUploadBody,
  RequestVisualStoryMediaUploadResponse, RequestVisualStoryReceiptUploadBody,
  RequestVisualStoryReceiptUploadParams, RequestVisualStoryReceiptUploadResponse,
  SaveVisualStoryChapterBody, SaveVisualStoryChapterParams, SaveVisualStoryChapterResponse,
  SetVisualStoryChapterPublicationBody, SetVisualStoryChapterPublicationParams,
  SetVisualStoryChapterPublicationResponse, SetVisualStoryPublicationBody,
  SetVisualStoryPublicationParams, SetVisualStoryPublicationResponse,
  SetVisualStorySceneLikeBody, SetVisualStorySceneLikeParams, SetVisualStorySceneLikeResponse,
  SetVisualStoryCommentReactionBody, SetVisualStoryCommentReactionParams,
  SetVisualStoryCommentReactionResponse, StartVisualStoryAccessPaymentBody,
  StartVisualStoryAccessPaymentResponse, StartVisualStoryChapterPaymentBody,
  StartVisualStoryChapterPaymentParams, StartVisualStoryChapterPaymentResponse,
  UpdateVisualStoryBody, UpdateVisualStoryParams, UpdateVisualStoryResponse,
  UpdateVisualStoryPaymentTransferBody, UpdateVisualStoryPaymentTransferParams,
  UpdateVisualStoryPaymentTransferResponse,
  type VisualStoryPayment,
} from '@workspace/api-zod';
import { pool, type PoolClient } from '@workspace/db';
import {
  visualStoryCanonicalObject, visualStoryMediaAccessUrl, visualStorySourceObject, visualStoryUploadUrl,
} from '../lib/bulletin-storage';
import { route, requirePerson, viewer, parse, uuid, fail, transaction, CommunityError } from '../lib/community';
import { assertCanCommunicate } from '../lib/account-restrictions';
import { checkAndRecordProhibitedImage, prohibitedImageFailure } from '../lib/prohibited-images';
import { PUBLIC_WEB_ORIGIN } from '../lib/writer-publication-share';
import { assertDirectContactOpen, directContactOpenSql } from '../lib/direct-contact';

const router: IRouter = Router();
router.use((req, res, next) => {
  if (req.method === 'GET') res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  next();
});
const FREE_CHAPTERS = 15;
const SCENES_PER_CHAPTER = 8;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;
const MAX_PAGE = 30;
const COMMENT_REACTIONS = ['❤️', '😍', '😂', '😮', '😢', '👏', '📖', '👍'];

type Db = PoolClient | typeof pool;
type VisualStoryBookRow = {
  id: string; ownerId: string; authorNickname: string; authorAvatar: string | null;
  title: string; description: string; categories: string[]; coverMediaId: string | null;
  status: 'draft' | 'published' | 'unpublished'; revision: number; chapterCount: number;
  chapters: Array<{ id: string; chapterNumber: number; title: string; status: 'draft' | 'published';
    readable: boolean; requiresPayment: boolean; publishedAt: Date | string | null }>;
  creatorHasAccess: boolean; hasUnlimitedAccess: boolean; publishedAt: Date | string | null;
  createdAt: Date | string; updatedAt: Date | string; moderationHidden?: boolean;
};
type PaymentRow = {
  id: string; purpose: 'creator_access' | 'book_unlock'; bookId: string | null; requestId: string | null;
  amountTry: number; referenceCode: string; paymentDate: string | null; bankReference: string | null;
  receiptReady: boolean; status: VisualStoryPayment['status']; decisionReason: string | null;
  createdAt: Date | string; submittedAt: Date | string | null; decidedAt: Date | string | null;
  bankName?: string; iban?: string; payeeName?: string; paymentDescription?: string;
};
type BankDetails = { bankName: string; iban: string; payeeName: string; paymentDescription: string };

function iso(value: Date | string | null | undefined): string | null {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
function text(value: unknown, max: number, label: string) {
  if (typeof value !== 'string') return fail(400, `${label} alanı geçersiz.`);
  const cleaned = value.trim();
  if (cleaned.length > max) return fail(400, `${label} en fazla ${max} karakter olabilir.`);
  return cleaned;
}
function wordCount(value: string) {
  const normalized = value.replace(/\u00a0/g, ' ').trim();
  return normalized ? normalized.split(/\s+/u).length : 0;
}
function storyCursor(value: unknown, sort: 'recommended' | 'newest') {
  if (!value) return { score: null as number | null, date: null as string | null, id: null as string | null };
  const parts = String(value).split('|');
  const [scoreText, dateText, id] = sort === 'recommended' ? parts : [null, parts[0], parts[1]];
  if ((sort === 'recommended' && (parts.length !== 3 || !/^\d+$/.test(scoreText ?? '')))
    || (sort === 'newest' && parts.length !== 2)
    || !Number.isFinite(Date.parse(dateText ?? ''))
    || !/^[0-9a-f-]{36}$/i.test(id ?? '')) return fail(400, 'Geçersiz sayfa.');
  return {
    score: sort === 'recommended' ? Number(scoreText) : null,
    date: new Date(dateText!).toISOString(),
    id,
  };
}
function validIban(value: string) {
  const normalized = value.replace(/\s+/g, '').toUpperCase();
  if (!/^TR\d{24}$/.test(normalized)) return false;
  const rearranged = `${normalized.slice(4)}${normalized.slice(0, 4)}`;
  let remainder = 0;
  for (const char of rearranged) {
    const digits = char >= 'A' && char <= 'Z' ? String(char.charCodeAt(0) - 55) : char;
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}
function paymentJson(row: PaymentRow): VisualStoryPayment {
  return {
    id: row.id, purpose: row.purpose, bookId: row.bookId, requestId: row.requestId,
    amountTry: Number(row.amountTry), referenceCode: row.referenceCode,
    paymentDate: row.paymentDate, bankReference: row.bankReference,
    receiptReady: !!row.receiptReady, status: row.status, decisionReason: row.decisionReason,
    createdAt: iso(row.createdAt)!, submittedAt: iso(row.submittedAt), decidedAt: iso(row.decidedAt),
  };
}
const PAYMENT_SELECT = `SELECT id,purpose,book_id AS "bookId",request_id AS "requestId",amount_try AS "amountTry",
  reference_code AS "referenceCode",payment_date AS "paymentDate",bank_reference AS "bankReference",
  (receipt_media_id IS NOT NULL AND EXISTS(SELECT 1 FROM visual_story_media m WHERE m.id=receipt_media_id AND m.ready)) AS "receiptReady",
  status,decision_reason AS "decisionReason",created_at AS "createdAt",submitted_at AS "submittedAt",decided_at AS "decidedAt"`;

async function hasCreatorAccess(db: Db, userId: string) {
  const row = await db.query('SELECT 1 FROM visual_story_creator_access WHERE user_id=$1', [userId]);
  return !!row.rowCount;
}
async function hasBookUnlimitedChapters(db: Db, bookId: string, ownerId: string) {
  return !!(await db.query(
    'SELECT 1 FROM visual_story_book_access WHERE book_id=$1 AND user_id=$2',
    [bookId, ownerId])).rowCount;
}
async function requireOwnedBook(db: Db, bookId: string, ownerId: string, lock = false) {
  const row = (await db.query<{ id: string; status: string; moderation_hidden: boolean }>(
    `SELECT id,status,moderation_hidden FROM visual_story_books WHERE id=$1 AND owner_id=$2${lock ? ' FOR UPDATE' : ''}`,
    [bookId, ownerId])).rows[0];
  if (!row) return fail(404, 'Görsel hikâye bulunamadı.');
  return row;
}
async function currentBank(db: Db) {
  const row = (await db.query<{ bankName: string; iban: string; payeeName: string; paymentDescription: string }>(
    `SELECT bank_name AS "bankName",iban,payee_name AS "payeeName",payment_description AS "paymentDescription"
     FROM community_chat_membership_settings WHERE id=true FOR SHARE`)).rows[0];
  if (!row || !row.bankName.trim() || !row.payeeName.trim() || !validIban(row.iban)) {
    return fail(503, 'IBAN ödeme bilgileri yönetici tarafından tamamlanana kadar ödeme başlatılamaz.');
  }
  return { ...row, iban: row.iban.replace(/\s+/g, '').toUpperCase() };
}
async function bookJson(db: Db, id: string, viewerId: string | null, allowAdminDraft = false): Promise<VisualStoryBookRow | null> {
  const row = (await db.query<VisualStoryBookRow>(`SELECT b.id,b.owner_id AS "ownerId",u.nickname AS "authorNickname",
      u.avatar AS "authorAvatar",b.title,b.description,b.categories,b.cover_media_id AS "coverMediaId",
      b.status,b.revision,
      (SELECT count(*)::int FROM visual_story_chapters c WHERE c.book_id=b.id AND
        (c.status='published' OR b.owner_id=$2)) AS "chapterCount",
      coalesce((SELECT json_agg(json_build_object(
        'id',c.id,'chapterNumber',c.chapter_number,'title',c.title,'status',c.status,
        'readable',c.status='published' OR b.owner_id=$2,
        'requiresPayment',false,
        'publishedAt',c.published_at) ORDER BY c.chapter_number)
        FROM visual_story_chapters c WHERE c.book_id=b.id AND (c.status='published' OR b.owner_id=$2)), '[]'::json) AS chapters,
      EXISTS(SELECT 1 FROM visual_story_creator_access a WHERE a.user_id=b.owner_id) AS "creatorHasAccess",
      EXISTS(SELECT 1 FROM visual_story_book_access a WHERE a.book_id=b.id AND a.user_id=$2) AS "hasUnlimitedAccess",
      b.published_at AS "publishedAt",b.created_at AS "createdAt",b.updated_at AS "updatedAt",
      b.moderation_hidden AS "moderationHidden"
    FROM visual_story_books b JOIN community_users u ON u.id=b.owner_id
    WHERE b.id=$1 AND (b.owner_id=$2 OR (b.status='published' AND NOT b.moderation_hidden) OR $3::boolean)`,
  [id, viewerId, allowAdminDraft])).rows[0];
  return row ?? null;
}
async function serializeBook(db: Db, id: string, viewerId: string | null, allowAdminDraft = false) {
  const row = await bookJson(db, id, viewerId, allowAdminDraft);
  if (!row) return null;
  const coverUrl = row.coverMediaId ? await visualStoryMediaAccessUrl(row.coverMediaId) : null;
  return {
    id: row.id, ownerId: row.ownerId, authorNickname: row.authorNickname, authorAvatar: row.authorAvatar,
    title: row.title, description: row.description, categories: row.categories ?? [],
    coverMediaId: row.coverMediaId, coverUrl,
    status: row.status, revision: Number(row.revision), chapterCount: Number(row.chapterCount),
    chapters: (row.chapters ?? []).map(chapter => ({
      ...chapter, chapterNumber: Number(chapter.chapterNumber), publishedAt: iso(chapter.publishedAt),
    })),
    freeChapterLimit: FREE_CHAPTERS, creatorHasAccess: !!row.creatorHasAccess,
    hasUnlimitedAccess: !!row.hasUnlimitedAccess, publishedAt: iso(row.publishedAt),
    createdAt: iso(row.createdAt)!, updatedAt: iso(row.updatedAt)!,
  };
}
async function chapterJson(db: Db, bookId: string, chapterId: string, viewerId: string | null, allowOwnerDraft = true) {
  const ownerIdSql = '(SELECT b.owner_id FROM visual_story_chapters c JOIN visual_story_books b ON b.id=c.book_id WHERE c.id=$1)';
  const row = (await db.query<{
    id: string; bookId: string; ownerId: string; bookStatus: string; moderationHidden: boolean;
    chapterNumber: number; title: string; status: 'draft' | 'published'; revision: number;
    publishedAt: Date | string | null; updatedAt: Date | string;
  }>(`SELECT c.id,c.book_id AS "bookId",b.owner_id AS "ownerId",b.status AS "bookStatus",
      b.moderation_hidden AS "moderationHidden",c.chapter_number AS "chapterNumber",c.title,c.status,
      c.revision,c.published_at AS "publishedAt",c.updated_at AS "updatedAt"
    FROM visual_story_chapters c JOIN visual_story_books b ON b.id=c.book_id
    WHERE c.id=$1 AND c.book_id=$2 AND
      (b.owner_id=$3 OR (b.status='published' AND NOT b.moderation_hidden AND c.status='published'))`,
  [chapterId, bookId, viewerId])).rows[0];
  if (!row || (row.status !== 'published' && (!allowOwnerDraft || row.ownerId !== viewerId))) {
    return fail(404, 'Bölüm bulunamadı.');
  }
  const scenes = (await db.query<{
    id: string; position: number; title: string; description: string; body: string; mediaId: string | null;
    liked: boolean; likeCount: number; commentCount: number;
  }>(`SELECT s.id,coalesce(s.sort_order,s.position) AS position,s.title,s.description,s.body,s.media_id AS "mediaId",
      EXISTS(SELECT 1 FROM visual_story_scene_likes l WHERE l.scene_id=s.id AND l.user_id=$2
        AND ${directContactOpenSql('$2', ownerIdSql)}) AS liked,
      (SELECT count(*)::int FROM visual_story_scene_likes l WHERE l.scene_id=s.id
        AND ($2::text IS NULL OR ${directContactOpenSql('$2', ownerIdSql)})
        AND ($2::text IS NULL OR ${directContactOpenSql('$2', 'l.user_id')})) AS "likeCount",
      (SELECT count(*)::int FROM visual_story_scene_comments c
        WHERE c.scene_id=s.id AND NOT c.moderation_hidden AND c.deleted_at IS NULL
          AND ($2::text IS NULL OR ${directContactOpenSql('$2', ownerIdSql)})
          AND ($2::text IS NULL OR ${directContactOpenSql('$2', 'c.author_id')})) AS "commentCount"
    FROM visual_story_scenes s WHERE s.chapter_id=$1
    ORDER BY coalesce(s.sort_order,s.position),s.id`, [chapterId, viewerId])).rows;
  const images = await Promise.all(scenes.map(scene => scene.mediaId ? visualStoryMediaAccessUrl(scene.mediaId) : null));
  const uniqueReaders = Number((await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM visual_story_chapter_reads
      WHERE chapter_id=$1 AND ($2::text IS NULL OR ${directContactOpenSql('$2', ownerIdSql)})
        AND ($2::text IS NULL OR ${directContactOpenSql('$2', 'reader_id')})`, [chapterId, viewerId])).rows[0]?.count ?? 0);
  return {
    id: row.id, bookId: row.bookId, chapterNumber: Number(row.chapterNumber), title: row.title,
    status: row.status, revision: Number(row.revision),
    scenes: scenes.map((scene, index) => ({
      id: scene.id, position: Number(scene.position), title: scene.title,
      description: scene.description, body: scene.body,
      mediaId: scene.mediaId, mediaUrl: images[index], wordCount: wordCount(scene.body), liked: !!scene.liked,
      likeCount: Number(scene.likeCount), commentCount: Number(scene.commentCount),
    })),
    readable: true, requiresPayment: false, uniqueReaders,
    likeCount: scenes.reduce((total, scene) => total + Number(scene.likeCount), 0),
    commentCount: scenes.reduce((total, scene) => total + Number(scene.commentCount), 0),
    publishedAt: iso(row.publishedAt), updatedAt: iso(row.updatedAt)!,
  };
}
async function validateChapter(db: Db, chapterId: string, requireComplete: boolean) {
  const scenes = (await db.query<{ position: number; title: string; description: string; body: string; mediaId: string | null; ready: boolean; purpose: string | null }>(
    `SELECT coalesce(s.sort_order,s.position) AS position,s.title,s.description,s.body,s.media_id AS "mediaId",m.ready,m.purpose
      FROM visual_story_scenes s LEFT JOIN visual_story_media m ON m.id=s.media_id
      WHERE s.chapter_id=$1 ORDER BY coalesce(s.sort_order,s.position),s.id`, [chapterId])).rows;
  if (scenes.length > SCENES_PER_CHAPTER || scenes.some((scene, i) => Number(scene.position) !== i + 1)) {
    return fail(409, 'Bölüm sırası geçersiz; en fazla 8 sahne eklenebilir.');
  }
  if (!requireComplete) return scenes;
  if (!scenes.length) return fail(409, 'Yayınlamak için en az bir sahne ekle.');
  for (const scene of scenes) {
    if (!scene.mediaId || !scene.ready || scene.purpose !== 'scene') return fail(409, 'Yayınlamadan önce her sahneye görsel ekle.');
    if (!scene.title.trim()) return fail(409, 'Yayınlamadan önce her sahneye başlık ekle.');
    if (!scene.description.trim()) return fail(409, 'Görsel erişilebilirliği için her sahneye görsel açıklaması ekle.');
    if (!scene.body.trim()) return fail(409, 'Yayınlamadan önce her sahneye metin ekle.');
  }
  return scenes;
}
async function recordAdminEvent(db: PoolClient, actorId: string, action: string, targetType: string,
  targetId: string, reason: string, details: unknown) {
  await db.query(`INSERT INTO visual_story_admin_events(actor_id,action,target_type,target_id,reason,details)
    VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
  [actorId, action, targetType, targetId, reason, JSON.stringify(details)]);
  await db.query(`INSERT INTO admin_audit(actor_id,action,target_type,target_id,reason,changes)
    VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
  [actorId, `visual_story.${action}`, targetType, targetId, reason, JSON.stringify(details)]);
}
async function notifyVisualStory(db: PoolClient, recipient: string, actor: string, kind: string,
  eventKey: string, bookId: string | null, chapterId: string | null, body: string | null = null) {
  if (recipient === actor && kind !== 'visual_story_payment') return;
  await db.query(`INSERT INTO social_notifications(
      recipient_id,actor_id,kind,event_key,visual_story_book_id,visual_story_chapter_id,notification_body)
    SELECT $1,$2,$3,$4,$5,$6,$7 WHERE ${directContactOpenSql('$1', '$2')}
    ON CONFLICT(recipient_id,event_key) DO NOTHING`,
  [recipient, actor, kind, eventKey, bookId, chapterId, body]);
}
async function removeMediaIfUnused(db: Db, id: string) {
  const result = await db.query(`DELETE FROM visual_story_media m WHERE m.id=$1 AND NOT EXISTS(
      SELECT 1 FROM visual_story_scenes s WHERE s.media_id=m.id)
    AND NOT EXISTS(SELECT 1 FROM visual_story_books b WHERE b.cover_media_id=m.id)
    AND NOT EXISTS(SELECT 1 FROM visual_story_payments p WHERE p.receipt_media_id=m.id)
    RETURNING id`, [id]);
  if (result.rowCount) {
    await Promise.all([
      visualStorySourceObject(id).delete({ ignoreNotFound: true }).catch(() => {}),
      visualStoryCanonicalObject(id).delete({ ignoreNotFound: true }).catch(() => {}),
    ]);
  }
}
async function createPayment(db: PoolClient, userId: string, clientId: string,
  purpose: 'creator_access' | 'book_unlock', bookId: string | null, requestId: string | null, amountTry: number) {
  const replay = (await db.query<PaymentRow>(`${PAYMENT_SELECT} FROM visual_story_payments WHERE user_id=$1 AND client_id=$2`,
    [userId, clientId])).rows[0];
  if (replay) {
    if (replay.purpose !== purpose || replay.bookId !== bookId || replay.requestId !== requestId || Number(replay.amountTry) !== amountTry) {
      return fail(409, 'Bu istek anahtarı başka bir ödeme için kullanılmış.');
    }
    const bank = await db.query<BankDetails>(`SELECT bank_name AS "bankName",iban,payee_name AS "payeeName",
      payment_description AS "paymentDescription" FROM visual_story_payments WHERE id=$1`, [replay.id]);
    return { payment: replay, bank: bank.rows[0] };
  }
  const pending = (await db.query<PaymentRow>(`${PAYMENT_SELECT} FROM visual_story_payments
    WHERE user_id=$1 AND purpose=$2 AND book_id IS NOT DISTINCT FROM $3::uuid
      AND request_id IS NOT DISTINCT FROM $4::uuid
      AND status IN ('awaiting_payment','awaiting_receipt','under_review')
    ORDER BY created_at DESC,id DESC LIMIT 1`, [userId, purpose, bookId, requestId])).rows[0];
  if (pending) {
    if (Number(pending.amountTry) !== amountTry) return fail(409, 'Mevcut ödeme tutarı değişti; güncel teklif için yöneticiyle iletişime geç.');
    const bank = await db.query<BankDetails>(`SELECT bank_name AS "bankName",iban,payee_name AS "payeeName",
      payment_description AS "paymentDescription" FROM visual_story_payments WHERE id=$1`, [pending.id]);
    return { payment: pending, bank: bank.rows[0] };
  }
  const settings = await currentBank(db);
  const id = randomUUID();
  const referenceCode = `AFVS-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
  const row = (await db.query<PaymentRow>(`INSERT INTO visual_story_payments(
      id,user_id,client_id,purpose,book_id,request_id,amount_try,bank_name,iban,payee_name,payment_description,reference_code)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
    RETURNING id,purpose,book_id AS "bookId",request_id AS "requestId",amount_try AS "amountTry",
      reference_code AS "referenceCode",payment_date AS "paymentDate",bank_reference AS "bankReference",
      false AS "receiptReady",status,decision_reason AS "decisionReason",created_at AS "createdAt",
      submitted_at AS "submittedAt",decided_at AS "decidedAt"`,
  [id, userId, clientId, purpose, bookId, requestId, amountTry, settings.bankName, settings.iban,
    settings.payeeName, settings.paymentDescription, referenceCode])).rows[0];
  return { payment: row, bank: settings };
}
function checkoutJson(result: { payment: PaymentRow; bank: BankDetails }) {
  return {
    payment: paymentJson(result.payment),
    bank: {
      bankName: result.bank.bankName, iban: result.bank.iban, payeeName: result.bank.payeeName,
      amountTry: Number(result.payment.amountTry),
      description: result.bank.paymentDescription, referenceCode: result.payment.referenceCode,
    },
  };
}

router.get('/visual-stories', route(async (req, res) => {
  const params = parse(GetVisualStoriesQueryParams, req.query), who = viewer(req);
  const sort = params.sort ?? 'newest';
  const cursor = storyCursor(params.cursor, sort);
  const category = params.category?.trim() || null;
  if (category && (category.length > 40 || /[\u0000-\u001f]/u.test(category))) return fail(400, 'Kategori geçersiz.');
  const search = params.search?.trim() || null;
  const searchPattern = search ? `%${search}%` : null;
  const rows = sort === 'recommended'
    ? (await pool.query<{ id: string; publishedAt: Date | string; score: number }>(`WITH ranked AS (
        SELECT b.id,b.published_at AS "publishedAt",
          (coalesce((SELECT count(*) FROM visual_story_chapter_reads r
            JOIN visual_story_chapters c ON c.id=r.chapter_id
            WHERE c.book_id=b.id AND ${directContactOpenSql('r.reader_id', 'b.owner_id')}),0)
          + 2*coalesce((SELECT count(*) FROM visual_story_scene_likes l
            JOIN visual_story_scenes s ON s.id=l.scene_id
            JOIN visual_story_chapters c ON c.id=s.chapter_id
            WHERE c.book_id=b.id AND ${directContactOpenSql('l.user_id', 'b.owner_id')}),0)
          + 2*coalesce((SELECT count(*) FROM visual_story_scene_comments cm
            JOIN visual_story_scenes s ON s.id=cm.scene_id
            JOIN visual_story_chapters c ON c.id=s.chapter_id
            WHERE c.book_id=b.id AND NOT cm.moderation_hidden AND cm.deleted_at IS NULL
              AND ${directContactOpenSql('cm.author_id', 'b.owner_id')}),0))::int AS score
        FROM visual_story_books b JOIN community_users u ON u.id=b.owner_id
        WHERE b.status='published' AND NOT b.moderation_hidden
          AND ($1::text IS NULL OR b.categories @> ARRAY[$1]::text[])
          AND ($2::text IS NULL OR b.title ILIKE $2 OR b.description ILIKE $2 OR u.nickname ILIKE $2)
      )
      SELECT id,"publishedAt",score FROM ranked
      WHERE ($3::int IS NULL OR (score,"publishedAt",id)<($3,$4::timestamptz,$5::uuid))
      ORDER BY score DESC,"publishedAt" DESC,id DESC LIMIT $6`,
    [category, searchPattern, cursor.score, cursor.date, cursor.id, MAX_PAGE + 1])).rows
    : (await pool.query<{ id: string; publishedAt: Date | string }>(`SELECT b.id,b.published_at AS "publishedAt"
        FROM visual_story_books b JOIN community_users u ON u.id=b.owner_id
        WHERE b.status='published' AND NOT b.moderation_hidden
          AND ($1::text IS NULL OR b.categories @> ARRAY[$1]::text[])
          AND ($2::text IS NULL OR b.title ILIKE $2 OR b.description ILIKE $2 OR u.nickname ILIKE $2)
          AND ($3::timestamptz IS NULL OR (b.published_at,b.id)<($3::timestamptz,$4::uuid))
        ORDER BY b.published_at DESC,b.id DESC LIMIT $5`,
    [category, searchPattern, cursor.date, cursor.id, MAX_PAGE + 1])).rows;
  const items = await Promise.all(rows.slice(0, MAX_PAGE).map(row => serializeBook(pool, row.id, who)));
  const last = rows[MAX_PAGE - 1];
  const nextCursor = rows.length > MAX_PAGE && last
    ? sort === 'recommended'
      ? `${'score' in last ? last.score : 0}|${iso(last.publishedAt)}|${last.id}`
      : `${iso(last.publishedAt)}|${last.id}`
    : null;
  res.json(GetVisualStoriesResponse.parse({ items: items.filter(Boolean), nextCursor }));
}));

router.get('/visual-stories/mine', route(async (req, res) => {
  const owner = await requirePerson(req);
  const ids = (await pool.query<{ id: string }>('SELECT id FROM visual_story_books WHERE owner_id=$1 ORDER BY updated_at DESC,id DESC', [owner.id])).rows;
  const items = await Promise.all(ids.map(row => serializeBook(pool, row.id, owner.id)));
  res.json(GetMyVisualStoriesResponse.parse(items.filter(Boolean)));
}));

router.get('/visual-stories/access', route(async (req, res) => {
  const owner = await requirePerson(req);
  const [settings, access, payment] = await Promise.all([
    pool.query<{ accessEnabled: boolean; priceTry: number | null }>(
      `SELECT access_enabled AS "accessEnabled",creator_access_price_try AS "priceTry"
       FROM visual_story_settings WHERE id=true`),
    hasCreatorAccess(pool, owner.id),
    pool.query<PaymentRow>(`${PAYMENT_SELECT} FROM visual_story_payments WHERE user_id=$1
      ORDER BY created_at DESC,id DESC LIMIT 1`, [owner.id]),
  ]);
  const config = settings.rows[0];
  const bank = await pool.query<{ bankName: string; iban: string; payeeName: string }>(`SELECT
      bank_name AS "bankName",iban,payee_name AS "payeeName"
    FROM community_chat_membership_settings WHERE id=true`);
  const checkoutAvailable = !!bank.rows[0]?.bankName.trim() && !!bank.rows[0]?.payeeName.trim()
    && validIban(bank.rows[0]?.iban ?? '');
  res.json(GetVisualStoryAccessResponse.parse({
    hasAccess: access, accessEnabled: !!config?.accessEnabled,
    priceTry: config?.priceTry == null ? null : Number(config.priceTry),
    checkoutAvailable: !!config?.accessEnabled && Number(config?.priceTry) > 0 && checkoutAvailable,
    latestPayment: payment.rows[0] ? paymentJson(payment.rows[0]) : null,
  }));
}));

router.post('/visual-stories', route(async (req, res) => {
  const owner = await requirePerson(req), input = parse(CreateVisualStoryBody, req.body);
  if (!await hasCreatorAccess(pool, owner.id)) return fail(403, 'Görsel hikâye oluşturmak için önce erişim ödemesinin yönetici tarafından onaylanması gerekiyor.');
  const title = text(input.title, 120, 'Başlık'), description = text(input.description, 2000, 'Açıklama');
  const categories = [...new Set(input.categories.map(value => text(value, 40, 'Kategori')))];
  if (input.coverMediaId) {
    const cover = await pool.query(`SELECT id FROM visual_story_media WHERE id=$1 AND owner_id=$2 AND purpose='cover' AND ready`,
      [input.coverMediaId, owner.id]);
    if (!cover.rowCount) return fail(400, 'Kapak görseli bu hesapta hazır değil.');
  }
  const id = randomUUID();
  await transaction(async db => {
    await db.query(`INSERT INTO authored_books(id,author_id,local_id,title,body,book_type,created_at)
      VALUES($1,$2,$3,$4,$5,'visual_story',now())`,
    [id, owner.id, `visual-story:${id}`, title, description]);
    await db.query(`INSERT INTO visual_story_books(id,owner_id,title,description,categories,cover_media_id)
      VALUES($1,$2,$3,$4,$5,$6)`, [id, owner.id, title, description, categories, input.coverMediaId]);
  });
  res.status(201).json(CreateVisualStoryResponse.parse(await serializeBook(pool, id, owner.id)));
}));

router.get('/visual-stories/:id', route(async (req, res) => {
  const id = uuid(req.params.id), who = viewer(req);
  const story = await serializeBook(pool, id, who);
  if (!story) return fail(404, 'Görsel hikâye bulunamadı.');
  res.json(GetVisualStoryResponse.parse(story));
}));

router.patch('/visual-stories/:id', route(async (req, res) => {
  const owner = await requirePerson(req), id = uuid(req.params.id), input = parse(UpdateVisualStoryBody, req.body);
  let oldCover: string | null = null;
  await transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`visual-story:${id}`]);
    await requireOwnedBook(db, id, owner.id, true);
    const categories = [...new Set(input.categories.map(value => text(value, 40, 'Kategori')))];
    if (input.coverMediaId) {
      const media = await db.query(`SELECT id FROM visual_story_media WHERE id=$1 AND owner_id=$2 AND purpose='cover' AND ready FOR SHARE`,
        [input.coverMediaId, owner.id]);
      if (!media.rowCount) return fail(400, 'Kapak görseli bu hesapta hazır değil.');
    }
    oldCover = (await db.query<{ coverMediaId: string | null }>(
      'SELECT cover_media_id AS "coverMediaId" FROM visual_story_books WHERE id=$1', [id])).rows[0]?.coverMediaId ?? null;
    await db.query(`UPDATE visual_story_books SET title=$2,description=$3,categories=$4,cover_media_id=$5,
      revision=revision+1,updated_at=now() WHERE id=$1`,
    [id, text(input.title, 120, 'Başlık'), text(input.description, 2000, 'Açıklama'), categories, input.coverMediaId]);
    await db.query(`UPDATE authored_books SET title=$2,body=$3,
      published_data=CASE WHEN publication='published' THEN jsonb_build_object(
        'title',$2::text,'description',$3::text,'genres',to_jsonb($4::text[]),
        'ageRating','all','language','Türkçe','completion','ongoing') ELSE published_data END,
      writer_revision=writer_revision+1,writer_updated_at=now()
      WHERE id=$1 AND author_id=$5 AND book_type='visual_story'`,
    [id, text(input.title, 120, 'Başlık'), text(input.description, 2000, 'Açıklama'), categories, owner.id]);
  });
  if (oldCover && oldCover !== input.coverMediaId) await removeMediaIfUnused(pool, oldCover);
  res.json(UpdateVisualStoryResponse.parse(await serializeBook(pool, id, owner.id)));
}));

router.delete('/visual-stories/:id', route(async (req, res) => {
  const owner = await requirePerson(req), id = uuid(req.params.id);
  const mediaIds = await transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`visual-story:${id}`]);
    await requireOwnedBook(db, id, owner.id, true);
    const rows = (await db.query<{ id: string }>(`SELECT media_id AS id FROM visual_story_scenes s
      JOIN visual_story_chapters c ON c.id=s.chapter_id WHERE c.book_id=$1 AND media_id IS NOT NULL
      UNION SELECT cover_media_id AS id FROM visual_story_books WHERE id=$1 AND cover_media_id IS NOT NULL`, [id])).rows;
    await db.query(`UPDATE authored_books SET deleted_at=coalesce(deleted_at,now()),
      publication='draft',writer_revision=writer_revision+1,writer_updated_at=now()
      WHERE id=$1 AND author_id=$2 AND book_type='visual_story'`, [id, owner.id]);
    await db.query('DELETE FROM visual_story_books WHERE id=$1 AND owner_id=$2', [id, owner.id]);
    return rows.map(row => row.id);
  });
  for (const mediaId of mediaIds) await removeMediaIfUnused(pool, mediaId);
  res.status(204).end();
}));

router.post('/visual-stories/:id/publication', route(async (req, res) => {
  const owner = await requirePerson(req), id = uuid(req.params.id), input = parse(SetVisualStoryPublicationBody, req.body);
  await transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`visual-story:${id}`]);
    await requireOwnedBook(db, id, owner.id, true);
    const book = (await db.query<{ title: string; description: string; categories: string[]; coverMediaId: string | null; moderationHidden: boolean }>(
      `SELECT title,description,categories,cover_media_id AS "coverMediaId",moderation_hidden AS "moderationHidden"
       FROM visual_story_books WHERE id=$1`, [id])).rows[0];
    if (!book) return fail(404, 'Görsel hikâye bulunamadı.');
    if (input.status === 'published') {
      if (!await hasCreatorAccess(db, owner.id)) return fail(403, 'Görsel hikâye erişiminin yönetici onayı gerekli.');
      if (!book.title.trim() || !book.categories.length || !book.coverMediaId || book.moderationHidden) {
        return fail(409, 'Yayınlamak için başlık, kapak, kategori seç ve içerik denetimi durumunu kontrol et.');
      }
      const chapters = (await db.query<{ id: string }>(
        `SELECT id FROM visual_story_chapters WHERE book_id=$1 AND status='published' ORDER BY chapter_number`, [id])).rows;
      if (!chapters.length) return fail(409, 'Önce en az bir bölümü yayınla.');
      for (const chapter of chapters) await validateChapter(db, chapter.id, true);
    }
    await db.query(`UPDATE visual_story_books SET status=$2,published_at=CASE WHEN $2='published' THEN coalesce(published_at,now()) ELSE published_at END,
      revision=revision+1,updated_at=now() WHERE id=$1`, [id, input.status]);
    await db.query(`UPDATE authored_books SET publication=$2,
      published_at=(SELECT published_at FROM visual_story_books WHERE id=$1),
      published_data=CASE WHEN $2='published' THEN jsonb_build_object(
        'title',$3::text,'description',$4::text,'genres',to_jsonb($5::text[]),
        'ageRating','all','language','Türkçe','completion','ongoing') ELSE published_data END,
      moderation_hidden=$6,writer_revision=writer_revision+1,writer_updated_at=now()
      WHERE id=$1 AND author_id=$7 AND book_type='visual_story'`,
    [id, input.status === 'published' ? 'published' : 'draft', book.title, book.description,
      book.categories, book.moderationHidden, owner.id]);
  });
  res.json(SetVisualStoryPublicationResponse.parse(await serializeBook(pool, id, owner.id)));
}));

router.get('/visual-stories/:id/chapters', route(async (req, res) => {
  const bookId = uuid(req.params.id), who = viewer(req);
  const story = await bookJson(pool, bookId, who);
  if (!story) return fail(404, 'Görsel hikâye bulunamadı.');
  res.json(GetVisualStoryChaptersResponse.parse(story.chapters.map(chapter => ({
    ...chapter, publishedAt: iso(chapter.publishedAt),
  }))));
}));

router.post('/visual-stories/:id/chapters', route(async (req, res) => {
  const owner = await requirePerson(req), bookId = uuid(req.params.id);
  const chapterId = await transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`visual-story:${bookId}`]);
    await requireOwnedBook(db, bookId, owner.id, true);
    if (!await hasCreatorAccess(db, owner.id)) return fail(403, 'Görsel hikâye erişiminin yönetici onayı gerekli.');
    const number = Number((await db.query<{ number: number }>(
      'SELECT coalesce(max(chapter_number),0)+1 AS number FROM visual_story_chapters WHERE book_id=$1', [bookId])).rows[0].number);
    if (number > FREE_CHAPTERS && !await hasBookUnlimitedChapters(db, bookId, owner.id)) {
      return fail(409, 'Bu kitabın ilk 15 bölüm hakkı tamamlandı. Devam etmek için yöneticiye bölüm artırma talebi gönderebilirsiniz.');
    }
    const id = randomUUID();
    await db.query('INSERT INTO visual_story_chapters(id,book_id,chapter_number,title) VALUES($1,$2,$3,$4)',
      [id, bookId, number, `Bölüm ${number}`]);
    return id;
  });
  res.status(201).json(CreateVisualStoryChapterResponse.parse(await chapterJson(pool, bookId, chapterId, owner.id)));
}));

router.get('/visual-stories/:id/chapters/:chapterId', route(async (req, res) => {
  const bookId = uuid(req.params.id), chapterId = uuid(req.params.chapterId), who = viewer(req);
  const data = await chapterJson(pool, bookId, chapterId, who);
  res.json(GetVisualStoryChapterResponse.parse(data));
}));

router.put('/visual-stories/:id/chapters/:chapterId', route(async (req, res) => {
  const owner = await requirePerson(req), bookId = uuid(req.params.id), chapterId = uuid(req.params.chapterId);
  const input = parse(SaveVisualStoryChapterBody, req.body);
  if (input.scenes.length > SCENES_PER_CHAPTER
    || input.scenes.some((scene, index) => scene.position !== index + 1)) return fail(400, 'Sahneler 1’den başlayarak sıralanmalı ve en fazla 8 sahne olmalı.');
  const explicitIds = input.scenes.flatMap(scene => scene.id ? [scene.id] : []);
  if (new Set(explicitIds).size !== explicitIds.length) return fail(400, 'Aynı sahne bir kayıtta birden fazla kullanılamaz.');
  const payloadHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const oldMedia = await transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`visual-story-chapter:${chapterId}`]);
    await requireOwnedBook(db, bookId, owner.id, true);
    if (!await hasCreatorAccess(db, owner.id)) return fail(403, 'Görsel hikâye erişiminin yönetici onayı gerekli.');
    const chapter = (await db.query<{ revision: number; status: string; chapterNumber: number }>(
      `SELECT revision,status,chapter_number AS "chapterNumber" FROM visual_story_chapters
        WHERE id=$1 AND book_id=$2 FOR UPDATE`, [chapterId, bookId])).rows[0];
    if (!chapter) return fail(404, 'Bölüm bulunamadı.');
    if (Number(chapter.chapterNumber) > FREE_CHAPTERS && !await hasBookUnlimitedChapters(db, bookId, owner.id)) {
      return fail(409, 'Bu kitap için sınırsız bölüm hakkı yönetici tarafından onaylanmalı.');
    }
    const previous = (await db.query<{ payloadHash: string; revision: number }>(
      'SELECT payload_hash AS "payloadHash",revision FROM visual_story_chapter_saves WHERE chapter_id=$1 AND save_id=$2',
      [chapterId, input.saveId])).rows[0];
    if (previous) {
      if (previous.payloadHash !== payloadHash) return fail(409, 'Bu kaydetme anahtarı farklı içerikle kullanılmış.');
      return [];
    }
    if (Number(chapter.revision) !== input.expectedRevision) return fail(409, 'Bu bölüm başka bir cihazda değişti. Yeniden yüklemeden üzerine yazılmadı.');
    const mediaIds = input.scenes.flatMap(scene => scene.mediaId ? [scene.mediaId] : []);
    if (mediaIds.length) {
      const valid = await db.query(`SELECT id FROM visual_story_media WHERE owner_id=$1 AND purpose='scene' AND ready
        AND id=ANY($2::uuid[])`, [owner.id, mediaIds]);
      if (valid.rowCount !== new Set(mediaIds).size) return fail(400, 'Sahnelerden birinin görseli bu hesapta hazır değil.');
    }
    const old = (await db.query<{ mediaId: string | null }>(
      'SELECT media_id AS "mediaId" FROM visual_story_scenes WHERE chapter_id=$1', [chapterId])).rows
      .flatMap(row => row.mediaId ? [row.mediaId] : []);
    if (chapter.status === 'published') {
      if (!input.scenes.length || input.scenes.some(scene =>
        !scene.title.trim() || !scene.description.trim() || !scene.mediaId || !scene.body.trim())) {
        return fail(409, 'Yayındaki bölümde her sahnede başlık, görsel açıklaması, metin ve görsel bulunmalı.');
      }
    }
    const existing = (await db.query<{
      id: string; slotPosition: number; position: number;
    }>(`SELECT id,position AS "slotPosition",coalesce(sort_order,position) AS position
      FROM visual_story_scenes WHERE chapter_id=$1 FOR UPDATE`, [chapterId])).rows;
    const byId = new Map(existing.map(scene => [scene.id, scene]));
    const byOrder = new Map(existing.map(scene => [Number(scene.position), scene]));
    const unknownIds = explicitIds.filter(id => !byId.has(id));
    if (unknownIds.length) {
      const collisions = await db.query('SELECT id FROM visual_story_scenes WHERE id=ANY($1::uuid[])', [unknownIds]);
      if (collisions.rowCount) return fail(400, 'Sahne kimliği bu bölüme ait değil.');
    }
    const targets = input.scenes.map(scene => {
      const current = scene.id ? byId.get(scene.id) : byOrder.get(scene.position);
      return { scene, current, id: current?.id ?? scene.id ?? randomUUID() };
    });
    const keepIds = new Set(targets.flatMap(target => target.current ? [target.current.id] : []));
    const duplicateTargetIds = targets.map(target => target.id);
    if (new Set(duplicateTargetIds).size !== duplicateTargetIds.length) {
      return fail(400, 'Aynı sahne bir kayıtta birden fazla kullanılamaz.');
    }
    const removedIds = existing.filter(scene => !keepIds.has(scene.id)).map(scene => scene.id);
    if (removedIds.length) {
      await db.query('DELETE FROM visual_story_scenes WHERE id=ANY($1::uuid[])', [removedIds]);
    }
    const occupiedSlots = new Set(existing.filter(scene => keepIds.has(scene.id)).map(scene => Number(scene.slotPosition)));
    for (const target of targets) {
      if (target.scene.body.length > 20000) return fail(400, 'Sahne metni en fazla 20.000 karakter olabilir.');
      const sceneTitle = text(target.scene.title, 120, 'Sahne başlığı');
      const sceneDescription = text(target.scene.description, 500, 'Görsel açıklaması');
      const body = target.scene.body;
      if (target.current) {
        await db.query(`UPDATE visual_story_scenes
          SET sort_order=$2,title=$3,description=$4,body=$5,media_id=$6,updated_at=now()
          WHERE id=$1 AND chapter_id=$7`,
        [target.id, target.scene.position, sceneTitle, sceneDescription, body, target.scene.mediaId, chapterId]);
      } else {
        const slot = Array.from({ length: SCENES_PER_CHAPTER }, (_, index) => index + 1)
          .find(position => !occupiedSlots.has(position));
        if (!slot) return fail(409, 'Bu bölüm en fazla 8 sahne içerebilir.');
        occupiedSlots.add(slot);
        await db.query(`INSERT INTO visual_story_scenes(id,chapter_id,position,sort_order,title,description,body,media_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [target.id, chapterId, slot, target.scene.position, sceneTitle, sceneDescription, body, target.scene.mediaId]);
      }
    }
    await db.query('UPDATE visual_story_chapters SET title=$2,revision=revision+1,updated_at=now() WHERE id=$1',
      [chapterId, text(input.title, 120, 'Bölüm başlığı')]);
    const revision = Number(chapter.revision) + 1;
    await db.query(`INSERT INTO visual_story_chapter_saves(chapter_id,user_id,save_id,payload_hash,revision)
      VALUES($1,$2,$3,$4,$5)`, [chapterId, owner.id, input.saveId, payloadHash, revision]);
    await db.query('UPDATE visual_story_books SET revision=revision+1,updated_at=now() WHERE id=$1', [bookId]);
    return [...new Set(old)];
  });
  for (const mediaId of oldMedia) await removeMediaIfUnused(pool, mediaId);
  res.json(SaveVisualStoryChapterResponse.parse(await chapterJson(pool, bookId, chapterId, owner.id)));
}));

router.post('/visual-stories/:id/chapters/:chapterId/publication', route(async (req, res) => {
  const owner = await requirePerson(req), bookId = uuid(req.params.id), chapterId = uuid(req.params.chapterId);
  const input = parse(SetVisualStoryChapterPublicationBody, req.body);
  await transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`visual-story-chapter:${chapterId}`]);
    await requireOwnedBook(db, bookId, owner.id, true);
    if (!await hasCreatorAccess(db, owner.id)) return fail(403, 'Görsel hikâye erişiminin yönetici onayı gerekli.');
    const chapter = (await db.query<{ status: string; chapterNumber: number }>(
      'SELECT status,chapter_number AS "chapterNumber" FROM visual_story_chapters WHERE id=$1 AND book_id=$2 FOR UPDATE', [chapterId, bookId])).rows[0];
    if (!chapter) return fail(404, 'Bölüm bulunamadı.');
    if (input.status === 'published' && Number(chapter.chapterNumber) > FREE_CHAPTERS
      && !await hasBookUnlimitedChapters(db, bookId, owner.id)) {
      return fail(409, 'Bu kitap için sınırsız bölüm hakkı yönetici tarafından onaylanmalı.');
    }
    if (input.status === 'published') await validateChapter(db, chapterId, true);
    await db.query(`UPDATE visual_story_chapters SET status=$2,
      published_at=CASE WHEN $2='published' THEN coalesce(published_at,now()) ELSE published_at END,
      revision=revision+1,updated_at=now() WHERE id=$1`, [chapterId, input.status]);
    await db.query('UPDATE visual_story_books SET revision=revision+1,updated_at=now() WHERE id=$1', [bookId]);
  });
  res.json(SetVisualStoryChapterPublicationResponse.parse(await chapterJson(pool, bookId, chapterId, owner.id)));
}));

router.post('/visual-story-media', route(async (req, res) => {
  const owner = await requirePerson(req), input = parse(RequestVisualStoryMediaUploadBody, req.body);
  if (input.size > MAX_IMAGE_BYTES) return fail(400, 'Görsel en fazla 10 MB olabilir.');
  const mediaId = await transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`visual-story-media:${owner.id}`]);
    const quota = (await db.query<{ count: number; size: number }>(`SELECT count(*)::int AS count,coalesce(sum(size),0)::bigint AS size
      FROM visual_story_media WHERE owner_id=$1 AND created_at>now()-interval '24 hours'`, [owner.id])).rows[0];
    if (Number(quota.count) >= 200 || Number(quota.size) + input.size > 500 * 1024 * 1024) return fail(429, 'Bugünkü görsel yükleme sınırına ulaştın.');
    const id = randomUUID();
    await db.query('INSERT INTO visual_story_media(id,owner_id,purpose,content_type,size) VALUES($1,$2,$3,$4,$5)',
      [id, owner.id, input.purpose, input.contentType, input.size]);
    return id;
  });
  res.json(RequestVisualStoryMediaUploadResponse.parse({ id: mediaId, uploadUrl: await visualStoryUploadUrl(mediaId) }));
}));

router.post('/visual-story-media/:id/complete', route(async (req, res) => {
  const owner = await requirePerson(req), id = uuid(req.params.id);
  await transaction(async db => {
    const media = (await db.query<{ owner_id: string; ready: boolean; content_type: string; size: number; purpose: string }>(
      'SELECT owner_id,ready,content_type,size,purpose FROM visual_story_media WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!media || media.owner_id !== owner.id || media.purpose === 'receipt') return fail(404, 'Görsel bulunamadı.');
    if (media.ready) return;
    try {
      const source = visualStorySourceObject(id);
      const [metadata] = await source.getMetadata();
      if (Number(metadata.size) !== Number(media.size) || Number(media.size) < 1 || Number(media.size) > MAX_IMAGE_BYTES) throw new Error('size');
      const [bytes] = await source.download();
      const image = sharp(bytes, { failOn: 'error', limitInputPixels: 40_000_000, animated: false });
      const meta = await image.metadata();
      const actual = meta.format === 'jpeg' ? 'image/jpeg' : meta.format === 'png' ? 'image/png'
        : meta.format === 'webp' ? 'image/webp' : '';
      if (actual !== media.content_type || (meta.pages ?? 1) !== 1 || !meta.width || !meta.height) throw new Error('type');
      const sealed = await image.rotate().resize({ width: 1800, height: 2400, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 86, mozjpeg: true }).toBuffer();
      const hit = await checkAndRecordProhibitedImage(owner.id, 'book', sealed);
      if (hit) prohibitedImageFailure(hit.id);
      await visualStoryCanonicalObject(id).save(sealed, {
        resumable: false, contentType: 'image/jpeg', metadata: { cacheControl: 'private,max-age=0,no-store' },
      });
      const hash = createHash('sha256').update(sealed).digest('hex');
      await db.query(`UPDATE visual_story_media SET ready=true,sha256=$2,content_type='image/jpeg',size=$3
        WHERE id=$1`, [id, hash, sealed.length]);
      await source.delete().catch(() => {});
    } catch (error) {
      if (error instanceof CommunityError) throw error;
      if (error instanceof Error && error.message.startsWith('blocked:')) throw error;
      return fail(400, 'Görsel tamamlanmadı veya dosya geçersiz. JPEG, PNG ya da WebP yükle.');
    }
  });
  res.json(CompleteVisualStoryMediaUploadResponse.parse({ id, url: await visualStoryMediaAccessUrl(id) }));
}));

async function mediaAllowed(id: string, who: string | null, db: Db = pool) {
  const row = await db.query(`SELECT 1 FROM visual_story_media m WHERE m.id=$1 AND m.ready AND (
    m.owner_id=$2 OR EXISTS(SELECT 1 FROM visual_story_books b WHERE b.cover_media_id=m.id
      AND b.status='published' AND NOT b.moderation_hidden)
    OR EXISTS(SELECT 1 FROM visual_story_scenes s JOIN visual_story_chapters c ON c.id=s.chapter_id
      JOIN visual_story_books b ON b.id=c.book_id
      WHERE s.media_id=m.id AND c.status='published' AND b.status='published' AND NOT b.moderation_hidden
    ) )`, [id, who]);
  return !!row.rowCount;
}
router.get('/visual-story-media/:id/access', route(async (req, res) => {
  const id = uuid(req.params.id), who = viewer(req);
  if (!await mediaAllowed(id, who)) return fail(404, 'Görsel bulunamadı.');
  res.json(GetVisualStoryMediaAccessResponse.parse({ url: await visualStoryMediaAccessUrl(id) }));
}));
router.get('/visual-story-media/:id', route(async (req, res) => {
  const id = uuid(req.params.id), who = viewer(req);
  if (!await mediaAllowed(id, who)) return fail(404, 'Görsel bulunamadı.');
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private,no-store');
  const stream = visualStoryCanonicalObject(id).createReadStream();
  stream.on('error', () => { if (!res.headersSent) res.status(404).json({ error: 'Görsel bulunamadı.' }); else res.destroy(); });
  stream.pipe(res);
}));
router.delete('/visual-story-media/:id', route(async (req, res) => {
  const owner = await requirePerson(req), id = uuid(req.params.id);
  const deleted = await transaction(async db => {
    const media = (await db.query<{ ownerId: string }>(
      'SELECT owner_id AS "ownerId" FROM visual_story_media WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!media || media.ownerId !== owner.id) return fail(404, 'Görsel bulunamadı.');
    const referenced = await db.query(`SELECT 1 WHERE
      EXISTS(SELECT 1 FROM visual_story_scenes WHERE media_id=$1)
      OR EXISTS(SELECT 1 FROM visual_story_books WHERE cover_media_id=$1)
      OR EXISTS(SELECT 1 FROM visual_story_payments WHERE receipt_media_id=$1)`, [id]);
    if (referenced.rowCount) return fail(409, 'Bu görsel bir hikâyeye veya ödeme dekontuna bağlı. Önce bağlantısını kaldır.');
    await db.query('DELETE FROM visual_story_media WHERE id=$1', [id]);
    return true;
  });
  if (deleted) {
    await Promise.all([
      visualStorySourceObject(id).delete({ ignoreNotFound: true }).catch(() => {}),
      visualStoryCanonicalObject(id).delete({ ignoreNotFound: true }).catch(() => {}),
    ]);
  }
  res.status(204).end();
}));

router.post('/visual-story-payments', route(async (req, res) => {
  const owner = await requirePerson(req), input = parse(StartVisualStoryAccessPaymentBody, req.body);
  const result = await transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`visual-story-access-payment:${owner.id}`]);
    const replay = (await db.query<PaymentRow>(`${PAYMENT_SELECT} FROM visual_story_payments
      WHERE user_id=$1 AND client_id=$2`, [owner.id, input.clientId])).rows[0];
    if (replay) {
      if (replay.purpose !== 'creator_access') return fail(409, 'Bu istek anahtarı başka bir işlem için kullanılmış.');
      const bank = (await db.query<BankDetails>(
        'SELECT bank_name AS "bankName",iban,payee_name AS "payeeName",payment_description AS "paymentDescription" FROM visual_story_payments WHERE id=$1',
        [replay.id])).rows[0];
      return { payment: replay, bank };
    }
    if (await hasCreatorAccess(db, owner.id)) return fail(409, 'Görsel hikâye erişimin zaten açık.');
    const pending = (await db.query<PaymentRow>(`${PAYMENT_SELECT} FROM visual_story_payments
      WHERE user_id=$1 AND purpose='creator_access'
        AND status IN ('awaiting_payment','awaiting_receipt','under_review')
      ORDER BY created_at DESC,id DESC LIMIT 1`, [owner.id])).rows[0];
    if (pending) {
      const bank = (await db.query<BankDetails>(
        'SELECT bank_name AS "bankName",iban,payee_name AS "payeeName",payment_description AS "paymentDescription" FROM visual_story_payments WHERE id=$1',
        [pending.id])).rows[0];
      return { payment: pending, bank };
    }
    const settings = (await db.query<{ accessEnabled: boolean; priceTry: number | null }>(
      'SELECT access_enabled AS "accessEnabled",creator_access_price_try AS "priceTry" FROM visual_story_settings WHERE id=true FOR SHARE')).rows[0];
    if (!settings?.accessEnabled) return fail(409, 'Görsel hikâye erişimi şu anda kapalı.');
    if (!settings.priceTry || Number(settings.priceTry) < 1) return fail(409, 'Erişim ücretini yönetici henüz belirlemedi.');
    return createPayment(db, owner.id, input.clientId, 'creator_access', null, null, Number(settings.priceTry));
  });
  res.status(201).json(StartVisualStoryAccessPaymentResponse.parse(checkoutJson(result)));
}));

router.post('/visual-story-chapter-requests/:id/payment', route(async (req, res) => {
  const owner = await requirePerson(req), requestId = uuid(req.params.id);
  const input = parse(StartVisualStoryChapterPaymentBody, req.body);
  const result = await transaction(async db => {
    const request = (await db.query<{ id: string; bookId: string; requesterId: string; status: string;
      offeredPriceTry: number | null; offerExpiresAt: Date | null }>(
      `SELECT id,book_id AS "bookId",requester_id AS "requesterId",status,
        offered_price_try AS "offeredPriceTry",offer_expires_at AS "offerExpiresAt"
       FROM visual_story_chapter_requests WHERE id=$1 FOR UPDATE`, [requestId])).rows[0];
    if (!request || request.requesterId !== owner.id) return fail(404, 'Bölüm talebi bulunamadı.');
    const replay = (await db.query<PaymentRow>(`${PAYMENT_SELECT} FROM visual_story_payments
      WHERE user_id=$1 AND client_id=$2`, [owner.id, input.clientId])).rows[0];
    if (replay) {
      if (replay.purpose !== 'book_unlock' || replay.requestId !== requestId) return fail(409, 'Bu istek anahtarı başka bir işlem için kullanılmış.');
      const bank = (await db.query<BankDetails>(
        'SELECT bank_name AS "bankName",iban,payee_name AS "payeeName",payment_description AS "paymentDescription" FROM visual_story_payments WHERE id=$1',
        [replay.id])).rows[0];
      return { payment: replay, bank };
    }
    const pending = (await db.query<PaymentRow>(`${PAYMENT_SELECT} FROM visual_story_payments
      WHERE user_id=$1 AND purpose='book_unlock' AND request_id=$2
        AND status IN ('awaiting_payment','awaiting_receipt','under_review')
      ORDER BY created_at DESC,id DESC LIMIT 1`, [owner.id, requestId])).rows[0];
    if (pending) {
      if (request.offeredPriceTry == null || Number(pending.amountTry) !== Number(request.offeredPriceTry)) {
        return fail(409, 'Mevcut ödeme tutarı değişti; güncel teklif için yöneticiyle iletişime geç.');
      }
      const bank = (await db.query<BankDetails>(
        'SELECT bank_name AS "bankName",iban,payee_name AS "payeeName",payment_description AS "paymentDescription" FROM visual_story_payments WHERE id=$1',
        [pending.id])).rows[0];
      return { payment: pending, bank };
    }
    if (request.status !== 'offered' || !request.offeredPriceTry || !request.offerExpiresAt || request.offerExpiresAt <= new Date()) {
      return fail(409, 'Bu teklif artık kullanılamıyor.');
    }
    if (await hasBookUnlimitedChapters(db, request.bookId, owner.id)) return fail(409, 'Bu kitap için sınırsız bölüm hakkın zaten açık.');
    const result = await createPayment(db, owner.id, input.clientId, 'book_unlock', request.bookId, request.id, Number(request.offeredPriceTry));
    await db.query(`UPDATE visual_story_chapter_requests SET status='awaiting_payment' WHERE id=$1`, [request.id]);
    return result;
  });
  res.status(201).json(StartVisualStoryChapterPaymentResponse.parse(checkoutJson(result)));
}));

router.get('/visual-story-payments', route(async (req, res) => {
  const owner = await requirePerson(req);
  const rows = (await pool.query<PaymentRow>(`${PAYMENT_SELECT} FROM visual_story_payments
    WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100`, [owner.id])).rows;
  res.json(GetMyVisualStoryPaymentsResponse.parse(rows.map(paymentJson)));
}));

router.put('/visual-story-payments/:id/transfer', route(async (req, res) => {
  const owner = await requirePerson(req), id = uuid(req.params.id);
  const input = parse(UpdateVisualStoryPaymentTransferBody, req.body);
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  if (input.paymentDate > today) return fail(400, 'Ödeme tarihi ileri bir tarih olamaz.');
  const paymentDate = input.paymentDate.toISOString().slice(0, 10);
  const bankReference = text(input.bankReference, 120, 'Banka işlem numarası');
  if (!bankReference) return fail(400, 'Banka işlem numarasını yaz.');
  const result = await transaction(async db => {
    const row = (await db.query<{ userId: string; status: string; paymentDate: string | null; bankReference: string | null;
      receiptMediaId: string | null }>(
      'SELECT user_id AS "userId",status,payment_date AS "paymentDate",bank_reference AS "bankReference",receipt_media_id AS "receiptMediaId" FROM visual_story_payments WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!row || row.userId !== owner.id) return fail(404, 'Ödeme talebi bulunamadı.');
    if (row.paymentDate === paymentDate && row.bankReference === bankReference && row.status !== 'awaiting_payment') {
      return { payment: (await db.query<PaymentRow>(`${PAYMENT_SELECT} FROM visual_story_payments WHERE id=$1`, [id])).rows[0], oldMediaId: null };
    }
    if (!['awaiting_payment', 'awaiting_receipt'].includes(row.status)) return fail(409, 'Bu ödeme artık değiştirilemiyor.');
    const duplicate = await db.query(`SELECT 1 FROM visual_story_payments WHERE lower(bank_reference)=lower($1) AND id<>$2 LIMIT 1`,
      [bankReference, id]);
    if (duplicate.rowCount) return fail(409, 'Bu banka işlem numarası başka bir ödeme için kullanılmış.');
    const updated = (await db.query<PaymentRow>(`UPDATE visual_story_payments
      SET payment_date=$2,bank_reference=$3,status='awaiting_receipt',receipt_media_id=NULL,receipt_sha256=NULL
      WHERE id=$1 RETURNING id,purpose,book_id AS "bookId",request_id AS "requestId",amount_try AS "amountTry",
      reference_code AS "referenceCode",payment_date AS "paymentDate",bank_reference AS "bankReference",
      false AS "receiptReady",status,decision_reason AS "decisionReason",created_at AS "createdAt",
      submitted_at AS "submittedAt",decided_at AS "decidedAt"`, [id, paymentDate, bankReference])).rows[0];
    return { payment: updated, oldMediaId: row.receiptMediaId };
  });
  if (result.oldMediaId) await removeMediaIfUnused(pool, result.oldMediaId);
  res.json(UpdateVisualStoryPaymentTransferResponse.parse(paymentJson(result.payment)));
}));

router.post('/visual-story-payments/:id/receipt', route(async (req, res) => {
  const owner = await requirePerson(req), id = uuid(req.params.id);
  const input = parse(RequestVisualStoryReceiptUploadBody, req.body);
  if (input.size > MAX_RECEIPT_BYTES) return fail(400, 'Dekont en fazla 5 MB olabilir.');
  const result = await transaction(async db => {
    const payment = (await db.query<{ userId: string; status: string; receiptMediaId: string | null }>(
      'SELECT user_id AS "userId",status,receipt_media_id AS "receiptMediaId" FROM visual_story_payments WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!payment || payment.userId !== owner.id) return fail(404, 'Ödeme talebi bulunamadı.');
    if (payment.status !== 'awaiting_receipt') return fail(409, 'Ödeme tarihini ve banka işlem numarasını önce kaydet.');
    const existing = await db.query<{ id: string; contentType: string; size: number; purpose: string }>(
      'SELECT id,content_type AS "contentType",size,purpose FROM visual_story_media WHERE id=$1 AND owner_id=$2',
      [input.clientId, owner.id]);
    const foreign = existing.rowCount ? null : await db.query('SELECT 1 FROM visual_story_media WHERE id=$1', [input.clientId]);
    if (foreign?.rowCount) return fail(409, 'Dekont görseli kimliği kullanılamıyor.');
    if (existing.rowCount && (existing.rows[0].purpose !== 'receipt'
      || existing.rows[0].contentType !== input.contentType || Number(existing.rows[0].size) !== input.size)) {
      return fail(409, 'Dekont tekrar anahtarı farklı dosya için kullanılmış.');
    }
    if (!existing.rowCount) {
      await db.query(`INSERT INTO visual_story_media(id,owner_id,purpose,content_type,size)
        VALUES($1,$2,'receipt',$3,$4)`, [input.clientId, owner.id, input.contentType, input.size]);
    }
    await db.query('UPDATE visual_story_payments SET receipt_media_id=$2 WHERE id=$1', [id, input.clientId]);
    return { mediaId: input.clientId, oldMediaId: payment.receiptMediaId,
      ready: !!existing.rows[0] && !!(await db.query(
        'SELECT ready FROM visual_story_media WHERE id=$1 AND ready', [input.clientId])).rowCount };
  });
  if (result.oldMediaId && result.oldMediaId !== result.mediaId) await removeMediaIfUnused(pool, result.oldMediaId);
  res.json(RequestVisualStoryReceiptUploadResponse.parse({
    ready: result.ready,
    uploadUrl: result.ready ? null : await visualStoryUploadUrl(result.mediaId),
  }));
}));

router.post('/visual-story-payments/:id/receipt/complete', route(async (req, res) => {
  const owner = await requirePerson(req), id = uuid(req.params.id);
  const input = parse(CompleteVisualStoryReceiptUploadBody, req.body);
  const source = visualStorySourceObject(input.clientId);
  await transaction(async db => {
    const payment = (await db.query<{ userId: string; status: string; receiptMediaId: string | null }>(
      'SELECT user_id AS "userId",status,receipt_media_id AS "receiptMediaId" FROM visual_story_payments WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!payment || payment.userId !== owner.id) return fail(404, 'Ödeme talebi bulunamadı.');
    const media = (await db.query<{ contentType: string; size: number; ready: boolean; purpose: string }>(
      'SELECT content_type AS "contentType",size,ready,purpose FROM visual_story_media WHERE id=$1 AND owner_id=$2 FOR UPDATE',
      [input.clientId, owner.id])).rows[0];
    if (!media || media.purpose !== 'receipt' || payment.receiptMediaId !== input.clientId) return fail(404, 'Dekont bulunamadı.');
    if (media.ready) return;
    if (payment.status !== 'awaiting_receipt') return fail(409, 'Sonuçlandırılmış ödemeye dekont eklenemez.');
    if (Number(media.size) < 1 || Number(media.size) > MAX_RECEIPT_BYTES) return fail(400, 'Dekont boyutu geçersiz.');
    try {
      const [metadata] = await source.getMetadata();
      if (Number(metadata.size) !== Number(media.size)) throw new Error('size');
      const [bytes] = await source.download();
      const image = sharp(bytes, { failOn: 'error', limitInputPixels: 40_000_000, animated: false });
      const meta = await image.metadata();
      const actual = meta.format === 'jpeg' ? 'image/jpeg' : meta.format === 'png' ? 'image/png'
        : meta.format === 'webp' ? 'image/webp' : '';
      if (actual !== media.contentType || (meta.pages ?? 1) !== 1) throw new Error('type');
      const normalized = await image.rotate().resize({ width: 1600, height: 2400, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 88, mozjpeg: true }).toBuffer();
      const hash = createHash('sha256').update(normalized).digest('hex');
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`visual-story-receipt:${hash}`]);
      const duplicate = await db.query('SELECT 1 FROM visual_story_payments WHERE receipt_sha256=$1 AND id<>$2 LIMIT 1', [hash, id]);
      if (duplicate.rowCount) return fail(409, 'Bu dekont daha önce kullanılmış.');
      await visualStoryCanonicalObject(input.clientId).save(normalized, {
        resumable: false, contentType: 'image/jpeg', metadata: { cacheControl: 'private,max-age=0,no-store' },
      });
      await db.query(`UPDATE visual_story_media SET ready=true,content_type='image/jpeg',size=$2,sha256=$3 WHERE id=$1`,
        [input.clientId, normalized.length, hash]);
      await db.query(`UPDATE visual_story_payments SET receipt_sha256=$2,status='under_review',submitted_at=now()
        WHERE id=$1 AND status='awaiting_receipt'`, [id, hash]);
      await db.query(`UPDATE visual_story_chapter_requests SET status='under_review'
        WHERE id=(SELECT request_id FROM visual_story_payments WHERE id=$1) AND status='awaiting_payment'`, [id]);
      await source.delete().catch(() => {});
    } catch (error) {
      if (error instanceof CommunityError) throw error;
      if (error instanceof Error && error.message.startsWith('blocked:')) throw error;
      if ((error as { code?: string })?.code === '23505') return fail(409, 'Bu dekont daha önce kullanılmış.');
      return fail(400, 'Dekont tamamlanmadı veya resim biçimi geçersiz.');
    }
  });
  res.json(CompleteVisualStoryReceiptUploadResponse.parse({ ready: true }));
}));

router.post('/visual-stories/:id/chapter-requests', route(async (req, res) => {
  const owner = await requirePerson(req), bookId = uuid(req.params.id), input = parse(CreateVisualStoryChapterRequestBody, req.body);
  const request = await transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`visual-story-request:${bookId}:${owner.id}`]);
    await requireOwnedBook(db, bookId, owner.id, true);
    if (await hasBookUnlimitedChapters(db, bookId, owner.id)) return fail(409, 'Bu kitap için sınırsız bölüm hakkın zaten açık.');
    const book = (await db.query<{ ownerId: string; title: string; status: string; hidden: boolean }>(
      'SELECT owner_id AS "ownerId",title,status,moderation_hidden AS hidden FROM visual_story_books WHERE id=$1',
      [bookId])).rows[0];
    if (!book || book.ownerId !== owner.id || book.hidden) return fail(404, 'Görsel hikâye bulunamadı.');
    const setting = (await db.query<{ enabled: boolean }>(
      'SELECT chapter_requests_enabled AS enabled FROM visual_story_settings WHERE id=true')).rows[0];
    if (setting && !setting.enabled) return fail(409, 'Bu hikâye için yeni bölüm talepleri şu anda kapalı.');
    const chapterCount = Number((await db.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM visual_story_chapters WHERE book_id=$1`,
      [bookId])).rows[0]?.count ?? 0);
    if (chapterCount < FREE_CHAPTERS) return fail(409, 'Bölüm artırma talebi için önce ilk 15 bölümü oluştur.');
    const replay = (await db.query<{ id: string; bookId: string; requestedChapters: number; status: string;
      offeredChapters: number | null; offeredPriceTry: number | null; offerExpiresAt: Date | null;
      note: string; createdAt: Date; decidedAt: Date | null; decisionReason: string | null }>(
      `SELECT id,book_id AS "bookId",requested_chapters AS "requestedChapters",status,
        offered_chapters AS "offeredChapters",offered_price_try AS "offeredPriceTry",
        offer_expires_at AS "offerExpiresAt",note,created_at AS "createdAt",decided_at AS "decidedAt",
        decision_reason AS "decisionReason" FROM visual_story_chapter_requests
       WHERE requester_id=$1 AND client_id=$2`, [owner.id, input.clientId])).rows[0];
    if (replay) {
      if (replay.bookId !== bookId || Number(replay.requestedChapters) !== input.requestedChapters) {
        return fail(409, 'Bu istek anahtarı başka bir talep için kullanılmış.');
      }
      return { ...replay, bookTitle: book.title, requesterId: owner.id };
    }
    const id = randomUUID();
    const created = (await db.query(`INSERT INTO visual_story_chapter_requests(
        id,book_id,requester_id,client_id,requested_chapters,note)
      VALUES($1,$2,$3,$4,$5,$6)
      RETURNING id,book_id AS "bookId",requested_chapters AS "requestedChapters",status,
        offered_chapters AS "offeredChapters",offered_price_try AS "offeredPriceTry",
        offer_expires_at AS "offerExpiresAt",note,created_at AS "createdAt",decided_at AS "decidedAt",
        decision_reason AS "decisionReason"`,
    [id, bookId, owner.id, input.clientId, input.requestedChapters, text(input.note, 500, 'Not')])).rows[0];
    return { ...created, bookTitle: book.title, requesterId: owner.id };
  });
  res.status(201).json(CreateVisualStoryChapterRequestResponse.parse({
    ...request, offeredChapters: request.offeredChapters == null ? null : Number(request.offeredChapters),
    offeredPriceTry: request.offeredPriceTry == null ? null : Number(request.offeredPriceTry),
    offerExpiresAt: iso(request.offerExpiresAt), createdAt: iso(request.createdAt)!,
    decidedAt: iso(request.decidedAt), decisionReason: request.decisionReason ?? null,
  }));
}));

router.get('/visual-story-chapter-requests', route(async (req, res) => {
  const reader = await requirePerson(req);
  const rows = (await pool.query(`SELECT r.id,r.book_id AS "bookId",b.title AS "bookTitle",r.requester_id AS "requesterId",
      r.requested_chapters AS "requestedChapters",r.note,r.status,r.offered_chapters AS "offeredChapters",
      r.offered_price_try AS "offeredPriceTry",r.offer_expires_at AS "offerExpiresAt",r.decision_reason AS "decisionReason",
      r.created_at AS "createdAt",r.decided_at AS "decidedAt"
    FROM visual_story_chapter_requests r JOIN visual_story_books b ON b.id=r.book_id
    WHERE r.requester_id=$1 ORDER BY r.created_at DESC,r.id DESC LIMIT 100`, [reader.id])).rows;
  res.json(GetMyVisualStoryChapterRequestsResponse.parse(rows.map(row => ({
    ...row, requestedChapters: Number(row.requestedChapters),
    offeredChapters: row.offeredChapters == null ? null : Number(row.offeredChapters),
    offeredPriceTry: row.offeredPriceTry == null ? null : Number(row.offeredPriceTry),
    offerExpiresAt: iso(row.offerExpiresAt), createdAt: iso(row.createdAt)!,
    decidedAt: iso(row.decidedAt), decisionReason: row.decisionReason ?? null,
  }))));
}));

router.put('/visual-story-scenes/:id/like', route(async (req, res) => {
  const user = await requirePerson(req), id = uuid(req.params.id), input = parse(SetVisualStorySceneLikeBody, req.body);
  const state = await transaction(async db => {
    const scene = (await db.query<{ bookId: string; chapterId: string; ownerId: string; number: number; status: string }>(
      `SELECT b.id AS "bookId",c.id AS "chapterId",b.owner_id AS "ownerId",c.chapter_number AS number,c.status
       FROM visual_story_scenes s JOIN visual_story_chapters c ON c.id=s.chapter_id
       JOIN visual_story_books b ON b.id=c.book_id WHERE s.id=$1 AND b.status='published' AND NOT b.moderation_hidden`, [id])).rows[0];
    if (!scene || scene.status !== 'published') return fail(404, 'Sahne bulunamadı.');
    await assertDirectContactOpen(db, user.id, scene.ownerId);
    await assertCanCommunicate(db, user.id);
    if (input.liked) await db.query('INSERT INTO visual_story_scene_likes(scene_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [id, user.id]);
    else await db.query('DELETE FROM visual_story_scene_likes WHERE scene_id=$1 AND user_id=$2', [id, user.id]);
    if (input.liked && scene.ownerId !== user.id) {
      await notifyVisualStory(db, scene.ownerId, user.id, 'visual_story_like',
        `visual-story-like:${id}:${user.id}`, scene.bookId, scene.chapterId, 'Beğenini sahneye bıraktı.');
    }
    return {
      liked: input.liked,
      likeCount: Number((await db.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM visual_story_scene_likes WHERE scene_id=$1
          AND ${directContactOpenSql('$2', 'user_id')}`, [id, user.id])).rows[0].count),
    };
  });
  res.json(SetVisualStorySceneLikeResponse.parse(state));
}));

async function readableScene(db: Db, sceneId: string, userId: string) {
  const row = (await db.query<{ sceneId: string; chapterId: string; chapterNumber: number; bookId: string; ownerId: string }>(
    `SELECT s.id AS "sceneId",c.id AS "chapterId",c.chapter_number AS "chapterNumber",b.id AS "bookId",b.owner_id AS "ownerId"
     FROM visual_story_scenes s JOIN visual_story_chapters c ON c.id=s.chapter_id
     JOIN visual_story_books b ON b.id=c.book_id
     WHERE s.id=$1 AND c.status='published' AND b.status='published' AND NOT b.moderation_hidden`,
  [sceneId])).rows[0];
  if (!row) return fail(404, 'Sahne bulunamadı.');
  return row;
}
async function commentPage(db: Db, sceneId: string, userId: string, parentId: string | null, cursorValue: unknown) {
  const cursor = storyCursor(cursorValue, 'newest');
  const rows = (await db.query(`SELECT c.id,c.scene_id AS "sceneId",c.author_id AS "authorId",
      u.nickname,u.avatar,c.body,c.parent_id AS "parentId",c.deleted_at AS "deletedAt",c.created_at AS "createdAt",
      to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorDate",
      (SELECT count(*)::int FROM visual_story_scene_comments replies
        WHERE replies.parent_id=c.id AND NOT replies.moderation_hidden
          AND ${directContactOpenSql('$3', 'replies.author_id')}) AS "replyCount",
      coalesce((SELECT json_agg(json_build_object('reaction',r.reaction,'count',r.count,'selected',r.selected) ORDER BY r.reaction)
        FROM (SELECT reaction,count(*)::int AS count,bool_or(user_id=$3) AS selected
          FROM visual_story_comment_reactions WHERE comment_id=c.id
            AND ${directContactOpenSql('$3', 'user_id')} GROUP BY reaction) r), '[]'::json) AS reactions
    FROM visual_story_scene_comments c JOIN community_users u ON u.id=c.author_id
    WHERE c.scene_id=$1 AND c.parent_id IS NOT DISTINCT FROM $2::uuid AND NOT c.moderation_hidden
      AND ${directContactOpenSql('$3', 'c.author_id')}
      AND ($4::timestamptz IS NULL OR (c.created_at,c.id)<($4::timestamptz,$5::uuid))
    ORDER BY c.created_at DESC,c.id DESC LIMIT $6`, [sceneId, parentId, userId, cursor.date, cursor.id, MAX_PAGE + 1])).rows;
  const items = rows.slice(0, MAX_PAGE).map(row => ({
    id: row.id, sceneId: row.sceneId, author: { id: row.authorId, nickname: row.nickname, avatar: row.avatar },
    body: row.deletedAt ? '' : row.body, parentId: row.parentId, deleted: !!row.deletedAt,
    createdAt: iso(row.createdAt)!, replyCount: Number(row.replyCount), reactions: row.reactions,
  }));
  const last = rows[MAX_PAGE - 1];
  return { items, nextCursor: rows.length > MAX_PAGE && last ? `${last.cursorDate}|${last.id}` : null };
}

router.get('/visual-story-scenes/:id/comments', route(async (req, res) => {
  const user = await requirePerson(req), sceneId = uuid(req.params.id);
  await readableScene(pool, sceneId, user.id);
  const query = parse(GetVisualStorySceneCommentsQueryParams, req.query);
  let parentId: string | null = query.parentId ?? null;
  if (parentId) {
    const parent = await pool.query<{ author_id: string }>('SELECT author_id FROM visual_story_scene_comments WHERE id=$1 AND scene_id=$2 AND NOT moderation_hidden',
      [parentId, sceneId]);
    if (!parent.rowCount) return fail(404, 'Yorum bulunamadı.');
    await assertDirectContactOpen(pool, user.id, parent.rows[0].author_id);
  }
  const scene = await readableScene(pool, sceneId, user.id);
  await assertDirectContactOpen(pool, user.id, scene.ownerId);
  res.json(GetVisualStorySceneCommentsResponse.parse(await commentPage(pool, sceneId, user.id, parentId, query.cursor)));
}));

router.post('/visual-story-scenes/:id/comments', route(async (req, res) => {
  const user = await requirePerson(req), sceneId = uuid(req.params.id), input = parse(AddVisualStorySceneCommentBody, req.body);
  const result = await transaction(async db => {
    const scene = await readableScene(db, sceneId, user.id);
    await assertDirectContactOpen(db, user.id, scene.ownerId);
    await assertCanCommunicate(db, user.id);
    const body = text(input.body, 1000, 'Yorum');
    if (!body) return fail(400, 'Yorum yaz.');
    const replay = (await db.query<{ id: string; sceneId: string; body: string; parentId: string | null }>(
        'SELECT id,scene_id AS "sceneId",body,parent_id AS "parentId" FROM visual_story_scene_comments WHERE author_id=$1 AND client_id=$2',
      [user.id, input.clientId])).rows[0];
    if (replay) {
      if (replay.sceneId !== sceneId || replay.body !== body || replay.parentId !== input.parentId) return fail(409, 'Bu yorum anahtarı başka bir içerik için kullanılmış.');
      return replay.id;
    }
    if (input.parentId) {
      const parent = (await db.query<{ sceneId: string; parentId: string | null }>(
        'SELECT scene_id AS "sceneId",parent_id AS "parentId" FROM visual_story_scene_comments WHERE id=$1 AND NOT moderation_hidden',
        [input.parentId])).rows[0];
      if (!parent || parent.sceneId !== sceneId) return fail(404, 'Yanıtlanacak yorum bulunamadı.');
      const parentOwner = (await db.query<{ authorId: string }>(
        'SELECT author_id AS "authorId" FROM visual_story_scene_comments WHERE id=$1', [input.parentId])).rows[0]?.authorId;
      if (parentOwner) await assertDirectContactOpen(db, user.id, parentOwner);
      let depth = 1, ancestor = parent.parentId;
      while (ancestor) {
        depth++;
        if (depth >= 3) return fail(409, 'Yanıt derinliği en fazla üç düzey olabilir.');
        ancestor = (await db.query<{ parentId: string | null }>(
          'SELECT parent_id AS "parentId" FROM visual_story_scene_comments WHERE id=$1', [ancestor])).rows[0]?.parentId ?? null;
      }
    }
    const id = randomUUID();
    await db.query(`INSERT INTO visual_story_scene_comments(id,scene_id,author_id,client_id,parent_id,body)
      VALUES($1,$2,$3,$4,$5,$6)`, [id, sceneId, user.id, input.clientId, input.parentId, body]);
    if (scene.ownerId !== user.id) {
      await notifyVisualStory(db, scene.ownerId, user.id, 'visual_story_comment',
        `visual-story-comment:${id}`, scene.bookId, scene.chapterId, 'Görsel hikâyene yeni bir sahne yorumu geldi.');
    }
    if (input.parentId) {
      const parentOwner = (await db.query<{ authorId: string }>(
        'SELECT author_id AS "authorId" FROM visual_story_scene_comments WHERE id=$1', [input.parentId])).rows[0]?.authorId;
      if (parentOwner && parentOwner !== user.id && parentOwner !== scene.ownerId) {
        await notifyVisualStory(db, parentOwner, user.id, 'visual_story_reply',
          `visual-story-reply:${id}`, scene.bookId, scene.chapterId, 'Sahne yorumuna yeni bir yanıt geldi.');
      }
    }
    return id;
  });
  const page = await commentPage(pool, sceneId, user.id, input.parentId, null);
  const comment = page.items.find(item => item.id === result);
  if (!comment) return fail(500, 'Yorum kaydedildi ancak gösterilemedi. Yeniden yükle.');
  res.status(201).json(AddVisualStorySceneCommentResponse.parse(comment));
}));

router.patch('/visual-story-comments/:id', route(async (req, res) => {
  const user = await requirePerson(req), id = uuid(req.params.id);
  const input = parse(EditVisualStoryCommentBody, req.body);
  const body = text(input.body, 1000, 'Yorum');
  if (!body) return fail(400, 'Yorum yaz.');
  const row = await transaction(async db => {
    const comment = (await db.query<{ authorId: string; deletedAt: Date | null; sceneId: string }>(
      'SELECT author_id AS "authorId",deleted_at AS "deletedAt",scene_id AS "sceneId" FROM visual_story_scene_comments WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!comment || comment.authorId !== user.id || comment.deletedAt) return fail(404, 'Yorum bulunamadı.');
    await readableScene(db, comment.sceneId, user.id);
    await db.query('UPDATE visual_story_scene_comments SET body=$2,updated_at=now() WHERE id=$1', [id, body]);
    return comment.sceneId;
  });
  const comment = (await commentPage(pool, row, user.id, null, null)).items.find(item => item.id === id);
  res.json(EditVisualStoryCommentResponse.parse(comment));
}));

router.delete('/visual-story-comments/:id', route(async (req, res) => {
  const user = await requirePerson(req), id = uuid(req.params.id);
  const sceneId = await transaction(async db => {
    const row = (await db.query<{ authorId: string; sceneId: string; deletedAt: Date | null }>(
      'SELECT author_id AS "authorId",scene_id AS "sceneId",deleted_at AS "deletedAt" FROM visual_story_scene_comments WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!row || row.authorId !== user.id) return fail(404, 'Yorum bulunamadı.');
    if (!row.deletedAt) await db.query(`UPDATE visual_story_scene_comments SET body='',deleted_at=now(),updated_at=now() WHERE id=$1`, [id]);
    return row.sceneId;
  });
  const comment = (await commentPage(pool, sceneId, user.id, null, null)).items.find(item => item.id === id);
  if (!comment) return fail(404, 'Yorum bulunamadı.');
  res.json(DeleteVisualStoryCommentResponse.parse(comment));
}));

router.put('/visual-story-comments/:id/reaction', route(async (req, res) => {
  const user = await requirePerson(req), id = uuid(req.params.id), input = parse(SetVisualStoryCommentReactionBody, req.body);
  const row = await transaction(async db => {
    const comment = (await db.query<{ sceneId: string; deletedAt: Date | null; authorId: string }>(
      'SELECT scene_id AS "sceneId",deleted_at AS "deletedAt",author_id AS "authorId" FROM visual_story_scene_comments WHERE id=$1 AND NOT moderation_hidden', [id])).rows[0];
    if (!comment || comment.deletedAt) return fail(404, 'Yorum bulunamadı.');
    const scene = await readableScene(db, comment.sceneId, user.id);
    await assertDirectContactOpen(db, user.id, scene.ownerId);
    await assertDirectContactOpen(db, user.id, comment.authorId);
    await assertCanCommunicate(db, user.id);
    if (input.reaction === null) await db.query('DELETE FROM visual_story_comment_reactions WHERE comment_id=$1 AND user_id=$2', [id, user.id]);
    else {
      if (!COMMENT_REACTIONS.includes(input.reaction)) return fail(400, 'Tepki geçersiz.');
      await db.query('DELETE FROM visual_story_comment_reactions WHERE comment_id=$1 AND user_id=$2 AND reaction<>$3',
        [id, user.id, input.reaction]);
      await db.query('INSERT INTO visual_story_comment_reactions(comment_id,user_id,reaction) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
        [id, user.id, input.reaction]);
    }
    return comment.sceneId;
  });
  const comment = (await commentPage(pool, row, user.id, null, null)).items.find(item => item.id === id);
  res.json(SetVisualStoryCommentReactionResponse.parse(comment));
}));

router.post('/visual-story-chapters/:id/read', route(async (req, res) => {
  const user = await requirePerson(req), chapterId = uuid(req.params.id);
  const data = await transaction(async db => {
    const row = (await db.query<{ bookId: string; ownerId: string; chapterNumber: number; status: string }>(
      `SELECT c.book_id AS "bookId",b.owner_id AS "ownerId",c.chapter_number AS "chapterNumber",c.status
       FROM visual_story_chapters c JOIN visual_story_books b ON b.id=c.book_id
       WHERE c.id=$1 AND b.status='published' AND NOT b.moderation_hidden`, [chapterId])).rows[0];
    if (!row || row.status !== 'published') return fail(404, 'Bölüm bulunamadı.');
    if (row.ownerId !== user.id) await db.query(
      'INSERT INTO visual_story_chapter_reads(chapter_id,reader_id) VALUES($1,$2) ON CONFLICT DO NOTHING',
      [chapterId, user.id]);
    const counts = (await db.query<{ uniqueReaders: number; sceneLikes: number; comments: number }>(
      `SELECT (SELECT count(*)::int FROM visual_story_chapter_reads WHERE chapter_id=$1) AS "uniqueReaders",
        (SELECT count(*)::int FROM visual_story_scene_likes l JOIN visual_story_scenes s ON s.id=l.scene_id WHERE s.chapter_id=$1) AS "sceneLikes",
        (SELECT count(*)::int FROM visual_story_scene_comments c JOIN visual_story_scenes s ON s.id=c.scene_id
          WHERE s.chapter_id=$1 AND NOT c.moderation_hidden AND c.deleted_at IS NULL) AS comments`, [chapterId])).rows[0];
    return { chapterId, uniqueReaders: Number(counts.uniqueReaders), sceneLikes: Number(counts.sceneLikes), comments: Number(counts.comments) };
  });
  res.json(RecordVisualStoryChapterReadResponse.parse(data));
}));

router.get('/share/visual-stories/:id', route(async (req, res) => {
  const id = uuid(req.params.id);
  const story = await bookJson(pool, id, null);
  if (!story || story.status !== 'published' || story.moderationHidden) return fail(404, 'Görsel hikâye bulunamadı.');
  const chapterId = req.query.chapterId ? uuid(req.query.chapterId) : null;
  const chapter = chapterId ? (await pool.query<{ title: string }>(
    `SELECT title FROM visual_story_chapters WHERE id=$1 AND book_id=$2 AND status='published'`,
    [chapterId, id])).rows[0] : null;
  if (chapterId && !chapter) return fail(404, 'Bölüm bulunamadı.');
  const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]!);
  const title = escapeHtml(chapter ? `${story.title} · ${chapter.title}` : story.title);
  const description = escapeHtml(story.description.slice(0, 250));
  const canonical = `${PUBLIC_WEB_ORIGIN}/gorsel-hikaye/${id}${chapterId ? `?bolum=${chapterId}` : ''}`;
  const image = story.coverMediaId ? `${PUBLIC_WEB_ORIGIN}/api/visual-story-media/${story.coverMediaId}` : '';
  const html = `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta property="og:type" content="article"><meta property="og:title" content="${title}"><meta property="og:description" content="${description}"><meta property="og:url" content="${canonical}">${image ? `<meta property="og:image" content="${image}">` : ''}<meta http-equiv="refresh" content="0;url=${canonical}"><title>${title} · Afilli</title></head><body><a href="${canonical}">Afilli’de hikâyeyi aç</a></body></html>`;
  res.set({ 'Cache-Control': 'public, max-age=60, stale-while-revalidate=300', 'X-Robots-Tag': 'noindex, nofollow' }).type('html').send(html);
}));

export default router;
