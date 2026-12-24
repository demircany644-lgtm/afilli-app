import { randomUUID } from 'node:crypto';
import { Router, type IRouter } from 'express';
import {
  DecideAdminCommunityChatPaymentRequestBody,
  DecideAdminCommunityChatPaymentRequestResponse,
  GetAdminCommunityChatMembershipSettingsResponse,
  GetAdminCommunityChatMembershipsResponse,
  GetAdminCommunityChatPaymentRequestsResponse,
  GrantAdminCommunityChatMembershipBody,
  GrantAdminCommunityChatMembershipResponse,
  RevokeAdminCommunityChatMembershipBody,
  RevokeAdminCommunityChatMembershipResponse,
  UpdateAdminCommunityChatMembershipSettingsBody,
  UpdateAdminCommunityChatMembershipSettingsResponse,
  type AdminCommunityChatMembershipSettingsInput,
  type AdminCommunityChatPaymentRequest,
  type CommunityChatMembershipFeature,
  type CommunityChatMembership,
} from '@workspace/api-zod';
import { pool, type PoolClient } from '@workspace/db';
import { adminActor, adminWrite, audit, reasonText } from '../lib/admin';
import { fail, parse, route, uuid } from '../lib/community';
import { notifyCommunityChat } from '../lib/community-chat-events';
import {
  CHAT_MEMBERSHIP_FEATURES,
  ensureChatMembershipSettings,
  getActiveChatMembership,
  getChatMembershipFeatures,
} from '../lib/community-chat-membership-service';
import { publicBook } from '../lib/book-access';
import { notifyBookRecommendations } from '../lib/book-recommendation-events';

const router: IRouter = Router();
const FEATURE_KEYS = new Set(CHAT_MEMBERSHIP_FEATURES.map((feature) => feature.key));

type PaymentRow = {
  id: string; userId: string; nickname: string; purpose: 'membership' | 'room' | 'book_promotion' | 'profile_product'
    | 'visual_story_creator_access' | 'visual_story_book_access';
  profileProductKey?: 'afilli_premium' | 'writer_badge_writer' | 'writer_badge_master' | null;
  planKey: string | null; tier: 'vip' | 'premium' | null; planName: string | null;
  amountTry: number; amountKurus?: number | null; durationDays: number; roomTitle: string | null;
  roomDescription: string; promotionBookId?: string | null; promotionBookTitle?: string | null;
  visualStoryBookId?: string | null; visualStoryRequestId?: string | null;
  status: AdminCommunityChatPaymentRequest['status']; referenceCode: string;
  paymentDate: Date | string | null; bankReference: string | null; receiptReady: boolean;
  receiptClientId: string | null; decisionReason: string | null; resultId: string | null;
  createdAt: Date | string; submittedAt: Date | string | null; decidedAt: Date | string | null;
};

function dateOnly(value: Date | string | null): Date | null {
  if (!value) return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(`${value}T00:00:00.000Z`);
  return new Date(value);
}

function adminPayment(row: PaymentRow): AdminCommunityChatPaymentRequest {
  return {
    id: row.id, userId: row.userId, nickname: row.nickname, purpose: row.purpose,
    profileProductKey: row.profileProductKey ?? null,
    planKey: row.planKey, tier: row.tier, planName: row.planName,
    amountTry: Number(row.amountTry), amountKurus: Number(row.amountKurus ?? Number(row.amountTry) * 100),
    durationDays: Number(row.durationDays), roomTitle: row.roomTitle, roomDescription: row.roomDescription,
    promotionBookId: row.promotionBookId ?? null, promotionBookTitle: row.promotionBookTitle ?? null, status: row.status,
    visualStoryBookId: row.visualStoryBookId ?? null, visualStoryRequestId: row.visualStoryRequestId ?? null,
    referenceCode: row.referenceCode, paymentDate: dateOnly(row.paymentDate),
    bankReference: row.bankReference, receiptReady: row.receiptReady,
    receiptClientId: row.receiptClientId, decisionReason: row.decisionReason,
    resultId: row.resultId, createdAt: new Date(row.createdAt),
    submittedAt: row.submittedAt ? new Date(row.submittedAt) : null,
    decidedAt: row.decidedAt ? new Date(row.decidedAt) : null,
  };
}

