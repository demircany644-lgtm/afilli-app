import { Router, type IRouter } from 'express';
import {
  DecideAdminVisualStoryPaymentBody, DecideAdminVisualStoryPaymentResponse, GetAdminVisualStoriesQueryParams,
  GetAdminVisualStoriesResponse, GetAdminVisualStoryChapterRequestsQueryParams,
  GetAdminVisualStoryChapterRequestsResponse, GetAdminVisualStoryEventsQueryParams,
  GetAdminVisualStoryEventsResponse, GetAdminVisualStoryPaymentReceiptResponse,
  GetAdminVisualStoryPaymentsQueryParams,
  GetAdminVisualStoryPaymentsResponse, GetAdminVisualStorySettingsResponse,
  ModerateVisualStoryBookBody, ModerateVisualStoryBookResponse,
  ModerateVisualStoryCommentBody, ModerateVisualStoryCommentResponse,
  OfferAdminVisualStoryChapterRequestBody, OfferAdminVisualStoryChapterRequestResponse,
  UpdateAdminVisualStorySettingsBody, UpdateAdminVisualStorySettingsResponse,
} from '@workspace/api-zod';
import { pool, type PoolClient } from '@workspace/db';
import { adminActor, adminWrite, audit, reasonText } from '../lib/admin';
import { route, parse, fail, uuid } from '../lib/community';
import { visualStoryMediaAccessUrl } from '../lib/bulletin-storage';

const router: IRouter = Router();
const PAGE_SIZE = 25;
const FREE_CHAPTERS = 15;

