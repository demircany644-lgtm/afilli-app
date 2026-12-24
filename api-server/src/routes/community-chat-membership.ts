import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Router, type IRouter } from 'express';
import sharp from 'sharp';
import {
  CompleteCommunityChatPaymentReceiptUploadBody,
  CreateCommunityChatPaymentRequestBody,
  GetCommunityChatPaymentCheckoutResponse,
  GetCommunityChatMembershipResponse,
  GetMyCommunityChatPaymentRequestsQueryParams,
  GetMyCommunityChatPaymentRequestsResponse,
  RequestCommunityChatPaymentReceiptUploadBody,
  SubmitCommunityChatPaymentTransferBody,
  UpdateCommunityChatMembershipPreferencesBody,
  UpdateCommunityChatMembershipPreferencesResponse,
  type CommunityChatMembershipPlan,
  type CommunityChatPaymentRequest,
} from '@workspace/api-zod';
import { pool } from '@workspace/db';
import { adminActor } from '../lib/admin';
import { fail, parse, requirePerson, route, transaction, uuid } from '../lib/community';
import { communityChatRoomProofObject, communityChatRoomProofUploadUrl } from '../lib/bulletin-storage';
import { notifyCommunityChat } from '../lib/community-chat-events';
import { assertCanCommunicate } from '../lib/account-restrictions';
import {
  ensureChatMembershipSettings,
  getActiveChatMembership,
  getScheduledChatMembership,
  getChatMembershipFeatures,
  getChatMembershipPreferences,
  publicChatMembershipPlan,
  type ChatMembershipDb,
} from '../lib/community-chat-membership-service';
import { isPublished, ownWriter, requirePublished } from '../lib/writer-service';
import { legacyDocument } from '../lib/writer-document';
import { assertBookPromotionPaymentSchema } from '../lib/book-promotions';
import { getReapplicationStatus } from '../lib/community-chat-payment-retry';
import type { CommunityChatMembershipFeature, CommunityChatPaymentRequestInput } from '@workspace/api-zod';

const router: IRouter = Router();
const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;
const ACCEPTED_RECEIPT_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

type PaymentRequestRow = {
  id: string;
  purpose: 'membership' | 'room' | 'book_promotion' | 'profile_product'
    | 'visual_story_creator_access' | 'visual_story_book_access';
  profileProductKey?: 'afilli_premium' | 'writer_badge_writer' | 'writer_badge_master' | null;
  planKey: string | null;
  tier: 'vip' | 'premium' | null;
  planName: string | null;
  amountTry: number;
  amountKurus?: number | null;
  durationDays: number;
  roomTitle: string | null;
  roomDescription: string;
  promotionBookId?: string | null;
  visualStoryBookId?: string | null;
  visualStoryRequestId?: string | null;
  status: CommunityChatPaymentRequest['status'];
  referenceCode: string;
  paymentDate: Date | string | null;
  bankReference: string | null;
  receiptReady: boolean;
  decisionReason: string | null;
  resultId: string | null;
  createdAt: Date | string;
  submittedAt: Date | string | null;
  decidedAt: Date | string | null;
  receiptClientId?: string | null;
  userId?: string;
  nickname?: string;
};

function dateOnly(value: Date | string | null): Date | null {
  if (!value) return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(`${value}T00:00:00.000Z`);
  return new Date(value);
}

function asPaymentRequest(row: PaymentRequestRow): CommunityChatPaymentRequest {
  return {
    id: row.id,
    purpose: row.purpose,
    profileProductKey: row.profileProductKey ?? null,
    planKey: row.planKey,
    tier: row.tier,
    planName: row.planName,
    amountTry: Number(row.amountTry),
    amountKurus: Number(row.amountKurus ?? Number(row.amountTry) * 100),
    durationDays: Number(row.durationDays),
    roomTitle: row.roomTitle,
    roomDescription: row.roomDescription,
    promotionBookId: row.promotionBookId ?? null,
    visualStoryBookId: row.visualStoryBookId ?? null,
    visualStoryRequestId: row.visualStoryRequestId ?? null,
    status: row.status,
    referenceCode: row.referenceCode,
    paymentDate: dateOnly(row.paymentDate),
    bankReference: row.bankReference,
    receiptReady: row.receiptReady,
    decisionReason: row.decisionReason,
    resultId: row.resultId,
    createdAt: new Date(row.createdAt),
    submittedAt: row.submittedAt ? new Date(row.submittedAt) : null,
    decidedAt: row.decidedAt ? new Date(row.decidedAt) : null,
  };
}

function referenceCode() {
  return `AF-${randomBytes(9).toString('hex').toUpperCase()}`;
}

function ensureCheckoutBank(row: { bankName: string; iban: string; payeeName: string }) {
  if (!row.bankName.trim() || !row.payeeName.trim() || !row.iban.trim()) {
    return fail(409, 'Yönetici banka bilgilerini henüz tamamlamadı. Daha sonra tekrar dene.');
  }
}

async function paymentRequestById(id: string, userId?: string, db: ChatMembershipDb = pool) {
  const result = await db.query<PaymentRequestRow>(`SELECT id,purpose,profile_product_key AS "profileProductKey",
      plan_key AS "planKey",tier,
      plan_name AS "planName",amount_try AS "amountTry",duration_days AS "durationDays",
      amount_kurus AS "amountKurus",promotion_book_id AS "promotionBookId",
      visual_story_book_id AS "visualStoryBookId",visual_story_request_id AS "visualStoryRequestId",
      room_title AS "roomTitle",room_description AS "roomDescription",status,reference_code AS "referenceCode",
      payment_date AS "paymentDate",bank_reference AS "bankReference",receipt_ready AS "receiptReady",
      decision_reason AS "decisionReason",result_id AS "resultId",created_at AS "createdAt",
      submitted_at AS "submittedAt",decided_at AS "decidedAt",receipt_client_id AS "receiptClientId"
    FROM community_chat_payment_requests WHERE id=$1 ${userId ? 'AND user_id=$2' : ''}`,
  userId ? [id, userId] : [id]);
  return result.rows[0] ?? null;
}