function isValidIban(value: string) {
  const iban = value.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const rearranged = `${iban.slice(4)}${iban.slice(0, 4)}`;
  let remainder = 0;
  for (const char of rearranged) {
    const digits = char >= 'A' && char <= 'Z' ? String(char.charCodeAt(0) - 55) : char;
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

function normalizeSettings(input: AdminCommunityChatMembershipSettingsInput) {
  const bankName = input.bankName.trim();
  const iban = input.iban.replace(/\s+/g, '').toUpperCase();
  const payeeName = input.payeeName.trim();
  if ([bankName, iban, payeeName].some(Boolean)
    && (!bankName || !payeeName || !isValidIban(iban))) {
    return fail(400, 'Banka adı, hesap sahibi ve geçerli IBAN bilgilerini birlikte gir.');
  }
  const plans = input.plans.map((plan) => {
    const benefits = plan.features.map((benefit) => benefit.trim());
    if (new Set(benefits).size !== benefits.length
      || benefits.some((benefit) => !benefit || benefit.length > 120)) {
      return fail(400, `“${plan.name}” paketindeki özellik açıklamalarını kontrol et.`);
    }
    return {
      ...plan,
      id: plan.id ?? randomUUID(),
      planKey: plan.planKey.trim(),
      name: plan.name.trim(),
      features: benefits,
    };
  });
  if (new Set(plans.map((plan) => plan.planKey)).size !== plans.length) {
    return fail(400, 'Paket kodları birbirinden farklı olmalı.');
  }
  if (new Set(input.features.map((feature) => feature.key)).size !== input.features.length
    || input.features.some((feature) => !FEATURE_KEYS.has(feature.key))) {
    return fail(400, 'Özellik ayarları yineleniyor veya tanınmıyor.');
  }
  const features = new Map(CHAT_MEMBERSHIP_FEATURES.map((feature) => [feature.key, feature]));
  for (const feature of input.features) features.set(feature.key, feature);
  return {
    bankName, iban, payeeName, paymentDescription: input.paymentDescription.trim(),
    profilePremiumPriceTry: input.profilePremiumPriceTry,
    writerBadgePriceTry: input.writerBadgePriceTry,
    masterWriterBadgePriceTry: input.masterWriterBadgePriceTry,
    roomFeeTry: input.roomFeeTry, roomDurationDays: input.roomDurationDays,
    plans, features: [...features.values()],
  };
}

async function readAdminSettings(db: typeof pool | PoolClient = pool) {
  await ensureChatMembershipSettings(db);
  const [setting, planRows, features] = await Promise.all([
    db.query(`SELECT bank_name AS "bankName",iban,payee_name AS "payeeName",
        payment_description AS "paymentDescription",
        profile_premium_price_try AS "profilePremiumPriceTry",
        writer_badge_price_try AS "writerBadgePriceTry",
        master_writer_badge_price_try AS "masterWriterBadgePriceTry",
        room_fee_try AS "roomFeeTry",
        room_duration_days AS "roomDurationDays"
      FROM community_chat_membership_settings WHERE id=true`),
    db.query(`SELECT id,plan_key AS "planKey",tier,name,price_try AS "priceTry",
        duration_days AS "durationDays",features,enabled,sort_order AS "sortOrder"
      FROM community_chat_membership_plans ORDER BY sort_order,created_at,id`),
    getChatMembershipFeatures(db),
  ]);
  const row = setting.rows[0] ?? {};
  return {
    bankName: row.bankName ?? '',
    iban: row.iban ?? '',
    payeeName: row.payeeName ?? '',
    paymentDescription: row.paymentDescription ?? '',
    profilePremiumPriceTry: Number(row.profilePremiumPriceTry ?? 0),
    writerBadgePriceTry: Number(row.writerBadgePriceTry ?? 0),
    masterWriterBadgePriceTry: Number(row.masterWriterBadgePriceTry ?? 0),
    roomFeeTry: Number(row.roomFeeTry ?? 100),
    roomDurationDays: Number(row.roomDurationDays ?? 30),
    plans: planRows.rows,
    features,
  };
}

router.get('/admin/community-chat/membership-settings', route(async (req, res) => {
  await adminActor(req, pool, true);
  res.json(GetAdminCommunityChatMembershipSettingsResponse.parse(await readAdminSettings()));
}));

router.get('/admin/community-chat/memberships', route(async (req, res) => {
  await adminActor(req, pool, true);
  const rows = await pool.query<{
    id: string; userId: string; nickname: string; accountRole: 'user' | 'vip' | 'master' | 'operator' | 'admin' | 'management' | 'superadmin';
    tier: 'vip' | 'premium'; planName: string;
    source: 'payment' | 'admin'; startsAt: Date; expiresAt: Date; revokedAt: Date | null; active: boolean;
  }>(`SELECT m.id,m.user_id AS "userId",u.nickname,COALESCE(a.role,'user') AS "accountRole",
      m.tier,m.plan_name AS "planName",m.source,
      m.starts_at AS "startsAt",m.expires_at AS "expiresAt",m.revoked_at AS "revokedAt",
      (m.revoked_at IS NULL AND m.starts_at<=clock_timestamp()
        AND m.expires_at>clock_timestamp()) AS active
    FROM community_chat_memberships m JOIN community_users u ON u.id=m.user_id
    LEFT JOIN afilli_auth_accounts a ON a.user_id=m.user_id
    ORDER BY active DESC,m.expires_at DESC,m.created_at DESC,m.id DESC LIMIT 300`);
  res.json(GetAdminCommunityChatMembershipsResponse.parse({ items: rows.rows }));
}));

router.put('/admin/community-chat/membership-settings', route(async (req, res) => {
  const input = parse(UpdateAdminCommunityChatMembershipSettingsBody, req.body);
  const settings = normalizeSettings(input);
  const updated = await adminWrite(req, true, async (db, actor) => {
    await ensureChatMembershipSettings(db);
    const before = await readAdminSettings(db);
    await db.query(`UPDATE community_chat_membership_settings SET bank_name=$1,iban=$2,payee_name=$3,
        payment_description=$4,profile_premium_price_try=$5,writer_badge_price_try=$6,
        master_writer_badge_price_try=$7,room_fee_try=$8,room_duration_days=$9,features=$10::jsonb,
        updated_by=$11,updated_at=now() WHERE id=true`,
    [settings.bankName, settings.iban, settings.payeeName, settings.paymentDescription,
      settings.profilePremiumPriceTry, settings.writerBadgePriceTry, settings.masterWriterBadgePriceTry,
      settings.roomFeeTry, settings.roomDurationDays, JSON.stringify(settings.features), actor.id]);
    const keys = settings.plans.map((plan) => plan.planKey);
    if (keys.length) {
      await db.query('DELETE FROM community_chat_membership_plans WHERE NOT (plan_key=ANY($1::text[]))', [keys]);
    } else await db.query('DELETE FROM community_chat_membership_plans');
    for (const plan of settings.plans) {
      await db.query(`INSERT INTO community_chat_membership_plans(
          id,plan_key,tier,name,price_try,duration_days,features,enabled,sort_order,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,now())
        ON CONFLICT(plan_key) DO UPDATE SET tier=excluded.tier,name=excluded.name,
          price_try=excluded.price_try,duration_days=excluded.duration_days,features=excluded.features,
          enabled=excluded.enabled,sort_order=excluded.sort_order,updated_at=now()`,
      [plan.id, plan.planKey, plan.tier, plan.name, plan.priceTry, plan.durationDays,
        JSON.stringify(plan.features), plan.enabled, plan.sortOrder]);
    }
    const bankMasked = (value: string) => value ? `${value.slice(0, 4)}••••${value.slice(-4)}` : '';
    await audit(db, actor.id, 'community_chat.membership_settings', 'community_chat', 'membership_settings',
      'Sohbet abonelik ayarları güncellendi.', {
        before: {
          bankName: before.bankName, iban: bankMasked(before.iban), roomFeeTry: before.roomFeeTry,
          roomDurationDays: before.roomDurationDays, planCount: before.plans.length,
          profilePrices: [before.profilePremiumPriceTry, before.writerBadgePriceTry, before.masterWriterBadgePriceTry],
        },
        after: {
          bankName: settings.bankName, iban: bankMasked(settings.iban), roomFeeTry: settings.roomFeeTry,
          roomDurationDays: settings.roomDurationDays, planCount: settings.plans.length,
          profilePrices: [settings.profilePremiumPriceTry, settings.writerBadgePriceTry, settings.masterWriterBadgePriceTry],
        },
      });
    await notifyCommunityChat(db, 'settings');
    return readAdminSettings(db);
  });
  res.json(UpdateAdminCommunityChatMembershipSettingsResponse.parse(updated));
}));

router.get('/admin/community-chat/payment-requests', route(async (req, res) => {
  const purpose = req.query.purpose;
  const status = req.query.status;
  await adminActor(req, pool, purpose !== 'book_promotion');
  if (purpose !== undefined && purpose !== 'membership' && purpose !== 'room'
    && purpose !== 'book_promotion' && purpose !== 'profile_product' && purpose !== 'visual_story') {
    return fail(400, 'Geçersiz talep türü.');
  }
  if (status !== undefined && !['awaiting_payment', 'awaiting_receipt', 'under_review', 'approved', 'rejected'].includes(String(status))) {
    return fail(400, 'Geçersiz ödeme durumu.');
  }
  const rows = await pool.query<PaymentRow>(`SELECT p.id,p.user_id AS "userId",u.nickname,p.purpose,
      p.profile_product_key AS "profileProductKey",
      p.plan_key AS "planKey",p.tier,p.plan_name AS "planName",p.amount_try AS "amountTry",
      COALESCE(p.amount_kurus,p.amount_try*100) AS "amountKurus",
      p.duration_days AS "durationDays",p.room_title AS "roomTitle",p.room_description AS "roomDescription",
      p.promotion_book_id AS "promotionBookId",bpr.book_title AS "promotionBookTitle",
      p.visual_story_book_id AS "visualStoryBookId",p.visual_story_request_id AS "visualStoryRequestId",
      p.status,p.reference_code AS "referenceCode",p.payment_date AS "paymentDate",
      p.bank_reference AS "bankReference",p.receipt_ready AS "receiptReady",
      p.receipt_client_id AS "receiptClientId",p.decision_reason AS "decisionReason",
      p.result_id AS "resultId",p.created_at AS "createdAt",p.submitted_at AS "submittedAt",
      p.decided_at AS "decidedAt"
    FROM community_chat_payment_requests p JOIN community_users u ON u.id=p.user_id
    LEFT JOIN book_promotion_requests bpr ON bpr.payment_request_id=p.id
    WHERE (($1::text IS NULL AND p.purpose IN ('membership','room'))
      OR ($1='visual_story' AND p.purpose IN ('visual_story_creator_access','visual_story_book_access'))
      OR p.purpose=$1) AND ($2::text IS NULL OR p.status=$2)
    ORDER BY (p.status='under_review') DESC,p.created_at DESC,p.id DESC LIMIT 300`,
  [purpose ?? null, status ?? null]);
  res.json(GetAdminCommunityChatPaymentRequestsResponse.parse(rows.rows.map(adminPayment)));
}));

async function addPaymentNotice(db: PoolClient, userId: string, kind: string, eventKey: string, message: string, roomId: string | null = null) {
  await db.query(`INSERT INTO community_chat_room_notices(room_id,recipient_id,kind,event_key,message)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT(event_key) DO NOTHING`, [roomId, userId, kind, eventKey, message]);
}

const PROFILE_PRODUCT_LABELS = {
  afilli_premium: 'Afilli Premium Üyelik',
  writer_badge_writer: 'Yazar Rozeti',
  writer_badge_master: 'Usta Yazar Rozeti',
} as const;

async function addProfileProductNotice(
  db: PoolClient,
  userId: string,
  paymentRequestId: string,
  productKey: keyof typeof PROFILE_PRODUCT_LABELS,
  decision: 'approved' | 'rejected',
) {
  const product = PROFILE_PRODUCT_LABELS[productKey];
  const message = decision === 'approved'
    ? `${product} satın alma talebin onaylandı ve profilinde etkinleştirildi.`
    : `${product} satın alma talebin reddedildi. Erişim tanımlanmadı.`;
  await db.query(`INSERT INTO social_notifications(
      recipient_id,actor_id,kind,event_key,notification_body)
    VALUES($1,$1,'profile_product',$2,$3)
    ON CONFLICT(recipient_id,event_key) DO NOTHING`,
  [userId, `profile-product-payment:${paymentRequestId}:${decision}`, message]);
}

async function addBookPromotionDecisionNotice(
  db: PoolClient,
  userId: string,
  paymentRequestId: string,
  bookId: string | null,
  decision: 'approved' | 'rejected',
) {
  const request = (await db.query<{
    bookTitle: string;
    durationDays: number;
    amountKurus: number | null;
    requestedAt: Date;
  }>(`SELECT bpr.book_title AS "bookTitle",bpr.duration_days AS "durationDays",
      p.amount_kurus AS "amountKurus",bpr.requested_at AS "requestedAt"
    FROM book_promotion_requests bpr
    LEFT JOIN community_chat_payment_requests p ON p.id=bpr.payment_request_id
    WHERE bpr.payment_request_id=$1 AND bpr.author_id=$2`,
  [paymentRequestId, userId])).rows[0];
  if (!request) throw new Error('The book promotion decision request snapshot is missing.');
  const requestedAt = new Intl.DateTimeFormat('tr-TR', {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul',
  }).format(new Date(request.requestedAt));
  const amount = request.amountKurus == null ? '' : ` · ${new Intl.NumberFormat('tr-TR', {
    style: 'currency', currency: 'TRY',
  }).format(Number(request.amountKurus) / 100)}`;
  const outcome = decision === 'approved'
    ? 'onaylandı ve tanıtım süresi başladı'
    : 'reddedildi';
  const message = `“${request.bookTitle}” kitabı için ${requestedAt} tarihinde oluşturduğun `
    + `${request.durationDays} günlük ücretli tanıtım talebin${amount} ${outcome}.`;
  await db.query(`INSERT INTO social_notifications(
      recipient_id,actor_id,kind,event_key,book_id,notification_body)
    VALUES($1,$1,'book_promotion',$2,$3,$4)
    ON CONFLICT(recipient_id,event_key) DO NOTHING`,
  [userId, `book-promotion-payment:${paymentRequestId}:${decision}`, bookId, message]);
}

async function addVisualStoryPaymentNotice(
  db: PoolClient,
  userId: string,
  paymentRequestId: string,
  bookId: string | null,
  decision: 'approved' | 'rejected',
  planName: string,
  reason: string,
) {
  const message = decision === 'approved'
    ? `${planName} ödemen onaylandı ve Görsel Hikâye erişimin açıldı.`
    : `Görsel Hikâye ödeme talebin reddedildi. Gerekçe: ${reason}`;
  await db.query(`INSERT INTO social_notifications(
      recipient_id,actor_id,kind,event_key,visual_story_book_id,notification_body)
    VALUES($1,$1,'visual_story_payment',$2,$3,$4)
    ON CONFLICT(recipient_id,event_key) DO NOTHING`,
  [userId, `visual-story-payment:${paymentRequestId}:${decision}`, bookId, message]);
}

router.put('/admin/community-chat/payment-requests/:id', route(async (req, res) => {
  const id = uuid(req.params.id);
  const input = parse(DecideAdminCommunityChatPaymentRequestBody, req.body);
  const reason = reasonText(input.reason);
  const result = await adminWrite(req, false, async (db, actor) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-payment:${id}`]);
    const payment = (await db.query<PaymentRow & { plan_features: unknown }>(`SELECT p.id,p.user_id AS "userId",
        u.nickname,p.purpose,p.profile_product_key AS "profileProductKey",
        p.plan_key AS "planKey",p.tier,p.plan_name AS "planName",
        p.amount_try AS "amountTry",COALESCE(p.amount_kurus,p.amount_try*100) AS "amountKurus",
        p.duration_days AS "durationDays",p.room_title AS "roomTitle",p.room_description AS "roomDescription",
        p.promotion_book_id AS "promotionBookId",bpr.book_title AS "promotionBookTitle",p.status,
        p.visual_story_book_id AS "visualStoryBookId",p.visual_story_request_id AS "visualStoryRequestId",
        p.reference_code AS "referenceCode",p.payment_date AS "paymentDate",
        p.bank_reference AS "bankReference",p.receipt_ready AS "receiptReady",
        p.receipt_client_id AS "receiptClientId",p.decision_reason AS "decisionReason",
        p.result_id AS "resultId",p.created_at AS "createdAt",p.submitted_at AS "submittedAt",
        p.decided_at AS "decidedAt",p.plan_features
      FROM community_chat_payment_requests p JOIN community_users u ON u.id=p.user_id
      LEFT JOIN book_promotion_requests bpr ON bpr.payment_request_id=p.id
      WHERE p.id=$1 FOR UPDATE OF p`, [id])).rows[0];
    if (!payment) return fail(404, 'Ödeme talebi bulunamadı.');
    if (payment.purpose !== 'book_promotion') await adminActor(req, db, true);
    if (payment.status === 'approved' || payment.status === 'rejected') {
      const same = (payment.status === 'approved' && input.decision === 'approve')
        || (payment.status === 'rejected' && input.decision === 'reject');
      if (!same) return fail(409, 'Bu ödeme talebi daha önce karara bağlandı.');
      return adminPayment(payment);
    }
    if (payment.purpose === 'profile_product' && !payment.profileProductKey) {
      return fail(409, 'Profil ürünü talebi geçersiz.');
    }
    if (input.decision === 'approve' && (payment.status !== 'under_review' || !payment.receiptReady
      || !payment.receiptClientId || !payment.paymentDate || !payment.bankReference)) {
      return fail(409, 'Ödeme talebi ancak dekont ve banka işlem bilgileri geldikten sonra onaylanabilir.');
    }

    let resultId: string | null = null;
    if (input.decision === 'approve') {
      if (payment.purpose === 'membership') {
        await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-membership:${payment.userId}`]);
        if (await getActiveChatMembership(payment.userId, db)) {
          return fail(409, 'Kullanıcının zaten aktif bir sohbet üyeliği var; talep değiştirilmedi.');
        }
        const features = Array.isArray(payment.plan_features)
          ? payment.plan_features.filter((item): item is string => typeof item === 'string') : [];
        const membership = (await db.query<{ id: string }>(`INSERT INTO community_chat_memberships(
            user_id,payment_request_id,tier,plan_name,source,features,starts_at,expires_at,granted_by)
          VALUES($1,$2,$3,$4,'payment',$5::jsonb,clock_timestamp(),
            clock_timestamp()+make_interval(days=>$6),$7) RETURNING id`,
        [payment.userId, id, payment.tier, payment.planName, JSON.stringify(features), payment.durationDays, actor.id])).rows[0];
        resultId = membership.id;
        await db.query(`INSERT INTO community_chat_payment_events(request_id,actor_id,event_type,details)
          VALUES($1,$2,'membership_granted',$3::jsonb)`,
        [id, actor.id, JSON.stringify({ membershipId: resultId, expiresInDays: payment.durationDays })]);
        await addPaymentNotice(db, payment.userId, 'membership_approved', `chat-payment:${id}:approved`,
          `${payment.planName} sohbet aboneliğin etkinleştirildi.`);
      } else if (payment.purpose === 'room') {
        const roomId = randomUUID();
        resultId = roomId;
        await db.query(`INSERT INTO community_chat_rooms(id,owner_id,title,description,is_system,expires_at)
          VALUES($1,$2,$3,$4,false,clock_timestamp()+make_interval(days=>$5))`,
        [roomId, payment.userId, payment.roomTitle, payment.roomDescription, payment.durationDays]);
        await db.query(`INSERT INTO community_chat_room_requests(
            requester_id,title,description,status,room_id,fee_try,duration_days,receipt_client_id,
            receipt_content_type,receipt_size,receipt_ready,decision_reason,decided_by,created_at,decided_at)
          SELECT user_id,room_title,room_description,'approved',$2,amount_try,duration_days,
            receipt_client_id,'image/jpeg',receipt_size,true,$3,$4,created_at,now()
          FROM community_chat_payment_requests WHERE id=$1`,
        [id, roomId, reason, actor.id]);
        await db.query(`INSERT INTO community_chat_payment_events(request_id,actor_id,event_type,details)
          VALUES($1,$2,'room_created',$3::jsonb)`,
        [id, actor.id, JSON.stringify({ roomId, durationDays: payment.durationDays })]);
        await addPaymentNotice(db, payment.userId, 'room_request_approved', `chat-payment:${id}:approved`,
          `“${payment.roomTitle}” odan banka ödemesi doğrulanarak açıldı.`, roomId);
      } else if (payment.purpose === 'profile_product') {
        const productKey = payment.profileProductKey;
        if (!productKey) return fail(409, 'Profil ürünü talebi geçersiz.');
        await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`profile-product:${payment.userId}:${productKey}`]);
        if (productKey === 'afilli_premium') {
          const applicationId = randomUUID();
          const active = (await db.query(`SELECT 1 FROM premium_memberships
            WHERE user_id=$1 AND status='active'
              AND (expires_at IS NULL OR expires_at>clock_timestamp()) FOR UPDATE`, [payment.userId])).rowCount;
          if (active) return fail(409, 'Kullanıcının Afilli Premium üyeliği zaten etkin.');
          await db.query(`INSERT INTO premium_applications(
              id,user_id,plan_name,status,created_at,decided_at,decided_by,decision)
            VALUES($1,$2,$3,'active',clock_timestamp(),clock_timestamp(),$4,'paid')`,
          [applicationId, payment.userId, payment.planName ?? 'Afilli Premium Üyelik', actor.id]);
          const granted = await db.query(`INSERT INTO premium_memberships(
              user_id,application_id,source,status,started_at,expires_at,verified_at,granted_by)
            VALUES($1,$2,'paid','active',clock_timestamp(),
              clock_timestamp()+make_interval(days=>$3),clock_timestamp(),$4)
            ON CONFLICT(user_id) DO UPDATE SET application_id=excluded.application_id,
              source='paid',status='active',started_at=clock_timestamp(),expires_at=excluded.expires_at,
              verified_at=clock_timestamp(),store_transaction_id=NULL,store_original_transaction_id=NULL,
              last_store_event_at=NULL,last_store_event_id=NULL,granted_by=excluded.granted_by,revoked_at=NULL
            WHERE premium_memberships.status<>'active'
              OR (premium_memberships.expires_at IS NOT NULL AND premium_memberships.expires_at<=clock_timestamp())
            RETURNING user_id`,
          [payment.userId, applicationId, payment.durationDays, actor.id]);
          if (!granted.rowCount) return fail(409, 'Afilli Premium erişimi değişti; talep onaylanmadı.');
          resultId = applicationId;
        } else {
          const badgeKey = productKey === 'writer_badge_writer' ? 'writer'
            : productKey === 'writer_badge_master' ? 'master' : null;
          if (!badgeKey) return fail(409, 'Yazar rozeti talebi geçersiz.');
          const inserted = await db.query(`INSERT INTO profile_purchased_badges(
              user_id,badge_key,payment_request_id,granted_by)
            VALUES($1,$2,$3,$4) ON CONFLICT(user_id,badge_key) DO NOTHING
            RETURNING payment_request_id`,
          [payment.userId, badgeKey, id, actor.id]);
          if (!inserted.rowCount) return fail(409, 'Bu yazar rozeti kullanıcıya daha önce tanımlanmış.');
          resultId = id;
        }
        await db.query(`INSERT INTO community_chat_payment_events(request_id,actor_id,event_type,details)
          VALUES($1,$2,'profile_product_granted',$3::jsonb)`,
        [id, actor.id, JSON.stringify({ productKey, resultId })]);
        await addProfileProductNotice(db, payment.userId, id, productKey, 'approved');
      } else if (payment.purpose === 'visual_story_creator_access'
        || payment.purpose === 'visual_story_book_access') {
        if (payment.purpose === 'visual_story_creator_access') {
          await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`visual-story-access:${payment.userId}`]);
          const existing = await db.query(
            'SELECT 1 FROM visual_story_creator_access WHERE user_id=$1 FOR UPDATE', [payment.userId],
          );
          if (existing.rowCount) return fail(409, 'Kullanıcının Görsel Hikâye yazar erişimi zaten açık.');
          await db.query(`INSERT INTO visual_story_creator_access(user_id,payment_request_id)
            VALUES($1,$2)`, [payment.userId, id]);
          resultId = id;
          await addVisualStoryPaymentNotice(db, payment.userId, id, null, 'approved', payment.planName ?? 'Yazar erişimi', reason);
        } else {
          if (!payment.visualStoryBookId || !payment.visualStoryRequestId) {
            return fail(409, 'Görsel Hikâye bölüm paketi hedefi eksik.');
          }
          await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',
            [`visual-story-book-access:${payment.visualStoryBookId}:${payment.userId}`]);
          const request = (await db.query<{ bookTitle: string; offeredPriceTry: number; offeredChapters: number }>(
            `SELECT b.title AS "bookTitle",r.offered_price_try AS "offeredPriceTry",
                r.offered_chapters AS "offeredChapters"
              FROM visual_story_chapter_requests r JOIN visual_story_books b ON b.id=r.book_id
              WHERE r.id=$1 AND r.book_id=$2 AND r.requester_id=$3 AND r.status='under_review'
              FOR UPDATE OF r,b`,
          [payment.visualStoryRequestId, payment.visualStoryBookId, payment.userId])).rows[0];
          if (!request || Number(request.offeredPriceTry) !== Number(payment.amountTry)) {
            return fail(409, 'Görsel Hikâye bölüm paketi artık onaylanabilir durumda değil.');
          }
          const existing = await db.query(
            'SELECT 1 FROM visual_story_book_access WHERE book_id=$1 AND user_id=$2 FOR UPDATE',
            [payment.visualStoryBookId, payment.userId],
          );
          if (existing.rowCount) return fail(409, 'Bu kitap için sınırsız bölüm hakkı zaten açık.');
          await db.query(`INSERT INTO visual_story_book_access(book_id,user_id,payment_request_id)
            VALUES($1,$2,$3)`, [payment.visualStoryBookId, payment.userId, id]);
          const approvedRequest = await db.query(`UPDATE visual_story_chapter_requests
            SET status='approved',decision_reason=$2,decided_by=$3,decided_at=clock_timestamp()
            WHERE id=$1 AND status='under_review'`, [payment.visualStoryRequestId, reason, actor.id]);
          if (approvedRequest.rowCount !== 1) return fail(409, 'Bölüm paketi durumu değişti; onay kaydedilmedi.');
          resultId = payment.visualStoryRequestId;
          await addVisualStoryPaymentNotice(db, payment.userId, id, payment.visualStoryBookId,
            'approved', `${request.bookTitle} · ${Number(request.offeredChapters)} bölüm paketi`, reason);
        }
        await db.query(`INSERT INTO community_chat_payment_events(request_id,actor_id,event_type,details)
          VALUES($1,$2,'approved',$3::jsonb)`,
        [id, actor.id, JSON.stringify({
          purpose: payment.purpose, visualStoryBookId: payment.visualStoryBookId ?? null,
          visualStoryRequestId: payment.visualStoryRequestId ?? null, resultId,
        })]);
      } else {
        const promotion = (await db.query<{ id: string; bookId: string | null; durationDays: number; status: string }>(
          `SELECT id,book_id AS "bookId",duration_days AS "durationDays",status
            FROM book_promotion_requests WHERE payment_request_id=$1 FOR UPDATE`, [id],
        )).rows[0];
        if (!promotion || !promotion.bookId || promotion.status !== 'pending') {
          return fail(409, 'Kitap tanıtım talebi artık onaylanabilir durumda değil.');
        }
        const published = (await db.query<{ visible: boolean }>(
          `SELECT ${publicBook()} AS visible FROM authored_books b WHERE b.id=$1`, [promotion.bookId],
        )).rows[0]?.visible;
        if (!published) return fail(409, 'Kitap artık yayımlanmıyor veya görünür değil; ödeme talebini reddet.');
        await db.query(`UPDATE book_promotion_requests SET status='expired'
          WHERE book_id=$1 AND id<>$2 AND status='active' AND expires_at<=clock_timestamp()`,
        [promotion.bookId, promotion.id]);
        const conflict = await db.query(`SELECT 1 FROM book_promotion_requests
          WHERE book_id=$1 AND id<>$2 AND (status='pending' OR (status='active' AND expires_at>clock_timestamp()))
          LIMIT 1`, [promotion.bookId, promotion.id]);
        if (conflict.rowCount) return fail(409, 'Bu kitapta başka bir bekleyen veya aktif tanıtım var.');
        await db.query(`UPDATE book_promotion_requests SET status='active',decision='paid',decision_note=$2,
          decided_at=clock_timestamp(),decided_by=$3,starts_at=clock_timestamp(),
          expires_at=clock_timestamp()+($4::int*interval '1 day') WHERE id=$1`,
        [promotion.id, reason, actor.id, promotion.durationDays]);
        resultId = promotion.id;
        await addPaymentNotice(db, payment.userId, 'book_promotion_approved',
          `book-promotion:${id}:approved`, `Kitap tanıtımı onaylandı ve ${promotion.durationDays} gün boyunca başladı.`);
        await addBookPromotionDecisionNotice(db, payment.userId, id, promotion.bookId, 'approved');
        await notifyBookRecommendations(db);
      }
    } else {
      if (payment.purpose === 'book_promotion') {
        const rejectedPromotion = (await db.query<{ bookId: string | null }>(`UPDATE book_promotion_requests
          SET status='rejected',decision='reject',decision_note=$2,
            decided_at=clock_timestamp(),decided_by=$3
          WHERE payment_request_id=$1 AND status='pending'
          RETURNING book_id AS "bookId"`,
        [id, reason, actor.id])).rows[0];
        if (rejectedPromotion) {
          await addBookPromotionDecisionNotice(db, payment.userId, id, rejectedPromotion.bookId, 'rejected');
        }
        await addPaymentNotice(db, payment.userId, 'book_promotion_rejected',
          `book-promotion:${id}:rejected`, 'Kitap tanıtım ödeme talebin reddedildi.');
      } else if (payment.purpose === 'profile_product' && payment.profileProductKey) {
        await addProfileProductNotice(db, payment.userId, id, payment.profileProductKey, 'rejected');
      } else if (payment.purpose === 'visual_story_creator_access'
        || payment.purpose === 'visual_story_book_access') {
        if (payment.purpose === 'visual_story_book_access') {
          const rejectedRequest = await db.query(`UPDATE visual_story_chapter_requests
            SET status='rejected',decision_reason=$2,decided_by=$3,decided_at=clock_timestamp()
            WHERE id=$1 AND requester_id=$4 AND status IN ('awaiting_payment','under_review')`,
          [payment.visualStoryRequestId, reason, actor.id, payment.userId]);
          if (rejectedRequest.rowCount !== 1) return fail(409, 'Bölüm paketi durumu değişti; ret kaydedilmedi.');
        }
        await addVisualStoryPaymentNotice(db, payment.userId, id,
          payment.visualStoryBookId ?? null, 'rejected', payment.planName ?? 'Görsel Hikâye erişimi', reason);
      }
      await db.query(`INSERT INTO community_chat_payment_events(request_id,actor_id,event_type,details)
        VALUES($1,$2,'rejected',$3::jsonb)`, [id, actor.id, JSON.stringify({ reason })]);
      if (payment.purpose !== 'book_promotion' && payment.purpose !== 'profile_product'
        && payment.purpose !== 'visual_story_creator_access' && payment.purpose !== 'visual_story_book_access') {
        await addPaymentNotice(db, payment.userId,
          payment.purpose === 'room' ? 'room_payment_rejected' : 'membership_rejected',
          `chat-payment:${id}:rejected`, `Ödeme talebin reddedildi: ${reason}`);
      }
    }

    const status = input.decision === 'approve' ? 'approved' : 'rejected';
    await db.query(`UPDATE community_chat_payment_requests
      SET status=$2,decision_reason=$3,decided_by=$4,decided_at=clock_timestamp(),result_id=$5,
        retry_after=CASE WHEN $2='rejected' THEN clock_timestamp()+INTERVAL '24 hours' ELSE retry_after END
      WHERE id=$1`, [id, status, reason, actor.id, resultId]);
    await audit(db, actor.id, payment.purpose === 'book_promotion' ? 'book_promotion.payment_decide'
      : payment.purpose === 'profile_product' ? 'profile_product.payment_decide'
        : payment.purpose === 'visual_story_creator_access' || payment.purpose === 'visual_story_book_access'
          ? 'visual_story.payment_decide' : 'community_chat.payment_decide',
      'community_chat_payment_request', id,
      reason, { decision: input.decision, purpose: payment.purpose, amountTry: payment.amountTry,
        amountKurus: payment.amountKurus,
        planKey: payment.planKey, profileProductKey: payment.profileProductKey ?? null,
        referenceCode: payment.referenceCode, resultId });
    if (payment.purpose !== 'book_promotion' && payment.purpose !== 'profile_product'
      && payment.purpose !== 'visual_story_creator_access' && payment.purpose !== 'visual_story_book_access') {
      await notifyCommunityChat(db, payment.purpose === 'room' && input.decision === 'approve' ? 'rooms' : 'state',
        payment.purpose === 'room' && input.decision === 'approve' ? resultId ?? undefined : undefined);
    }
    const refreshed = (await db.query<PaymentRow>(`SELECT p.id,p.user_id AS "userId",u.nickname,p.purpose,
        p.profile_product_key AS "profileProductKey",p.plan_key AS "planKey",p.tier,p.plan_name AS "planName",p.amount_try AS "amountTry",
        COALESCE(p.amount_kurus,p.amount_try*100) AS "amountKurus",p.duration_days AS "durationDays",
        p.room_title AS "roomTitle",p.room_description AS "roomDescription",
        p.promotion_book_id AS "promotionBookId",bpr.book_title AS "promotionBookTitle",
        p.visual_story_book_id AS "visualStoryBookId",p.visual_story_request_id AS "visualStoryRequestId",
        p.status,p.reference_code AS "referenceCode",p.payment_date AS "paymentDate",
        p.bank_reference AS "bankReference",p.receipt_ready AS "receiptReady",
        p.receipt_client_id AS "receiptClientId",p.decision_reason AS "decisionReason",
        p.result_id AS "resultId",p.created_at AS "createdAt",p.submitted_at AS "submittedAt",
        p.decided_at AS "decidedAt"
      FROM community_chat_payment_requests p JOIN community_users u ON u.id=p.user_id
      LEFT JOIN book_promotion_requests bpr ON bpr.payment_request_id=p.id WHERE p.id=$1`, [id])).rows[0];
    return adminPayment(refreshed);
  });
  res.json(DecideAdminCommunityChatPaymentRequestResponse.parse(result));
}));