function iso(value: Date | string | null | undefined) {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
function validIban(value: string) {
  const iban = value.replace(/\s+/g, '').toUpperCase();
  if (!/^TR\d{24}$/.test(iban)) return false;
  let remainder = 0;
  for (const char of `${iban.slice(4)}${iban.slice(0, 4)}`) {
    const digits = char >= 'A' && char <= 'Z' ? String(char.charCodeAt(0) - 55) : char;
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}
async function writeEvent(db: PoolClient, actor: string, action: string,
  targetType: string, targetId: string, reason: string, details: unknown) {
  await db.query(`INSERT INTO visual_story_admin_events(actor_id,action,target_type,target_id,reason,details)
    VALUES($1,$2,$3,$4,$5,$6::jsonb)`, [actor, action, targetType, targetId, reason, JSON.stringify(details)]);
  await audit(db, actor, `visual_story.${action}`, targetType, targetId, reason, details);
}
async function notifyUser(db: PoolClient, recipient: string, actor: string, event: string,
  bookId: string | null, body: string) {
  await db.query(`INSERT INTO social_notifications(
      recipient_id,actor_id,kind,event_key,visual_story_book_id,notification_body)
  VALUES($1,$2,'visual_story_payment',$3,$4,$5) ON CONFLICT(recipient_id,event_key) DO NOTHING`,
  [recipient, actor, event, bookId, body]);
}
async function settingsJson(db: typeof pool | PoolClient = pool) {
  const [settings, bank] = await Promise.all([
    db.query<{ creatorAccessPriceTry: number | null; accessEnabled: boolean;
      chapterRequestsEnabled: boolean; updatedAt: Date }>(
      `SELECT creator_access_price_try AS "creatorAccessPriceTry",access_enabled AS "accessEnabled",
        chapter_requests_enabled AS "chapterRequestsEnabled",updated_at AS "updatedAt"
       FROM visual_story_settings WHERE id=true`),
    db.query<{ bankName: string; iban: string; payeeName: string; paymentDescription: string }>(
      `SELECT bank_name AS "bankName",iban,payee_name AS "payeeName",payment_description AS "paymentDescription"
       FROM community_chat_membership_settings WHERE id=true`),
  ]);
  const config = settings.rows[0];
  const account = bank.rows[0];
  const hasBank = !!account?.bankName.trim() && !!account.payeeName.trim() && validIban(account.iban);
  return {
    creatorAccessPriceTry: config?.creatorAccessPriceTry == null ? null : Number(config.creatorAccessPriceTry),
    accessEnabled: !!config?.accessEnabled,
    chapterRequestsEnabled: config?.chapterRequestsEnabled ?? true,
    checkoutAvailable: !!config?.accessEnabled && Number(config?.creatorAccessPriceTry) > 0 && hasBank,
    bankName: account?.bankName ?? '', iban: account?.iban ?? '', payeeName: account?.payeeName ?? '',
    paymentDescription: account?.paymentDescription ?? '',
    updatedAt: iso(config?.updatedAt) ?? new Date(0).toISOString(),
  };
}
async function bookForAdmin(id: string) {
  const row = (await pool.query<{ id: string; ownerId: string; authorNickname: string; authorAvatar: string | null;
    title: string; description: string; categories: string[]; coverMediaId: string | null; status: string;
    revision: number; moderationHidden: boolean; publishedAt: Date | null; createdAt: Date; updatedAt: Date }>(
    `SELECT b.id,b.owner_id AS "ownerId",u.nickname AS "authorNickname",u.avatar AS "authorAvatar",
      b.title,b.description,b.categories,b.cover_media_id AS "coverMediaId",b.status,b.revision,
      b.moderation_hidden AS "moderationHidden",b.published_at AS "publishedAt",
      b.created_at AS "createdAt",b.updated_at AS "updatedAt"
     FROM visual_story_books b JOIN community_users u ON u.id=b.owner_id WHERE b.id=$1`, [id])).rows[0];
  if (!row) return null;
  const chapters = (await pool.query(`SELECT c.id,c.chapter_number AS "chapterNumber",c.title,c.status,
      c.published_at AS "publishedAt"
    FROM visual_story_chapters c WHERE c.book_id=$1 ORDER BY c.chapter_number`, [id])).rows;
  const creatorHasAccess = !!(await pool.query(
    'SELECT 1 FROM visual_story_creator_access WHERE user_id=$1', [row.ownerId])).rowCount;
  const hasUnlimitedAccess = !!(await pool.query(
    'SELECT 1 FROM visual_story_book_access WHERE book_id=$1 AND user_id=$2', [id, row.ownerId])).rowCount;
  const coverUrl = row.coverMediaId ? await visualStoryMediaAccessUrl(row.coverMediaId) : null;
  return {
    id: row.id, ownerId: row.ownerId, authorNickname: row.authorNickname, authorAvatar: row.authorAvatar,
    title: row.title, description: row.description, categories: row.categories ?? [],
    coverMediaId: row.coverMediaId, coverUrl,
    status: row.status, revision: Number(row.revision), chapterCount: chapters.filter(c => c.status === 'published').length,
    chapters: chapters.map(chapter => ({
      id: chapter.id, chapterNumber: Number(chapter.chapterNumber), title: chapter.title, status: chapter.status,
      readable: true, requiresPayment: false, publishedAt: iso(chapter.publishedAt),
    })),
    freeChapterLimit: FREE_CHAPTERS, creatorHasAccess, hasUnlimitedAccess,
    publishedAt: iso(row.publishedAt), createdAt: iso(row.createdAt)!, updatedAt: iso(row.updatedAt)!,
    moderationHidden: row.moderationHidden,
  };
}
const PAYMENT_SELECT = `SELECT p.id,p.user_id AS "userId",u.nickname,p.purpose,p.book_id AS "bookId",
  p.request_id AS "requestId",p.amount_try AS "amountTry",p.reference_code AS "referenceCode",
  p.payment_date AS "paymentDate",p.bank_reference AS "bankReference",
  (p.receipt_media_id IS NOT NULL AND EXISTS(SELECT 1 FROM visual_story_media m
    WHERE m.id=p.receipt_media_id AND m.ready)) AS "receiptReady",
  p.receipt_media_id AS "receiptMediaId",p.status,p.decision_reason AS "decisionReason",
  p.created_at AS "createdAt",p.submitted_at AS "submittedAt",p.decided_at AS "decidedAt",
  coalesce(b.title,'') AS "bookTitle" FROM visual_story_payments p
  JOIN community_users u ON u.id=p.user_id LEFT JOIN visual_story_books b ON b.id=p.book_id`;

router.get('/admin/visual-stories/settings', route(async (req, res) => {
  await adminActor(req);
  res.json(GetAdminVisualStorySettingsResponse.parse(await settingsJson()));
}));

router.put('/admin/visual-stories/settings', route(async (req, res) => {
  const input = parse(UpdateAdminVisualStorySettingsBody, req.body);
  const reason = reasonText((req.body as { reason?: string }).reason ?? '');
  if (input.accessEnabled && !input.creatorAccessPriceTry) return fail(400, 'Erişimi açmadan önce bir defalık ücreti belirle.');
  await adminWrite(req, true, async (db, actor) => {
    const before = await settingsJson(db);
    await db.query(`INSERT INTO visual_story_settings(
        id,creator_access_price_try,access_enabled,chapter_requests_enabled,updated_by,updated_at)
      VALUES(true,$1,$2,$3,$4,now()) ON CONFLICT(id) DO UPDATE SET
        creator_access_price_try=excluded.creator_access_price_try,
        access_enabled=excluded.access_enabled,chapter_requests_enabled=excluded.chapter_requests_enabled,
        updated_by=excluded.updated_by,updated_at=now()`,
    [input.creatorAccessPriceTry, input.accessEnabled, input.chapterRequestsEnabled, actor.id]);
    await writeEvent(db, actor.id, 'settings_updated', 'visual_story_settings', 'access', reason,
      { before: { creatorAccessPriceTry: before.creatorAccessPriceTry, accessEnabled: before.accessEnabled,
        chapterRequestsEnabled: before.chapterRequestsEnabled },
      after: input });
  });
  res.json(UpdateAdminVisualStorySettingsResponse.parse(await settingsJson()));
}));

router.get('/admin/visual-story-payments', route(async (req, res) => {
  await adminActor(req);
  const query = parse(GetAdminVisualStoryPaymentsQueryParams, req.query);
  const offset = Number(query.offset ?? 0), status = query.status ?? null;
  const rows = (await pool.query(`${PAYMENT_SELECT}
    WHERE ($1::text IS NULL OR p.status=$1)
    ORDER BY p.created_at DESC,p.id DESC LIMIT $2 OFFSET $3`, [status, PAGE_SIZE, offset])).rows;
  const total = Number((await pool.query(
    'SELECT count(*)::int AS count FROM visual_story_payments WHERE $1::text IS NULL OR status=$1', [status])).rows[0].count);
  const items = await Promise.all(rows.map(async row => ({
    id: row.id, purpose: row.purpose, bookId: row.bookId, requestId: row.requestId,
    amountTry: Number(row.amountTry), referenceCode: row.referenceCode, paymentDate: row.paymentDate,
    bankReference: row.bankReference, receiptReady: !!row.receiptReady, status: row.status,
    decisionReason: row.decisionReason, createdAt: iso(row.createdAt)!,
    submittedAt: iso(row.submittedAt), decidedAt: iso(row.decidedAt),
    userId: row.userId, nickname: row.nickname,
    purposeLabel: row.purpose === 'creator_access' ? 'Yazar erişim ücreti' : 'Kitap bölümü erişimi',
    bookTitle: row.bookId ? row.bookTitle : null,
    receiptUrl: row.receiptReady && row.receiptMediaId ? await visualStoryMediaAccessUrl(row.receiptMediaId) : null,
  })));
  res.json(GetAdminVisualStoryPaymentsResponse.parse({
    items, total, nextOffset: offset + PAGE_SIZE < total ? offset + PAGE_SIZE : null,
  }));
}));

router.get('/admin/visual-story-payments/:id/receipt', route(async (req, res) => {
  await adminActor(req);
  const id = uuid(req.params.id);
  const row = (await pool.query<{ receiptMediaId: string | null; ready: boolean }>(
    `SELECT p.receipt_media_id AS "receiptMediaId",m.ready
     FROM visual_story_payments p LEFT JOIN visual_story_media m ON m.id=p.receipt_media_id WHERE p.id=$1`, [id])).rows[0];
  if (!row?.receiptMediaId || !row.ready) return fail(404, 'Dekont bulunamadı.');
  res.json(GetAdminVisualStoryPaymentReceiptResponse.parse({ url: await visualStoryMediaAccessUrl(row.receiptMediaId) }));
}));

router.post('/admin/visual-story-payments/:id/decision', route(async (req, res) => {
  const id = uuid(req.params.id), input = parse(DecideAdminVisualStoryPaymentBody, req.body);
  const reason = reasonText(input.reason);
  const result = await adminWrite(req, false, async (db, actor) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`visual-story-payment:${id}`]);
    const row = (await db.query<{ userId: string; purpose: string; bookId: string | null; requestId: string | null;
      status: string; amountTry: number; receiptMediaId: string | null; receiptReady: boolean }>(
      `SELECT p.user_id AS "userId",p.purpose,p.book_id AS "bookId",p.request_id AS "requestId",
        p.status,p.amount_try AS "amountTry",p.receipt_media_id AS "receiptMediaId",m.ready AS "receiptReady"
       FROM visual_story_payments p LEFT JOIN visual_story_media m ON m.id=p.receipt_media_id
       WHERE p.id=$1 FOR UPDATE OF p`, [id])).rows[0];
    if (!row) return fail(404, 'Ödeme bulunamadı.');
    if (row.status !== 'under_review' || !row.receiptMediaId || !row.receiptReady) return fail(409, 'Ödeme onayı için incelenebilir bir dekont gerekli.');
    if (input.decision === 'approve') {
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        row.purpose === 'creator_access' ? `visual-story-access:${row.userId}` : `visual-story-book-access:${row.bookId}:${row.userId}`,
      ]);
      if (row.purpose === 'creator_access') {
        const existing = await db.query('SELECT 1 FROM visual_story_creator_access WHERE user_id=$1', [row.userId]);
        if (existing.rowCount) return fail(409, 'Kullanıcının görsel hikâye erişimi zaten açık.');
        await db.query('INSERT INTO visual_story_creator_access(user_id,payment_id) VALUES($1,$2)', [row.userId, id]);
      } else {
        const owner = (await db.query<{ ownerId: string; requesterId: string | null }>(
          `SELECT b.owner_id AS "ownerId",r.requester_id AS "requesterId"
           FROM visual_story_books b LEFT JOIN visual_story_chapter_requests r ON r.id=$2
           WHERE b.id=$1 FOR UPDATE OF b`, [row.bookId, row.requestId])).rows[0];
        if (!owner || owner.ownerId !== row.userId || owner.requesterId !== row.userId) {
          return fail(409, 'Bölüm ödemesi ilgili kitabın sahibine bağlı değil.');
        }
        const existing = await db.query('SELECT 1 FROM visual_story_book_access WHERE book_id=$1 AND user_id=$2', [row.bookId, row.userId]);
        if (existing.rowCount) return fail(409, 'Bu kullanıcı için bu kitapta erişim zaten açık.');
        await db.query('INSERT INTO visual_story_book_access(book_id,user_id,payment_id) VALUES($1,$2,$3)',
          [row.bookId, row.userId, id]);
      }
      await db.query(`UPDATE visual_story_payments SET status='approved',decision_reason=$2,decided_by=$3,decided_at=now() WHERE id=$1`,
        [id, reason, actor.id]);
      if (row.requestId) {
        await db.query(`UPDATE visual_story_chapter_requests SET status='approved',decision_reason=$2,decided_by=$3,decided_at=now()
          WHERE id=$1`, [row.requestId, reason, actor.id]);
      }
    } else {
      await db.query(`UPDATE visual_story_payments SET status='rejected',decision_reason=$2,decided_by=$3,decided_at=now() WHERE id=$1`,
        [id, reason, actor.id]);
      if (row.requestId) {
        await db.query(`UPDATE visual_story_chapter_requests SET status='rejected',decision_reason=$2,decided_by=$3,decided_at=now()
          WHERE id=$1`, [row.requestId, reason, actor.id]);
      }
    }
    const action = input.decision === 'approve' ? 'payment_approved' : 'payment_rejected';
    await writeEvent(db, actor.id, action, 'visual_story_payment', id, reason, {
      userId: row.userId, purpose: row.purpose, bookId: row.bookId, requestId: row.requestId,
      amountTry: Number(row.amountTry), decision: input.decision,
    });
    await notifyUser(db, row.userId, actor.id, `visual-story-payment:${id}:${input.decision}`, row.bookId,
      input.decision === 'approve'
        ? row.purpose === 'creator_access' ? 'Görsel Hikâye erişimin onaylandı.' : 'Bu kitap için bölüm erişimin onaylandı.'
        : `Görsel Hikâye ödemen reddedildi. Gerekçe: ${reason}`);
    return (await db.query(`SELECT id,purpose,book_id AS "bookId",request_id AS "requestId",
      amount_try AS "amountTry",reference_code AS "referenceCode",payment_date AS "paymentDate",
      bank_reference AS "bankReference",(receipt_media_id IS NOT NULL AND EXISTS(
        SELECT 1 FROM visual_story_media m WHERE m.id=receipt_media_id AND m.ready)) AS "receiptReady",
      status,decision_reason AS "decisionReason",created_at AS "createdAt",
      submitted_at AS "submittedAt",decided_at AS "decidedAt"
      FROM visual_story_payments WHERE id=$1`, [id])).rows[0];
  });
  res.json(DecideAdminVisualStoryPaymentResponse.parse({
    id: result.id, purpose: result.purpose, bookId: result.bookId, requestId: result.requestId,
    amountTry: Number(result.amountTry), referenceCode: result.referenceCode, paymentDate: result.paymentDate,
    bankReference: result.bankReference, receiptReady: !!result.receiptReady, status: result.status,
    decisionReason: result.decisionReason, createdAt: iso(result.createdAt)!,
    submittedAt: iso(result.submittedAt), decidedAt: iso(result.decidedAt),
  }));
}));