router.get('/community-chat/membership', route(async (req, res) => {
  const actor = await requirePerson(req);
  await ensureChatMembershipSettings();
  const [plansResult, membership, scheduledMembership, preferences, features, paymentRows, settingsResult] = await Promise.all([
    pool.query<{
      id: string; planKey: string; tier: 'vip' | 'premium'; name: string; priceTry: number;
      durationDays: number; features: unknown; enabled: boolean; sortOrder: number;
    }>(`SELECT id,plan_key AS "planKey",tier,name,price_try AS "priceTry",duration_days AS "durationDays",
        features,enabled,sort_order AS "sortOrder"
       FROM community_chat_membership_plans WHERE enabled ORDER BY sort_order,created_at,id`),
    getActiveChatMembership(actor.id),
    getScheduledChatMembership(actor.id),
    getChatMembershipPreferences(actor.id),
    getChatMembershipFeatures(),
    pool.query<PaymentRequestRow>(`SELECT id,purpose,profile_product_key AS "profileProductKey",
        plan_key AS "planKey",tier,
        plan_name AS "planName",amount_try AS "amountTry",duration_days AS "durationDays",
        room_title AS "roomTitle",room_description AS "roomDescription",status,reference_code AS "referenceCode",
        payment_date AS "paymentDate",bank_reference AS "bankReference",receipt_ready AS "receiptReady",
        decision_reason AS "decisionReason",result_id AS "resultId",created_at AS "createdAt",
        submitted_at AS "submittedAt",decided_at AS "decidedAt"
      FROM community_chat_payment_requests WHERE user_id=$1 AND purpose IN ('membership','room','profile_product')
      ORDER BY created_at DESC,id DESC LIMIT 50`, [actor.id]),
    pool.query<{ roomFeeTry: number; roomDurationDays: number; profilePremiumPriceTry: number; writerBadgePriceTry: number; masterWriterBadgePriceTry: number }>(`SELECT room_fee_try AS "roomFeeTry",
        room_duration_days AS "roomDurationDays",profile_premium_price_try AS "profilePremiumPriceTry",
        writer_badge_price_try AS "writerBadgePriceTry",master_writer_badge_price_try AS "masterWriterBadgePriceTry"
      FROM community_chat_membership_settings WHERE id=true`),
  ]);
  const planValues: CommunityChatMembershipPlan[] = plansResult.rows.map(publicChatMembershipPlan);
  res.json(GetCommunityChatMembershipResponse.parse({
    plans: planValues,
    membership: membership ? {
      id: membership.id, tier: membership.tier, planName: membership.planName, source: membership.source,
      startsAt: membership.startsAt, expiresAt: membership.expiresAt,
    } : null,
    scheduledMembership,
    payments: paymentRows.rows.map(asPaymentRequest),
    preferences,
    features,
    profilePrices: {
      afilliPremiumTry: Number(settingsResult.rows[0]?.profilePremiumPriceTry ?? 0),
      writerBadgeTry: Number(settingsResult.rows[0]?.writerBadgePriceTry ?? 0),
      masterWriterBadgeTry: Number(settingsResult.rows[0]?.masterWriterBadgePriceTry ?? 0),
    },
    roomFeeTry: Number(settingsResult.rows[0]?.roomFeeTry ?? 100),
    roomDurationDays: Number(settingsResult.rows[0]?.roomDurationDays ?? 30),
  }));
}));

router.get('/community-chat/payment-requests', route(async (req, res) => {
  const actor = await requirePerson(req);
  const query = parse(GetMyCommunityChatPaymentRequestsQueryParams, req.query);
  if (query.purpose !== 'visual_story') return fail(400, 'Geçersiz ödeme geçmişi türü.');
  const rows = await pool.query<PaymentRequestRow>(`SELECT id,purpose,profile_product_key AS "profileProductKey",
      plan_key AS "planKey",tier,plan_name AS "planName",amount_try AS "amountTry",
      amount_kurus AS "amountKurus",duration_days AS "durationDays",room_title AS "roomTitle",
      room_description AS "roomDescription",promotion_book_id AS "promotionBookId",
      visual_story_book_id AS "visualStoryBookId",visual_story_request_id AS "visualStoryRequestId",
      status,reference_code AS "referenceCode",payment_date AS "paymentDate",
      bank_reference AS "bankReference",receipt_ready AS "receiptReady",
      decision_reason AS "decisionReason",result_id AS "resultId",created_at AS "createdAt",
      submitted_at AS "submittedAt",decided_at AS "decidedAt"
    FROM community_chat_payment_requests
    WHERE user_id=$1 AND purpose IN ('visual_story_creator_access','visual_story_book_access')
    ORDER BY created_at DESC,id DESC LIMIT 100`, [actor.id]);
  res.json(GetMyCommunityChatPaymentRequestsResponse.parse(rows.rows.map(asPaymentRequest)));
}));