router.post('/admin/community-chat/memberships/:userId', route(async (req, res) => {
  const userId = String(req.params.userId);
  const input = parse(GrantAdminCommunityChatMembershipBody, req.body);
  const reason = reasonText(input.reason);
  const result = await adminWrite(req, true, async (db, actor) => {
    const user = (await db.query<{ nickname: string; role: string; disabled: boolean }>(`SELECT u.nickname,a.role,a.disabled
      FROM community_users u JOIN afilli_auth_accounts a ON a.user_id=u.id
      WHERE u.id=$1 FOR SHARE OF u,a`, [userId])).rows[0];
    if (!user) return fail(404, 'Kullanıcı bulunamadı.');
    if (user.disabled) return fail(409, 'Askıdaki hesaba sohbet üyeliği tanımlanamaz.');

    const selectedPlan = input.planKey
      ? (await db.query<{ tier: 'vip' | 'premium'; name: string; features: unknown }>(`SELECT tier,name,features
          FROM community_chat_membership_plans
          WHERE plan_key=$1 AND enabled FOR SHARE`, [input.planKey])).rows[0]
      : null;
    if (input.planKey && !selectedPlan) return fail(409, 'Seçilen sohbet paketi artık kullanılamıyor.');

    const hasCustomDates = input.startsAt !== undefined || input.expiresAt !== undefined;
    if (hasCustomDates && (!input.startsAt || !input.expiresAt)) {
      return fail(400, 'Başlangıç ve bitiş tarihleri birlikte girilmelidir.');
    }
    if (input.planKey && !hasCustomDates) return fail(400, 'Paket ataması için başlangıç ve bitiş tarihleri gereklidir.');
    if (!input.planKey && (!input.tier || !input.durationDays)) {
      return fail(400, 'Paket seçin veya eski biçimde seviye ve süre girin.');
    }
    const startsAt = input.startsAt ? new Date(input.startsAt) : new Date();
    const expiresAt = input.expiresAt
      ? new Date(input.expiresAt)
      : new Date(startsAt.getTime() + Number(input.durationDays) * 24 * 60 * 60 * 1000);
    if (!Number.isFinite(startsAt.getTime()) || !Number.isFinite(expiresAt.getTime())
      || expiresAt.getTime() <= startsAt.getTime()) {
      return fail(400, 'Bitiş tarihi başlangıç tarihinden sonra olmalıdır.');
    }
    if (expiresAt.getTime() - startsAt.getTime() > 365 * 24 * 60 * 60 * 1000) {
      return fail(400, 'Sohbet üyeliği en fazla 365 gün olabilir.');
    }
    if (expiresAt.getTime() <= Date.now()) return fail(400, 'Süresi bitmiş bir paket tanımlanamaz.');

    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-membership:${userId}`]);
    const overlap = await db.query(`SELECT id FROM community_chat_memberships
      WHERE user_id=$1 AND revoked_at IS NULL AND starts_at<$3 AND expires_at>$2
      ORDER BY starts_at DESC,id DESC LIMIT 1 FOR UPDATE`, [userId, startsAt, expiresAt]);
    if (overlap.rows[0]) return fail(409, 'Seçilen tarihler mevcut bir sohbet üyeliğiyle çakışıyor.');

    const tier = selectedPlan?.tier ?? input.tier!;
    const planName = selectedPlan?.name ?? `Yönetici ${tier.toUpperCase()}`;
    const savedFeatures = Array.isArray(selectedPlan?.features)
      ? selectedPlan.features.filter((item): item is string => typeof item === 'string')
      : CHAT_MEMBERSHIP_FEATURES
        .filter((feature) => feature.minimumTier === 'vip' || tier === 'premium')
        .map((feature) => feature.key);
    const row = (await db.query<{ id: string; startsAt: Date; expiresAt: Date; isScheduled: boolean }>(`INSERT INTO community_chat_memberships(
        user_id,tier,plan_name,source,features,starts_at,expires_at,granted_by)
      VALUES($1,$2,$3,'admin',$4::jsonb,$5::timestamptz,$6::timestamptz,$7)
      RETURNING id,starts_at AS "startsAt",expires_at AS "expiresAt",
        starts_at>clock_timestamp() AS "isScheduled"`,
    [userId, tier, planName, JSON.stringify(savedFeatures), startsAt.toISOString(), expiresAt.toISOString(), actor.id])).rows[0];
    const membership: CommunityChatMembership = {
      id: row.id, tier, planName,
      source: 'admin', startsAt: new Date(row.startsAt), expiresAt: new Date(row.expiresAt),
    };
    if (row.isScheduled) {
      const startsAtText = new Intl.DateTimeFormat('tr-TR', {
        dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Istanbul',
      }).format(membership.startsAt);
      await addPaymentNotice(db, userId, 'membership_approved', `chat-membership:${row.id}:scheduled`,
        `${membership.planName} sohbet üyeliğin ${startsAtText} tarihinde başlayacak. O zamana kadar üyelik özellikleri kullanılamayacak.`);
    } else {
      await addPaymentNotice(db, userId, 'membership_approved', `chat-membership:${row.id}:granted`,
        `${membership.planName} sohbet üyeliğin yönetici tarafından etkinleştirildi.`);
    }
    await audit(db, actor.id, 'community_chat.membership_grant', 'community_chat_membership', row.id,
      reason, { userId, accountRole: user.role, tier, planKey: input.planKey ?? null,
        planName, startsAt: membership.startsAt, expiresAt: membership.expiresAt });
    await notifyCommunityChat(db, 'state');
    return membership;
  });
  res.status(201).json(GrantAdminCommunityChatMembershipResponse.parse(result));
}));

router.delete('/admin/community-chat/memberships/:userId', route(async (req, res) => {
  const userId = String(req.params.userId);
  const input = parse(RevokeAdminCommunityChatMembershipBody, req.body);
  const reason = reasonText(input.reason);
  const result = await adminWrite(req, true, async (db, actor) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-membership:${userId}`]);
    const active = (await db.query<{ id: string; tier: 'vip' | 'premium'; planName: string;
      source: 'payment' | 'admin'; startsAt: Date; expiresAt: Date }>(`SELECT id,tier,plan_name AS "planName",
        source,starts_at AS "startsAt",expires_at AS "expiresAt"
      FROM community_chat_memberships WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp()
      ORDER BY expires_at DESC,created_at DESC,id DESC LIMIT 1 FOR UPDATE`, [userId])).rows[0];
    if (!active) return fail(404, 'Etkin sohbet üyeliği bulunamadı.');
    await db.query(`UPDATE community_chat_memberships SET revoked_at=clock_timestamp(),revoke_reason=$2
      WHERE id=$1`, [active.id, reason]);
    await addPaymentNotice(db, userId, 'membership_revoked', `chat-membership:${active.id}:revoked`,
      `Sohbet üyeliğin yönetici tarafından sonlandırıldı: ${reason}`);
    await audit(db, actor.id, 'community_chat.membership_revoke', 'community_chat_membership', active.id,
      reason, { userId, tier: active.tier });
    await notifyCommunityChat(db, 'state');
    const membership: CommunityChatMembership = {
      id: active.id, tier: active.tier, planName: active.planName, source: active.source,
      startsAt: new Date(active.startsAt), expiresAt: new Date(active.expiresAt),
    };
    return membership;
  });
  res.json(RevokeAdminCommunityChatMembershipResponse.parse(result));
}));

export default router;