router.get('/admin/visual-story-chapter-requests', route(async (req, res) => {
  await adminActor(req);
  const query = parse(GetAdminVisualStoryChapterRequestsQueryParams, req.query);
  const offset = Number(query.offset ?? 0), status = query.status ?? null;
  const rows = (await pool.query(`SELECT r.id,r.book_id AS "bookId",b.title AS "bookTitle",
      r.requester_id AS "requesterId",r.requested_chapters AS "requestedChapters",r.note,r.status,
      r.offered_chapters AS "offeredChapters",r.offered_price_try AS "offeredPriceTry",
      r.offer_expires_at AS "offerExpiresAt",r.decision_reason AS "decisionReason",
      r.created_at AS "createdAt",r.decided_at AS "decidedAt",u.nickname AS "requesterNickname",
      b.owner_id AS "bookOwnerId"
    FROM visual_story_chapter_requests r JOIN visual_story_books b ON b.id=r.book_id
    JOIN community_users u ON u.id=r.requester_id WHERE ($1::text IS NULL OR r.status=$1)
    ORDER BY r.created_at DESC,r.id DESC LIMIT $2 OFFSET $3`, [status, PAGE_SIZE, offset])).rows;
  const total = Number((await pool.query(
    'SELECT count(*)::int AS count FROM visual_story_chapter_requests WHERE $1::text IS NULL OR status=$1', [status])).rows[0].count);
  res.json(GetAdminVisualStoryChapterRequestsResponse.parse({
    items: rows.map(row => ({
      ...row, requestedChapters: Number(row.requestedChapters),
      offeredChapters: row.offeredChapters == null ? null : Number(row.offeredChapters),
      offeredPriceTry: row.offeredPriceTry == null ? null : Number(row.offeredPriceTry),
      offerExpiresAt: iso(row.offerExpiresAt), createdAt: iso(row.createdAt)!,
      decidedAt: iso(row.decidedAt), decisionReason: row.decisionReason ?? null,
    })),
    total, nextOffset: offset + PAGE_SIZE < total ? offset + PAGE_SIZE : null,
  }));
}));