router.get('/community-chat/payment-requests/:id/checkout', route(async (req, res) => {
  const actor = await requirePerson(req);
  const id = uuid(req.params.id);
  const row = (await pool.query<PaymentRequestRow & {
    userId: string; bankName: string; iban: string; payeeName: string; paymentDescription: string;
  }>(`SELECT id,user_id AS "userId",purpose,profile_product_key AS "profileProductKey",
      plan_key AS "planKey",tier,
      plan_name AS "planName",amount_try AS "amountTry",duration_days AS "durationDays",
      amount_kurus AS "amountKurus",promotion_book_id AS "promotionBookId",
      visual_story_book_id AS "visualStoryBookId",visual_story_request_id AS "visualStoryRequestId",
      room_title AS "roomTitle",room_description AS "roomDescription",status,reference_code AS "referenceCode",
      payment_date AS "paymentDate",bank_reference AS "bankReference",receipt_ready AS "receiptReady",
      decision_reason AS "decisionReason",result_id AS "resultId",created_at AS "createdAt",
      submitted_at AS "submittedAt",decided_at AS "decidedAt",bank_name AS "bankName",iban,
      payee_name AS "payeeName",payment_description AS "paymentDescription"
    FROM community_chat_payment_requests WHERE id=$1 AND user_id=$2`, [id, actor.id])).rows[0];
  if (!row) return fail(404, 'Ödeme talebi bulunamadı.');
  if (!['awaiting_payment', 'awaiting_receipt'].includes(row.status)) {
    return fail(409, 'Bu ödeme talebi artık düzenlenemiyor.');
  }
  if (row.purpose === 'book_promotion') {
    if (!row.promotionBookId) return fail(409, 'Kitap tanıtım talebi artık ödeme için uygun değil.');
    const book = await ownWriter(uuid(row.promotionBookId), actor.id);
    if (!isPublished(book)) return fail(409, 'Kitap yayımdan kaldırıldı; yeni ödeme adımı açılamaz.');
  }
  res.json(GetCommunityChatPaymentCheckoutResponse.parse({
    request: asPaymentRequest(row),
    bank: {
      bankName: row.bankName, iban: row.iban, payeeName: row.payeeName,
      amountTry: Number(row.amountTry), description: row.paymentDescription,
      amountKurus: Number(row.amountKurus ?? Number(row.amountTry) * 100),
      referenceCode: row.referenceCode,
    },
  }));
}));

router.put('/community-chat/membership/preferences', route(async (req, res) => {
  const actor = await requirePerson(req);
  const input = parse(UpdateCommunityChatMembershipPreferencesBody, req.body);
  const membership = await getActiveChatMembership(actor.id);
  if (!membership) return fail(403, 'Sohbet kişiselleştirmesi için aktif VIP/Premium üyeliği gerekir.');
  const features = await getChatMembershipFeatures();
  const byKey = new Map<CommunityChatMembershipFeature['key'], CommunityChatMembershipFeature>(
    features.map((feature) => [feature.key, feature]),
  );
  const customizations: Array<[boolean, string]> = [
    [input.bubbleTheme !== 'default', 'bubble'],
    [input.textColor !== 'default', 'text_color'],
    [input.font !== 'system', 'font'],
    [input.effect !== 'none', 'send_effect'],
    [input.avatarFrame !== 'none', 'avatar_frame'],
  ];
  for (const [used, key] of customizations) {
    const feature = byKey.get(key as CommunityChatMembershipFeature['key']);
    if (used && (!feature?.enabled
      || (feature.minimumTier === 'premium' && membership.tier !== 'premium'))) {
      return fail(403, 'Seçilen sohbet görünümü üyelik paketinde kullanılamıyor.');
    }
  }
  if ((input.bubbleTheme === 'glass' || input.bubbleTheme === 'gold' || input.bubbleTheme === 'midnight'
    || input.textColor === 'violet' || input.effect === 'celebration' || input.avatarFrame === 'violet')
    && !(membership.tier === 'premium' && byKey.get('palette')?.enabled)) {
    return fail(403, 'Bu renk veya animasyon yalnızca Premium sohbette kullanılabilir.');
  }
  await transaction(async (db) => {
    await db.query(`INSERT INTO community_chat_membership_preferences(user_id,preferences,updated_at)
      VALUES($1,$2::jsonb,now()) ON CONFLICT(user_id) DO UPDATE
      SET preferences=excluded.preferences,updated_at=now()`,
    [actor.id, JSON.stringify({
      bubbleTheme: input.bubbleTheme, textColor: input.textColor, font: input.font,
      effect: input.effect, avatarFrame: input.avatarFrame,
    })]);
    await notifyCommunityChat(db, 'appearance');
  });
  res.json(UpdateCommunityChatMembershipPreferencesResponse.parse(await getChatMembershipPreferences(actor.id)));
}));

