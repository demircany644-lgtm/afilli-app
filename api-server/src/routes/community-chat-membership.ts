import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Router, type IRouter } from 'express';
import sharp from 'sharp';
import {
  CompleteCommunityChatPaymentReceiptUploadBody,
  CreateCommunityChatPaymentRequestBody,
  GetCommunityChatPaymentCheckoutResponse,
  GetCommunityChatMembershipResponse,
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
  getChatMembershipFeatures,
  getChatMembershipPreferences,
  publicChatMembershipPlan,
  type ChatMembershipDb,
} from '../lib/community-chat-membership-service';
import type { CommunityChatMembershipFeature, CommunityChatPaymentRequestInput } from '@workspace/api-zod';

const router: IRouter = Router();
const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;
const ACCEPTED_RECEIPT_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

type PaymentRequestRow = {
  id: string;
  purpose: 'membership' | 'room';
  planKey: string | null;
  tier: 'vip' | 'premium' | null;
  planName: string | null;
  amountTry: number;
  durationDays: number;
  roomTitle: string | null;
  roomDescription: string;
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
    planKey: row.planKey,
    tier: row.tier,
    planName: row.planName,
    amountTry: Number(row.amountTry),
    durationDays: Number(row.durationDays),
    roomTitle: row.roomTitle,
    roomDescription: row.roomDescription,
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
  const result = await db.query<PaymentRequestRow>(`SELECT id,purpose,plan_key AS "planKey",tier,
      plan_name AS "planName",amount_try AS "amountTry",duration_days AS "durationDays",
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
  const [plansResult, membership, preferences, features, paymentRows, settingsResult] = await Promise.all([
    pool.query<{
      id: string; planKey: string; tier: 'vip' | 'premium'; name: string; priceTry: number;
      durationDays: number; features: unknown; enabled: boolean; sortOrder: number;
    }>(`SELECT id,plan_key AS "planKey",tier,name,price_try AS "priceTry",duration_days AS "durationDays",
        features,enabled,sort_order AS "sortOrder"
       FROM community_chat_membership_plans WHERE enabled ORDER BY sort_order,created_at,id`),
    getActiveChatMembership(actor.id),
    getChatMembershipPreferences(actor.id),
    getChatMembershipFeatures(),
    pool.query<PaymentRequestRow>(`SELECT id,purpose,plan_key AS "planKey",tier,
        plan_name AS "planName",amount_try AS "amountTry",duration_days AS "durationDays",
        room_title AS "roomTitle",room_description AS "roomDescription",status,reference_code AS "referenceCode",
        payment_date AS "paymentDate",bank_reference AS "bankReference",receipt_ready AS "receiptReady",
        decision_reason AS "decisionReason",result_id AS "resultId",created_at AS "createdAt",
        submitted_at AS "submittedAt",decided_at AS "decidedAt"
      FROM community_chat_payment_requests WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 50`, [actor.id]),
    pool.query<{ roomFeeTry: number; roomDurationDays: number }>(`SELECT room_fee_try AS "roomFeeTry",
        room_duration_days AS "roomDurationDays" FROM community_chat_membership_settings WHERE id=true`),
  ]);
  const planValues: CommunityChatMembershipPlan[] = plansResult.rows.map(publicChatMembershipPlan);
  res.json(GetCommunityChatMembershipResponse.parse({
    plans: planValues,
    membership: membership ? {
      id: membership.id, tier: membership.tier, planName: membership.planName, source: membership.source,
      startsAt: membership.startsAt, expiresAt: membership.expiresAt,
    } : null,
    payments: paymentRows.rows.map(asPaymentRequest),
    preferences,
    features,
    roomFeeTry: Number(settingsResult.rows[0]?.roomFeeTry ?? 100),
    roomDurationDays: Number(settingsResult.rows[0]?.roomDurationDays ?? 30),
  }));
}));

router.get('/community-chat/payment-requests/:id/checkout', route(async (req, res) => {
  const actor = await requirePerson(req);
  const id = uuid(req.params.id);
  const row = (await pool.query<PaymentRequestRow & {
    userId: string; bankName: string; iban: string; payeeName: string; paymentDescription: string;
  }>(`SELECT id,user_id AS "userId",purpose,plan_key AS "planKey",tier,
      plan_name AS "planName",amount_try AS "amountTry",duration_days AS "durationDays",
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
  res.json(GetCommunityChatPaymentCheckoutResponse.parse({
    request: asPaymentRequest(row),
    bank: {
      bankName: row.bankName, iban: row.iban, payeeName: row.payeeName,
      amountTry: Number(row.amountTry), description: row.paymentDescription,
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
  if (input.purpose === 'membership' && !input.planKey) return fail(400, 'Bir abonelik paketi seç.');
  if (input.purpose === 'room' && (!input.roomTitle?.trim() || input.planKey)) return fail(400, 'Oda adını kontrol et.');
  const created = await transaction(async (db) => {
    await assertCanCommunicate(db, actor.id);
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `community-chat-payment-create:${actor.id}:${input.purpose}:${input.clientId}`,
    ]);
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `community-chat-payment-open:${actor.id}:${input.purpose}`,
    ]);
    const replay = (await db.query<PaymentRequestRow & {
      bankName: string; iban: string; payeeName: string; paymentDescription: string;
    }>(`SELECT id,purpose,plan_key AS "planKey",tier,plan_name AS "planName",
        amount_try AS "amountTry",duration_days AS "durationDays",room_title AS "roomTitle",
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
          : replay.roomTitle === input.roomTitle?.trim() && replay.roomDescription === (input.roomDescription ?? '').trim());
      if (!same) return fail(409, 'Bu tekrar anahtarı başka bir istek için kullanılmış.');
      return { request: replay, bank: replay };
    }
    const openRequest = (await db.query<{ id: string }>(`SELECT id FROM community_chat_payment_requests
      WHERE user_id=$1 AND purpose=$2
        AND status IN ('awaiting_payment','awaiting_receipt','under_review')
      ORDER BY created_at DESC,id DESC LIMIT 1`, [actor.id, input.purpose])).rows[0];
    if (openRequest) return fail(409, 'Bu türde bekleyen bir ödeme talebin var. Önce mevcut talebini tamamla.');

    const settings = (await db.query<{
      bankName: string; iban: string; payeeName: string; paymentDescription: string;
      roomFeeTry: number; roomDurationDays: number;
    }>(`SELECT bank_name AS "bankName",iban,payee_name AS "payeeName",
        payment_description AS "paymentDescription",room_fee_try AS "roomFeeTry",
        room_duration_days AS "roomDurationDays"
      FROM community_chat_membership_settings WHERE id=true FOR SHARE`)).rows[0];
    if (!settings) return fail(503, 'Sohbet ödemeleri henüz yapılandırılmadı.');
    ensureCheckoutBank(settings);

    let plan: {
      planKey: string; tier: 'vip' | 'premium'; name: string; priceTry: number; durationDays: number; features: unknown;
    } | null = null;
    if (input.purpose === 'membership') {
      const active = await getActiveChatMembership(actor.id, db);
      if (active) return fail(409, 'Aktif sohbet aboneliğin bitmeden yeni paket alamazsın.');
      plan = (await db.query<{ planKey: string; tier: 'vip' | 'premium'; name: string;
        priceTry: number; durationDays: number; features: unknown }>(`SELECT plan_key AS "planKey",tier,name,
          price_try AS "priceTry",duration_days AS "durationDays",features
        FROM community_chat_membership_plans WHERE plan_key=$1 AND enabled FOR SHARE`, [input.planKey])).rows[0] ?? null;
      if (!plan) return fail(404, 'Paket bulunamadı veya artık satışta değil.');
    }

    const requestId = randomUUID();
    const ref = referenceCode();
    const inserted = (await db.query<PaymentRequestRow>(`INSERT INTO community_chat_payment_requests(
        id,user_id,client_id,purpose,plan_key,tier,plan_name,plan_features,amount_try,duration_days,
        bank_name,iban,payee_name,payment_description,room_title,room_description,reference_code)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,$14,$15,$16,$17)
      RETURNING id,purpose,plan_key AS "planKey",tier,plan_name AS "planName",amount_try AS "amountTry",
        duration_days AS "durationDays",room_title AS "roomTitle",room_description AS "roomDescription",
        status,reference_code AS "referenceCode",payment_date AS "paymentDate",bank_reference AS "bankReference",
        receipt_ready AS "receiptReady",decision_reason AS "decisionReason",result_id AS "resultId",
        created_at AS "createdAt",submitted_at AS "submittedAt",decided_at AS "decidedAt"`,
    [
      requestId, actor.id, input.clientId, input.purpose, plan?.planKey ?? null, plan?.tier ?? null,
      plan?.name ?? 'Özel sohbet odası', JSON.stringify(plan ? plan.features : []),
      plan?.priceTry ?? settings.roomFeeTry, plan?.durationDays ?? settings.roomDurationDays,
      settings.bankName, settings.iban, settings.payeeName, settings.paymentDescription,
      input.purpose === 'room' ? input.roomTitle!.trim() : null,
      input.purpose === 'room' ? (input.roomDescription ?? '').trim() : '',
      ref,
    ])).rows[0];
    await db.query(`INSERT INTO community_chat_payment_events(request_id,actor_id,event_type,details)
      VALUES($1,$2,'created',$3::jsonb)`,
    [requestId, actor.id, JSON.stringify({ purpose: input.purpose, amountTry: plan?.priceTry ?? settings.roomFeeTry })]);
    return { request: inserted, bank: settings };
  });
  res.status(201).json({
    request: asPaymentRequest(created.request),
    bank: {
      bankName: created.bank.bankName,
      iban: created.bank.iban,
      payeeName: created.bank.payeeName,
      amountTry: Number(created.request.amountTry),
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
    await assertCanCommunicate(db, actor.id);
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-payment:${id}`]);
    const row = (await db.query<{ user_id: string; status: string; payment_date: Date | null; bank_reference: string | null }>(
      'SELECT user_id,status,payment_date,bank_reference FROM community_chat_payment_requests WHERE id=$1 FOR UPDATE', [id],
    )).rows[0];
    if (!row || row.user_id !== actor.id) return fail(404, 'Ödeme talebi bulunamadı.');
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
      user_id: string; status: string; receipt_client_id: string | null; receipt_content_type: string | null;
      receipt_size: number | null; receipt_ready: boolean;
    }>(`SELECT user_id,status,receipt_client_id,receipt_content_type,receipt_size,receipt_ready
      FROM community_chat_payment_requests WHERE id=$1 FOR UPDATE`, [id])).rows[0];
    if (!request || request.user_id !== actor.id) return fail(404, 'Ödeme talebi bulunamadı.');
    if (request.receipt_ready && request.receipt_client_id === input.clientId) {
      return { ready: true, cleanupSource: true };
    }
    if (request.status !== 'awaiting_receipt') return fail(409, 'Sonuçlandırılmış ödeme talebine dekont eklenemez.');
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