router.post('/admin/visual-story-chapter-requests/:id/offer', route(async (req, res) => {
  const id = uuid(req.params.id), input = parse(OfferAdminVisualStoryChapterRequestBody, req.body);
  const reason = reasonText(input.reason);
  const result = await adminWrite(req, false, async (db, actor) => {
    const row = (await db.query<{ bookId: string; requesterId: string; bookTitle: string;
      requestedChapters: number; status: string }>(`SELECT r.book_id AS "bookId",r.requester_id AS "requesterId",
        b.title AS "bookTitle",r.requested_chapters AS "requestedChapters",r.status
      FROM visual_story_chapter_requests r JOIN visual_story_books b ON b.id=r.book_id
      WHERE r.id=$1 FOR UPDATE OF r`, [id])).rows[0];
    if (!row || !['pending', 'offered'].includes(row.status)) return fail(404, 'Bekleyen bölüm talebi bulunamadı.');
    let status: 'offered' | 'rejected';
    let offeredChapters: number | null = null, offeredPriceTry: number | null = null, expiresAt: Date | null = null;
    if (input.decision === 'offer') {
      if (!input.offeredChapters || !input.offeredPriceTry || input.offeredChapters > Number(row.requestedChapters)) {
        return fail(400, 'Teklifte talep edilenden fazla bölüm olamaz; bölüm sayısı 5’in katı olmalı.');
      }
      status = 'offered'; offeredChapters = input.offeredChapters; offeredPriceTry = input.offeredPriceTry;
      expiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
      await db.query(`UPDATE visual_story_chapter_requests SET status='offered',offered_chapters=$2,
        offered_price_try=$3,offer_expires_at=$4,decision_reason=$5,decided_by=$6,decided_at=now() WHERE id=$1`,
      [id, offeredChapters, offeredPriceTry, expiresAt, reason, actor.id]);
    } else {
      status = 'rejected';
      await db.query(`UPDATE visual_story_chapter_requests SET status='rejected',decision_reason=$2,decided_by=$3,decided_at=now() WHERE id=$1`,
        [id, reason, actor.id]);
    }
    await writeEvent(db, actor.id, input.decision === 'offer' ? 'offer_created' : 'request_rejected',
      'visual_story_chapter_request', id, reason, {
        bookId: row.bookId, requesterId: row.requesterId, decision: input.decision,
        offeredChapters, offeredPriceTry, offerExpiresAt: expiresAt?.toISOString() ?? null,
      });
    await db.query(`INSERT INTO social_notifications(
        recipient_id,actor_id,kind,event_key,visual_story_book_id,notification_body)
      VALUES($1,$2,'visual_story_request',$3,$4,$5) ON CONFLICT(recipient_id,event_key) DO NOTHING`,
    [row.requesterId, actor.id, `visual-story-request:${id}:${status}`, row.bookId,
      input.decision === 'offer'
        ? `“${row.bookTitle}” için ${offeredChapters} bölüm erişim teklifi hazır.`
        : `“${row.bookTitle}” bölüm talebin reddedildi. Gerekçe: ${reason}`]);
    return { ...row, id, status, offeredChapters, offeredPriceTry, offerExpiresAt: expiresAt,
      note: '', decisionReason: reason, createdAt: new Date(), decidedAt: new Date() };
  });
  const full = (await pool.query(`SELECT r.id,r.book_id AS "bookId",b.title AS "bookTitle",
      r.requester_id AS "requesterId",r.requested_chapters AS "requestedChapters",r.note,r.status,
      r.offered_chapters AS "offeredChapters",r.offered_price_try AS "offeredPriceTry",
      r.offer_expires_at AS "offerExpiresAt",r.decision_reason AS "decisionReason",
      r.created_at AS "createdAt",r.decided_at AS "decidedAt"
    FROM visual_story_chapter_requests r JOIN visual_story_books b ON b.id=r.book_id WHERE r.id=$1`, [result.id])).rows[0];
  res.json(OfferAdminVisualStoryChapterRequestResponse.parse({
    ...full, requestedChapters: Number(full.requestedChapters),
    offeredChapters: full.offeredChapters == null ? null : Number(full.offeredChapters),
    offeredPriceTry: full.offeredPriceTry == null ? null : Number(full.offeredPriceTry),
    offerExpiresAt: iso(full.offerExpiresAt), decisionReason: full.decisionReason,
    createdAt: iso(full.createdAt)!, decidedAt: iso(full.decidedAt),
  }));
}));