router.post('/community-chat/payment-requests', route(async (req, res) => {
  const actor = await requirePerson(req);
  const input: CommunityChatPaymentRequestInput = parse(CreateCommunityChatPaymentRequestBody, req.body);
  if (req.header('X-Afilli-Client') === 'native') {
    return fail(403, 'Ödemeyi uygulama içindeki Web IBAN sayfasından tamamla.');
  }
  if (input.purpose === 'membership' && !input.planKey) return fail(400, 'Bir abonelik paketi seç.');
  if (input.purpose === 'profile_product'
    && !['afilli_premium', 'writer_badge_writer', 'writer_badge_master'].includes(input.profileProductKey ?? '')) {
    return fail(400, 'Profil ürününü seç.');
  }
  if (input.purpose !== 'profile_product' && input.profileProductKey != null) {
    return fail(400, 'Profil ürünü bilgisi yalnızca profil ürünü ödemesinde kullanılabilir.');
  }
  if (input.purpose === 'room' && (!input.roomTitle?.trim() || input.planKey)) return fail(400, 'Oda adını kontrol et.');
  if (input.purpose === 'book_promotion'
    && (!input.promotionBookId || ![3, 7, 10].includes(Number(input.durationDays)))) {
    return fail(400, 'Kitabı ve 3, 7 ya da 10 günlük tanıtım süresini seç.');
  }
  if (input.purpose === 'visual_story_book_access'
    && (!input.visualStoryBookId || !input.visualStoryRequestId)) {
    return fail(400, 'Görsel Hikâye ve bölüm paketi bilgilerini seç.');
  }
  if (input.purpose !== 'visual_story_book_access'
    && (input.visualStoryBookId || input.visualStoryRequestId)) {
    return fail(400, 'Görsel Hikâye hedefi yalnızca bölüm paketi ödemesinde kullanılabilir.');
  }
  if (input.purpose !== 'book_promotion' && (input.promotionBookId || input.durationDays !== undefined)) {
    return fail(400, 'Tanıtım bilgileri yalnızca kitap tanıtımı ödemesinde kullanılabilir.');
  }
  if (input.purpose !== 'visual_story_creator_access' && input.purpose !== 'visual_story_book_access'
    && (input.visualStoryBookId || input.visualStoryRequestId)) {
    return fail(400, 'Görsel Hikâye bilgileri bu ödeme türünde kullanılamaz.');
  }
  const created = await transaction(async (db) => {
    if (input.purpose === 'book_promotion') await assertBookPromotionPaymentSchema(db);
    else if (input.purpose !== 'visual_story_creator_access' && input.purpose !== 'visual_story_book_access') {
      await assertCanCommunicate(db, actor.id);
    }
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `community-chat-payment-create:${actor.id}:${input.purpose}:${input.clientId}`,
    ]);
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `community-chat-payment-open:${actor.id}:${input.purpose}`,
    ]);
    const replay = (await db.query<PaymentRequestRow & {
      bankName: string; iban: string; payeeName: string; paymentDescription: string;
      }>(`SELECT id,purpose,profile_product_key AS "profileProductKey",plan_key AS "planKey",tier,plan_name AS "planName",
        amount_try AS "amountTry",duration_days AS "durationDays",room_title AS "roomTitle",
        amount_kurus AS "amountKurus",promotion_book_id AS "promotionBookId",
        visual_story_book_id AS "visualStoryBookId",visual_story_request_id AS "visualStoryRequestId",
        room_description AS "roomDescription",status,reference_code AS "referenceCode",
        payment_date AS "paymentDate",bank_reference AS "bankReference",receipt_ready AS "receiptReady",
        decision_reason AS "decisionReason",result_id AS "resultId",created_at AS "createdAt",
        submitted_at AS "submittedAt",decided_at AS "decidedAt",bank_name AS "bankName",iban,
        payee_name AS "payeeName",payment_description AS "paymentDescription"
      FROM community_chat_payment_requests WHERE user_id=$1 AND client_id=$2 FOR UPDATE`,
    [actor.id, input.clientId])).rows[0];
    if (replay) {
      const same = replay.purpose === input.purpose
        && (input.purpose === 'membership'
          ? replay.planKey === input.planKey
          : input.purpose === 'room'
            ? replay.roomTitle === input.roomTitle?.trim() && replay.roomDescription === (input.roomDescription ?? '').trim()
              : input.purpose === 'book_promotion'
                ? replay.promotionBookId === input.promotionBookId && replay.durationDays === input.durationDays
                : input.purpose === 'visual_story_book_access'
                  ? replay.visualStoryBookId === input.visualStoryBookId
                    && replay.visualStoryRequestId === input.visualStoryRequestId
                  : input.purpose === 'visual_story_creator_access'
                    ? !replay.visualStoryBookId && !replay.visualStoryRequestId
                    : replay.profileProductKey === input.profileProductKey);
      if (!same) return fail(409, 'Bu tekrar anahtarı başka bir istek için kullanılmış.');
      return { request: replay, bank: replay };
    }
    const reapplication = await getReapplicationStatus(
      actor.id, input.purpose, db, input.visualStoryRequestId ?? null,
    );
    if (!reapplication.canApply) {
      if (reapplication.status === 'rejected' && reapplication.retryAfter) {
        const retryAfter = reapplication.retryAfter;
        const retryAfterLabel = new Intl.DateTimeFormat('tr-TR', {
          dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Istanbul',
        }).format(retryAfter);
        return fail(409, `Bu ödeme talebine ${retryAfterLabel} tarihinden önce yeniden başvuramazsın.`,
          'payment_reapplication_wait', { retryAfter: retryAfter.toISOString() });
      }
      return fail(409, 'Bu türde bekleyen bir ödeme talebin var. Önce mevcut talebini tamamla.');
    }

    const settings = (await db.query<{
      bankName: string; iban: string; payeeName: string; paymentDescription: string;
      roomFeeTry: number; roomDurationDays: number;
      profilePremiumPriceTry: number; writerBadgePriceTry: number; masterWriterBadgePriceTry: number;
    }>(`SELECT bank_name AS "bankName",iban,payee_name AS "payeeName",
        payment_description AS "paymentDescription",room_fee_try AS "roomFeeTry",
        room_duration_days AS "roomDurationDays",profile_premium_price_try AS "profilePremiumPriceTry",
        writer_badge_price_try AS "writerBadgePriceTry",master_writer_badge_price_try AS "masterWriterBadgePriceTry"
      FROM community_chat_membership_settings WHERE id=true FOR SHARE`)).rows[0];
    if (!settings) return fail(503, 'Sohbet ödemeleri henüz yapılandırılmadı.');
    ensureCheckoutBank(settings);

    let plan: {
      planKey: string; tier: 'vip' | 'premium'; name: string; priceTry: number; durationDays: number; features: unknown;
    } | null = null;
    let promotionPriceKurus: number | null = null;
    let promotionBook: { id: string; documentTitle: string; cover: string | null } | null = null;
    let profileProduct: { key: 'afilli_premium' | 'writer_badge_writer' | 'writer_badge_master'; name: string; priceTry: number; durationDays: number } | null = null;
    let visualStoryPriceTry: number | null = null;
    let visualStoryPlanName: string | null = null;
    let visualStoryRequestId: string | null = null;
    if (input.purpose === 'membership') {
      const active = await getActiveChatMembership(actor.id, db);
      if (active) return fail(409, 'Aktif sohbet aboneliğin bitmeden yeni paket alamazsın.');
      plan = (await db.query<{ planKey: string; tier: 'vip' | 'premium'; name: string;
        priceTry: number; durationDays: number; features: unknown }>(`SELECT plan_key AS "planKey",tier,name,
          price_try AS "priceTry",duration_days AS "durationDays",features
        FROM community_chat_membership_plans WHERE plan_key=$1 AND enabled FOR SHARE`, [input.planKey])).rows[0] ?? null;
      if (!plan) return fail(404, 'Paket bulunamadı veya artık satışta değil.');
    } else if (input.purpose === 'book_promotion') {
      const bookId = uuid(input.promotionBookId);
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`book-promotion:${bookId}`]);
      const book = await ownWriter(bookId, actor.id, db, true);
      if (!isPublished(book)) return fail(404, 'Yalnızca yayımlanmış kitabını tanıtabilirsin.');
      await requirePublished(bookId, db);
      const price = (await db.query<{ enabled: boolean; priceKurus: number | null }>(
        `SELECT enabled,CASE $1::int WHEN 3 THEN paid_price_3_kurus
            WHEN 7 THEN paid_price_7_kurus WHEN 10 THEN paid_price_10_kurus END AS "priceKurus"
          FROM book_promotion_settings WHERE id=true FOR SHARE`, [input.durationDays],
      )).rows[0];
      if (!price?.enabled) return fail(409, 'Kitap tanıtım talepleri şu anda kapalı.');
      if (price.priceKurus == null || Number(price.priceKurus) < 1) {
        return fail(409, 'Bu tanıtım süresinin fiyatını yönetici henüz belirlemedi.');
      }
      promotionPriceKurus = Number(price.priceKurus);
      const openPromotion = (await db.query<{ id: string }>(`SELECT id FROM book_promotion_requests
        WHERE book_id=$1 AND status IN ('pending','active') LIMIT 1`, [bookId])).rows[0];
      if (openPromotion) return fail(409, 'Bu kitap için zaten bekleyen veya aktif bir tanıtım var.');
      const document = book.published_data ?? legacyDocument(book);
      promotionBook = {
        id: bookId,
        documentTitle: document.title || book.title,
        cover: document.cover || book.cover,
      };
    } else if (input.purpose === 'profile_product') {
      const key = input.profileProductKey as 'afilli_premium' | 'writer_badge_writer' | 'writer_badge_master';
      const catalog = {
        afilli_premium: {
          name: 'Afilli Premium Üyelik',
          priceTry: Number(settings.profilePremiumPriceTry),
          durationDays: 30,
        },
        writer_badge_writer: {
          name: 'Yazar Rozeti',
          priceTry: Number(settings.writerBadgePriceTry),
          durationDays: 1,
        },
        writer_badge_master: {
          name: 'Usta Yazar Rozeti',
          priceTry: Number(settings.masterWriterBadgePriceTry),
          durationDays: 1,
        },
      } as const;
      const product = catalog[key];
      if (!product || product.priceTry < 1) {
        return fail(409, 'Bu ürünün fiyatını yönetici henüz belirlemedi.');
      }
      if (key === 'afilli_premium') {
        const active = await db.query(`SELECT 1 FROM premium_memberships
          WHERE user_id=$1 AND status='active'
            AND (expires_at IS NULL OR expires_at>clock_timestamp()) LIMIT 1`, [actor.id]);
        if (active.rowCount) return fail(409, 'Afilli Premium hesabında zaten etkin.');
      } else {
        const badgeKey = key === 'writer_badge_writer' ? 'writer' : 'master';
        const owned = await db.query(`SELECT 1 FROM profile_purchased_badges
            WHERE user_id=$1 AND badge_key=$2
          UNION ALL
          SELECT 1 FROM afilli_wallet_owned_items
            WHERE user_id=$1 AND item_id=$3 LIMIT 1`,
        [actor.id, badgeKey, key]);
        if (owned.rowCount) return fail(409, 'Bu yazar rozeti hesabında zaten var.');
      }
      profileProduct = { key, ...product };
    } else if (input.purpose === 'visual_story_creator_access') {
      const access = (await db.query<{ accessEnabled: boolean; priceTry: number | null }>(
        `SELECT access_enabled AS "accessEnabled",creator_access_price_try AS "priceTry"
         FROM visual_story_settings WHERE id=true FOR SHARE`,
      )).rows[0];
      if (!access?.accessEnabled) return fail(409, 'Görsel hikâye erişimi şu anda kapalı.');
      if (!access.priceTry || Number(access.priceTry) < 1) {
        return fail(409, 'Erişim ücretini yönetici henüz belirlemedi.');
      }
      if (await db.query('SELECT 1 FROM visual_story_creator_access WHERE user_id=$1', [actor.id]).then((result) => result.rowCount)) {
        return fail(409, 'Görsel hikâye erişimin zaten açık.');
      }
      visualStoryPriceTry = Number(access.priceTry);
      visualStoryPlanName = 'Görsel Hikâye yazar erişimi';
    } else if (input.purpose === 'visual_story_book_access') {
      const bookId = uuid(input.visualStoryBookId);
      visualStoryRequestId = uuid(input.visualStoryRequestId);
      const request = (await db.query<{
        bookId: string; requesterId: string; bookTitle: string; status: string;
        offeredChapters: number | null; offeredPriceTry: number | null; offerExpiresAt: Date | null;
      }>(`SELECT r.book_id AS "bookId",r.requester_id AS "requesterId",b.title AS "bookTitle",
          r.status,r.offered_chapters AS "offeredChapters",r.offered_price_try AS "offeredPriceTry",
          r.offer_expires_at AS "offerExpiresAt"
        FROM visual_story_chapter_requests r JOIN visual_story_books b ON b.id=r.book_id
        WHERE r.id=$1 AND r.book_id=$2 FOR UPDATE OF r,b`, [visualStoryRequestId, bookId])).rows[0];
      if (!request || request.requesterId !== actor.id) return fail(404, 'Bölüm paketi bulunamadı.');
      if (request.status !== 'offered' || !request.offeredPriceTry || !request.offeredChapters
        || !request.offerExpiresAt || request.offerExpiresAt <= new Date()) {
        return fail(409, 'Bu bölüm paketi teklifi artık kullanılamıyor.');
      }
      const hasAccess = await db.query(
        'SELECT 1 FROM visual_story_book_access WHERE book_id=$1 AND user_id=$2', [bookId, actor.id],
      );
      if (hasAccess.rowCount) return fail(409, 'Bu kitap için sınırsız bölüm hakkın zaten açık.');
      visualStoryPriceTry = Number(request.offeredPriceTry);
      visualStoryPlanName = `${request.bookTitle} · ${Number(request.offeredChapters)} bölümlük paket`;
    }

    const requestId = randomUUID();
    const ref = referenceCode();
    const amountKurus = promotionPriceKurus;
    const amountTry = plan?.priceTry ?? profileProduct?.priceTry ?? visualStoryPriceTry ?? (amountKurus == null
      ? Number(settings.roomFeeTry) : Math.max(1, Math.round(amountKurus / 100)));
    const durationDays = plan?.durationDays ?? profileProduct?.durationDays ?? (visualStoryPriceTry != null ? 1 : amountKurus == null
      ? Number(settings.roomDurationDays) : Number(input.durationDays));
    const planName = plan?.name ?? profileProduct?.name ?? visualStoryPlanName ?? (amountKurus == null
      ? 'Özel sohbet odası' : `Kitap tanıtımı · ${durationDays} gün`);
    const inserted = (await db.query<PaymentRequestRow>(`INSERT INTO community_chat_payment_requests(
        id,user_id,client_id,purpose,profile_product_key,plan_key,tier,plan_name,plan_features,amount_try,amount_kurus,duration_days,
        bank_name,iban,payee_name,payment_description,room_title,room_description,promotion_book_id,
        visual_story_book_id,visual_story_request_id,reference_code)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
      RETURNING id,purpose,profile_product_key AS "profileProductKey",plan_key AS "planKey",tier,plan_name AS "planName",amount_try AS "amountTry",
        amount_kurus AS "amountKurus",duration_days AS "durationDays",room_title AS "roomTitle",
        room_description AS "roomDescription",promotion_book_id AS "promotionBookId",
        visual_story_book_id AS "visualStoryBookId",visual_story_request_id AS "visualStoryRequestId",
        status,reference_code AS "referenceCode",payment_date AS "paymentDate",bank_reference AS "bankReference",
        receipt_ready AS "receiptReady",decision_reason AS "decisionReason",result_id AS "resultId",
        created_at AS "createdAt",submitted_at AS "submittedAt",decided_at AS "decidedAt"`,
    [
      requestId, actor.id, input.clientId, input.purpose, profileProduct?.key ?? null, plan?.planKey ?? null, plan?.tier ?? null,
      planName, JSON.stringify(plan ? plan.features : []),
      amountTry, amountKurus, durationDays,
      settings.bankName, settings.iban, settings.payeeName, settings.paymentDescription,
      input.purpose === 'room' ? input.roomTitle!.trim() : null,
      input.purpose === 'room' ? (input.roomDescription ?? '').trim() : '',
      promotionBook?.id ?? null,
      input.purpose === 'visual_story_book_access' ? input.visualStoryBookId : null,
      input.purpose === 'visual_story_book_access' ? visualStoryRequestId : null,
      ref,
    ])).rows[0];
    if (promotionBook) {
      await db.query(`INSERT INTO book_promotion_requests(
          book_id,author_id,client_request_id,book_title,cover_snapshot,author_nickname,author_avatar,
          duration_days,payment_request_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [promotionBook.id, actor.id, input.clientId, promotionBook.documentTitle, promotionBook.cover,
        actor.nickname, actor.avatar, durationDays, requestId]);
    }
    if (input.purpose === 'visual_story_book_access' && visualStoryRequestId) {
      const changed = await db.query(`UPDATE visual_story_chapter_requests SET status='awaiting_payment'
        WHERE id=$1 AND requester_id=$2 AND status='offered'`, [visualStoryRequestId, actor.id]);
      if (changed.rowCount !== 1) return fail(409, 'Bölüm paketi teklifi değişti; yenileyip tekrar dene.');
    }
    await db.query(`INSERT INTO community_chat_payment_events(request_id,actor_id,event_type,details)
      VALUES($1,$2,'created',$3::jsonb)`,
    [requestId, actor.id, JSON.stringify({ purpose: input.purpose, amountTry, amountKurus, durationDays,
      promotionBookId: promotionBook?.id ?? null, visualStoryBookId: input.visualStoryBookId ?? null,
      visualStoryRequestId: visualStoryRequestId ?? null })]);
    return { request: inserted, bank: settings };
  });
  res.status(201).json({
    request: asPaymentRequest(created.request),
    bank: {
      bankName: created.bank.bankName,
      iban: created.bank.iban,
      payeeName: created.bank.payeeName,
      amountTry: Number(created.request.amountTry),
      amountKurus: Number(created.request.amountKurus ?? Number(created.request.amountTry) * 100),
      description: created.bank.paymentDescription,
      referenceCode: created.request.referenceCode,
    },
  });
}));

router.patch('/community-chat/payment-requests/:id/transfer', route(async (req, res) => {
  const actor = await requirePerson(req);
  const id = uuid(req.params.id);
  const input = parse(SubmitCommunityChatPaymentTransferBody, req.body);
  const reference = input.bankReference.trim().replace(/\s+/g, ' ').slice(0, 120);
  if (!reference) return fail(400, 'Banka işlem referansını gir.');
  const updated = await transaction(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-payment:${id}`]);
    const row = (await db.query<{ user_id: string; purpose: string; status: string; payment_date: Date | null; bank_reference: string | null }>(
      'SELECT user_id,purpose,status,payment_date,bank_reference FROM community_chat_payment_requests WHERE id=$1 FOR UPDATE', [id],
    )).rows[0];
    if (!row || row.user_id !== actor.id) return fail(404, 'Ödeme talebi bulunamadı.');
    if (row.purpose !== 'book_promotion'
      && row.purpose !== 'visual_story_creator_access'
      && row.purpose !== 'visual_story_book_access') await assertCanCommunicate(db, actor.id);
    if (row.status !== 'awaiting_payment' && row.status !== 'awaiting_receipt') {
      return fail(409, 'Bu ödeme talebi artık düzenlenemez.');
    }
    if (row.payment_date && row.bank_reference === reference
      && dateOnly(row.payment_date)?.toISOString().slice(0, 10) === input.paymentDate.toISOString().slice(0, 10)) {
      return paymentRequestById(id, actor.id, db);
    }
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-bank-reference:${reference.toLowerCase()}`]);
    const duplicate = (await db.query<{ id: string }>(`SELECT id FROM community_chat_payment_requests
      WHERE lower(bank_reference)=lower($1) AND id<>$2 LIMIT 1`, [reference, id])).rows[0];
    if (duplicate) return fail(409, 'Bu banka işlem referansı başka bir ödeme talebinde kullanılmış.');
    await db.query(`UPDATE community_chat_payment_requests
      SET payment_date=$2::date,bank_reference=$3,status='awaiting_receipt'
      WHERE id=$1`, [id, input.paymentDate, reference]);
    await db.query(`INSERT INTO community_chat_payment_events(request_id,actor_id,event_type,details)
      VALUES($1,$2,'transfer_details_added',$3::jsonb)`,
    [id, actor.id, JSON.stringify({ paymentDate: input.paymentDate, bankReference: reference })]);
    return paymentRequestById(id, actor.id, db);
  });
  if (!updated) return fail(404, 'Ödeme talebi bulunamadı.');
  res.json(asPaymentRequest(updated));
}));

router.post('/community-chat/payment-requests/:id/receipt', route(async (req, res) => {
  const actor = await requirePerson(req);
  const id = uuid(req.params.id);
  const input = parse(RequestCommunityChatPaymentReceiptUploadBody, req.body);
  if (!ACCEPTED_RECEIPT_TYPES.has(input.contentType) || input.size > MAX_RECEIPT_BYTES) {
    return fail(400, 'JPG, PNG veya WebP biçiminde en fazla 5 MB resim seç.');
  }
  const result = await transaction(async (db) => {
    const request = (await db.query<{ user_id: string; status: string; receipt_client_id: string | null;
      receipt_content_type: string | null; receipt_size: number | null }>(
      `SELECT user_id,status,receipt_client_id,receipt_content_type,receipt_size
        FROM community_chat_payment_requests WHERE id=$1 FOR UPDATE`, [id],
    )).rows[0];
    if (!request || request.user_id !== actor.id) return fail(404, 'Ödeme talebi bulunamadı.');
    if (request.status !== 'awaiting_receipt') return fail(409, 'Ödeme tarihini ve banka referansını önce kaydet.');
    if (request.receipt_client_id === input.clientId && request.receipt_size === input.size
      && request.receipt_content_type === input.contentType) {
      return { ready: false, uploadUrl: await communityChatRoomProofUploadUrl(
        `${id}/${input.clientId}/source`, Date.now() + 15 * 60 * 1000,
      ) };
    }
    await db.query(`UPDATE community_chat_payment_requests
      SET receipt_client_id=$2,receipt_content_type=$3,receipt_size=$4,receipt_sha256=NULL,receipt_ready=false
      WHERE id=$1`, [id, input.clientId, input.contentType, input.size]);
    return { ready: false, uploadUrl: await communityChatRoomProofUploadUrl(
      `${id}/${input.clientId}/source`, Date.now() + 15 * 60 * 1000,
    ) };
  });
  res.json(result);
}));

router.post('/community-chat/payment-requests/:id/receipt/complete', route(async (req, res) => {
  const actor = await requirePerson(req);
  const id = uuid(req.params.id);
  const input = parse(CompleteCommunityChatPaymentReceiptUploadBody, req.body);
  const source = communityChatRoomProofObject(`${id}/${input.clientId}/source`);
  const result = await transaction(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-payment:${id}`]);
    const request = (await db.query<{
      user_id: string; purpose: string; visual_story_request_id: string | null; status: string;
      receipt_client_id: string | null; receipt_content_type: string | null; receipt_size: number | null; receipt_ready: boolean;
    }>(`SELECT user_id,purpose,visual_story_request_id,status,receipt_client_id,receipt_content_type,receipt_size,receipt_ready
      FROM community_chat_payment_requests WHERE id=$1 FOR UPDATE`, [id])).rows[0];
    if (!request || request.user_id !== actor.id) return fail(404, 'Ödeme talebi bulunamadı.');
    if (request.receipt_ready && request.receipt_client_id === input.clientId) {
      return { ready: true, cleanupSource: true };
    }
    if (request.status !== 'awaiting_receipt') return fail(409, 'Sonuçlandırılmış ödeme talebine dekont eklenemez.');
    if (request.purpose === 'visual_story_book_access' && request.visual_story_request_id) {
      const chapterRequest = await db.query(`SELECT 1 FROM visual_story_chapter_requests
        WHERE id=$1 AND requester_id=$2 AND status='awaiting_payment' FOR UPDATE`,
      [request.visual_story_request_id, actor.id]);
      if (!chapterRequest.rowCount) return fail(409, 'Bölüm paketi durumu değişti; dekont gönderilemedi.');
    }
    if (request.receipt_client_id !== input.clientId || !request.receipt_content_type || !request.receipt_size) {
      return fail(409, 'Resim yüklemesi bulunamadı. Aynı yüklemeyi yeniden başlat.');
    }
    if (!ACCEPTED_RECEIPT_TYPES.has(request.receipt_content_type)
      || request.receipt_size < 1 || request.receipt_size > MAX_RECEIPT_BYTES) {
      return fail(400, 'Dekont türü veya boyutu geçersiz.');
    }
    const [metadata] = await source.getMetadata();
    if (Number(metadata.size) !== request.receipt_size) return fail(400, 'Yüklenen resmin boyutu doğrulanamadı.');
    const [bytes] = await source.download({ start: 0, end: MAX_RECEIPT_BYTES - 1 });
    if (bytes.length !== request.receipt_size || bytes.length > MAX_RECEIPT_BYTES) {
      return fail(400, 'Yüklenen resmin boyutu geçersiz.');
    }
    const validHeader = request.receipt_content_type === 'image/jpeg'
      ? bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
      : request.receipt_content_type === 'image/png'
        ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
    if (!validHeader) return fail(400, 'Geçerli bir JPEG, PNG veya WebP dekont seç.');
    const normalized = await sharp(bytes, { failOn: 'error', limitInputPixels: 20_000_000, animated: false })
      .rotate().resize({ width: 1400, height: 1800, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 84, mozjpeg: true }).toBuffer();
    if (!normalized.length || normalized.length > MAX_RECEIPT_BYTES) return fail(400, 'İşlenmiş dekont boyutu geçersiz.');
    const hash = createHash('sha256').update(normalized).digest('hex');
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-receipt-hash:${hash}`]);
    const duplicate = (await db.query<{ id: string }>(`SELECT id FROM community_chat_payment_requests
      WHERE receipt_sha256=$1 AND id<>$2 LIMIT 1`, [hash, id])).rows[0];
    if (duplicate) return fail(409, 'Bu dekont daha önce başka bir ödeme talebinde kullanılmış.');
    await communityChatRoomProofObject(`${id}/${input.clientId}/receipt.jpg`).save(normalized, {
      resumable: false,
      contentType: 'image/jpeg',
      metadata: { cacheControl: 'private,no-store' },
    });
    const completed = await db.query(`UPDATE community_chat_payment_requests
      SET receipt_ready=true,receipt_sha256=$2,receipt_content_type='image/jpeg',receipt_size=$5,status='under_review',submitted_at=now()
      WHERE id=$1 AND user_id=$3 AND status='awaiting_receipt' AND receipt_client_id=$4`,
    [id, hash, actor.id, input.clientId, normalized.length]);
    if (completed.rowCount !== 1) return fail(409, 'Ödeme talebi değişti. Dekontu yeniden yükleyip dene.');
    if (request.purpose === 'visual_story_book_access' && request.visual_story_request_id) {
      const review = await db.query(`UPDATE visual_story_chapter_requests SET status='under_review'
        WHERE id=$1 AND requester_id=$2 AND status='awaiting_payment'`, [request.visual_story_request_id, actor.id]);
      if (review.rowCount !== 1) return fail(409, 'Bölüm paketi durumu değişti; ödeme incelemesi tamamlanamadı.');
    }
    await db.query(`INSERT INTO community_chat_payment_events(request_id,actor_id,event_type,details)
      VALUES($1,$2,'receipt_uploaded',$3::jsonb)`,
    [id, actor.id, JSON.stringify({ sha256: hash })]);
    await notifyCommunityChat(db, 'state');
    return { ready: true, cleanupSource: true };
  });
  if (result.cleanupSource) await source.delete({ ignoreNotFound: true });
  res.json({ ready: result.ready });
}));

router.get('/community-chat/payment-requests/:id/receipt', route(async (req, res) => {
  const actor = await requirePerson(req);
  const id = uuid(req.params.id);
  const request = (await pool.query<{ user_id: string; receipt_client_id: string | null; receipt_ready: boolean }>(
    `SELECT user_id,receipt_client_id,receipt_ready FROM community_chat_payment_requests WHERE id=$1`, [id],
  )).rows[0];
  if (!request || !request.receipt_ready || !request.receipt_client_id) return fail(404, 'Dekont bulunamadı.');
  if (request.user_id !== actor.id) await adminActor(req, pool, true);
  res.set({
    'Content-Type': 'image/jpeg', 'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private,no-store', Pragma: 'no-cache', 'Content-Disposition': 'inline',
  });
  const stream = communityChatRoomProofObject(`${id}/${request.receipt_client_id}/receipt.jpg`).createReadStream();
  stream.once('error', () => { if (!res.headersSent) res.status(404).end(); else res.destroy(); });
  res.once('close', () => stream.destroy());
  stream.pipe(res);
}));

export default router;