router.get('/admin/visual-story-events', route(async (req, res) => {
  await adminActor(req);
  const query = parse(GetAdminVisualStoryEventsQueryParams, req.query);
  const offset = Number(query.offset ?? 0);
  const [rows, count] = await Promise.all([
    pool.query(`SELECT e.id,e.actor_id AS "actorId",u.nickname AS "actorNickname",e.action,
      e.target_type AS "targetType",e.target_id AS "targetId",e.reason,e.details,e.created_at AS "createdAt"
      FROM visual_story_admin_events e JOIN community_users u ON u.id=e.actor_id
      ORDER BY e.created_at DESC,e.id DESC LIMIT $1 OFFSET $2`, [PAGE_SIZE, offset]),
    pool.query('SELECT count(*)::int AS count FROM visual_story_admin_events'),
  ]);
  const total = Number(count.rows[0].count);
  res.json(GetAdminVisualStoryEventsResponse.parse({
    items: rows.rows.map(row => ({ ...row, createdAt: iso(row.createdAt)! })),
    total, nextOffset: offset + PAGE_SIZE < total ? offset + PAGE_SIZE : null,
  }));
}));

router.get('/admin/visual-stories', route(async (req, res) => {
  await adminActor(req);
  const query = parse(GetAdminVisualStoriesQueryParams, req.query);
  const offset = Number(query.offset ?? 0), status = query.status ?? null;
  const ids = (await pool.query<{ id: string }>(`SELECT id FROM visual_story_books
    WHERE $1::text IS NULL OR status=$1 ORDER BY updated_at DESC,id DESC LIMIT $2 OFFSET $3`,
  [status, PAGE_SIZE, offset])).rows;
  const items = await Promise.all(ids.map(async ({ id }) => {
    const story = await bookForAdmin(id);
    return story;
  }));
  const total = Number((await pool.query(
    'SELECT count(*)::int AS count FROM visual_story_books WHERE $1::text IS NULL OR status=$1', [status])).rows[0].count);
  res.json(GetAdminVisualStoriesResponse.parse({
    items: items.filter(Boolean), total, nextOffset: offset + PAGE_SIZE < total ? offset + PAGE_SIZE : null,
  }));
}));

router.post('/admin/visual-stories/:id/moderation', route(async (req, res) => {
  const id = uuid(req.params.id), input = parse(ModerateVisualStoryBookBody, req.body);
  const reason = reasonText(input.reason);
  const story = await adminWrite(req, false, async (db, actor) => {
    const row = (await db.query<{ hidden: boolean }>(
      'SELECT moderation_hidden AS hidden FROM visual_story_books WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!row) return fail(404, 'Görsel hikâye bulunamadı.');
    await db.query('UPDATE visual_story_books SET moderation_hidden=$2,revision=revision+1,updated_at=now() WHERE id=$1',
      [id, input.hidden]);
    await db.query(`UPDATE authored_books SET moderation_hidden=$2,writer_revision=writer_revision+1,writer_updated_at=now()
      WHERE id=$1 AND book_type='visual_story'`, [id, input.hidden]);
    await writeEvent(db, actor.id, input.hidden ? 'content_hidden' : 'content_restored',
      'visual_story_book', id, reason, { before: row.hidden, after: input.hidden });
    return true;
  });
  if (!story) return fail(404, 'Görsel hikâye bulunamadı.');
  const result = await bookForAdmin(id);
  res.json(ModerateVisualStoryBookResponse.parse(result));
}));

router.post('/admin/visual-story-comments/:id/moderation', route(async (req, res) => {
  const id = uuid(req.params.id), input = parse(ModerateVisualStoryCommentBody, req.body);
  const reason = reasonText(input.reason);
  const row = await adminWrite(req, false, async (db, actor) => {
    const comment = (await db.query<{ hidden: boolean; sceneId: string }>(
      'SELECT moderation_hidden AS hidden,scene_id AS "sceneId" FROM visual_story_scene_comments WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!comment) return fail(404, 'Yorum bulunamadı.');
    await db.query('UPDATE visual_story_scene_comments SET moderation_hidden=$2,updated_at=now() WHERE id=$1',
      [id, input.hidden]);
    await writeEvent(db, actor.id, input.hidden ? 'content_hidden' : 'content_restored',
      'visual_story_comment', id, reason, { before: comment.hidden, after: input.hidden, sceneId: comment.sceneId });
    return comment.sceneId;
  });
  const result = (await pool.query(`SELECT c.id,c.scene_id AS "sceneId",c.author_id AS "authorId",
      u.nickname,u.avatar,c.body,c.parent_id AS "parentId",c.deleted_at AS "deletedAt",c.created_at AS "createdAt",
      (SELECT count(*)::int FROM visual_story_scene_comments r WHERE r.parent_id=c.id AND NOT r.moderation_hidden) AS "replyCount",
      coalesce((SELECT json_agg(json_build_object('reaction',x.reaction,'count',x.count,'selected',x.selected))
        FROM (SELECT reaction,count(*)::int AS count,bool_or(user_id=$2) AS selected
          FROM visual_story_comment_reactions WHERE comment_id=c.id GROUP BY reaction) x),'[]'::json) AS reactions
    FROM visual_story_scene_comments c JOIN community_users u ON u.id=c.author_id WHERE c.id=$1`, [id, 'admin'])).rows[0];
  res.json(ModerateVisualStoryCommentResponse.parse({
    id: result.id, sceneId: result.sceneId, author: { id: result.authorId, nickname: result.nickname, avatar: result.avatar },
    body: result.deletedAt ? '' : result.body, parentId: result.parentId, deleted: !!result.deletedAt,
    createdAt: iso(result.createdAt)!, replyCount: Number(result.replyCount), reactions: result.reactions,
  }));
}));

export default router;
