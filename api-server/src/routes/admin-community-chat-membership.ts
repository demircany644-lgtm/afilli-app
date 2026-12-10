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

const router: IRouter = Router();
const FEATURE_KEYS = new Set(CHAT_MEMBERSHIP_FEATURES.map((feature) => feature.key));

type PaymentRow = {
  id: string; userId: string; nickname: string; purpose: 'membership' | 'room';
  planKey: string | null; tier: 'vip' | 'premium' | null; planName: string | null;
  amountTry: number; durationDays: number; roomTitle: string | null; roomDescription: string;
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
    planKey: row.planKey, tier: row.tier, planName: row.planName,
    amountTry: Number(row.amountTry), durationDays: Number(row.durationDays),
    roomTitle: row.roomTitle, roomDescription: row.roomDescription, status: row.status,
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
    roomFeeTry: input.roomFeeTry, roomDurationDays: input.roomDurationDays,
    plans, features: [...features.values()],
  };
}

async function readAdminSettings(db: typeof pool | PoolClient = pool) {
  await ensureChatMembershipSettings(db);
  const [setting, planRows, features] = await Promise.all([
    db.query(`SELECT bank_name AS "bankName",iban,payee_name AS "payeeName",
        payment_description AS "paymentDescription",room_fee_try AS "roomFeeTry",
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
    userId: string; nickname: string; tier: 'vip' | 'premium'; planName: string;
    source: 'payment' | 'admin'; startsAt: Date; expiresAt: Date; revokedAt: Date | null; active: boolean;
  }>(`SELECT m.user_id AS "userId",u.nickname,m.tier,m.plan_name AS "planName",m.source,
      m.starts_at AS "startsAt",m.expires_at AS "expiresAt",m.revoked_at AS "revokedAt",
      (m.revoked_at IS NULL AND m.expires_at>clock_timestamp()) AS active
    FROM community_chat_memberships m JOIN community_users u ON u.id=m.user_id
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
        payment_description=$4,room_fee_try=$5,room_duration_days=$6,features=$7::jsonb,
        updated_by=$8,updated_at=now() WHERE id=true`,
    [settings.bankName, settings.iban, settings.payeeName, settings.paymentDescription,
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
        },
        after: {
          bankName: settings.bankName, iban: bankMasked(settings.iban), roomFeeTry: settings.roomFeeTry,
          roomDurationDays: settings.roomDurationDays, planCount: settings.plans.length,
        },
      });
    await notifyCommunityChat(db, 'settings');
    return readAdminSettings(db);
  });
  res.json(UpdateAdminCommunityChatMembershipSettingsResponse.parse(updated));
}));

router.get('/admin/community-chat/payment-requests', route(async (req, res) => {
  await adminActor(req, pool, true);
  const purpose = req.query.purpose;
  const status = req.query.status;
  if (purpose !== undefined && purpose !== 'membership' && purpose !== 'room') return fail(400, 'Geçersiz talep türü.');
  if (status !== undefined && !['awaiting_payment', 'awaiting_receipt', 'under_review', 'approved', 'rejected'].includes(String(status))) {
    return fail(400, 'Geçersiz ödeme durumu.');
  }
  const rows = await pool.query<PaymentRow>(`SELECT p.id,p.user_id AS "userId",u.nickname,p.purpose,
      p.plan_key AS "planKey",p.tier,p.plan_name AS "planName",p.amount_try AS "amountTry",
      p.duration_days AS "durationDays",p.room_title AS "roomTitle",p.room_description AS "roomDescription",
      p.status,p.reference_code AS "referenceCode",p.payment_date AS "paymentDate",
      p.bank_reference AS "bankReference",p.receipt_ready AS "receiptReady",
      p.receipt_client_id AS "receiptClientId",p.decision_reason AS "decisionReason",
      p.result_id AS "resultId",p.created_at AS "createdAt",p.submitted_at AS "submittedAt",
      p.decided_at AS "decidedAt"
    FROM community_chat_payment_requests p JOIN community_users u ON u.id=p.user_id
    WHERE ($1::text IS NULL OR p.purpose=$1) AND ($2::text IS NULL OR p.status=$2)
    ORDER BY (p.status='under_review') DESC,p.created_at DESC,p.id DESC LIMIT 300`,
  [purpose ?? null, status ?? null]);
  res.json(GetAdminCommunityChatPaymentRequestsResponse.parse(rows.rows.map(adminPayment)));
}));

async function addPaymentNotice(db: PoolClient, userId: string, kind: string, eventKey: string, message: string, roomId: string | null = null) {
  await db.query(`INSERT INTO community_chat_room_notices(room_id,recipient_id,kind,event_key,message)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT(event_key) DO NOTHING`, [roomId, userId, kind, eventKey, message]);
}

router.put('/admin/community-chat/payment-requests/:id', route(async (req, res) => {
  const id = uuid(req.params.id);
  const input = parse(DecideAdminCommunityChatPaymentRequestBody, req.body);
  const reason = reasonText(input.reason);
  const result = await adminWrite(req, true, async (db, actor) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-payment:${id}`]);
    const payment = (await db.query<PaymentRow & { plan_features: unknown }>(`SELECT p.id,p.user_id AS "userId",
        u.nickname,p.purpose,p.plan_key AS "planKey",p.tier,p.plan_name AS "planName",
        p.amount_try AS "amountTry",p.duration_days AS "durationDays",
        p.room_title AS "roomTitle",p.room_description AS "roomDescription",p.status,
        p.reference_code AS "referenceCode",p.payment_date AS "paymentDate",
        p.bank_reference AS "bankReference",p.receipt_ready AS "receiptReady",
        p.receipt_client_id AS "receiptClientId",p.decision_reason AS "decisionReason",
        p.result_id AS "resultId",p.created_at AS "createdAt",p.submitted_at AS "submittedAt",
        p.decided_at AS "decidedAt",p.plan_features
      FROM community_chat_payment_requests p JOIN community_users u ON u.id=p.user_id
      WHERE p.id=$1 FOR UPDATE OF p`, [id])).rows[0];
    if (!payment) return fail(404, 'Ödeme talebi bulunamadı.');
    if (payment.status === 'approved' || payment.status === 'rejected') {
      const same = (payment.status === 'approved' && input.decision === 'approve')
        || (payment.status === 'rejected' && input.decision === 'reject');
      if (!same) return fail(409, 'Bu ödeme talebi daha önce karara bağlandı.');
      return adminPayment(payment);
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
      } else {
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
      }
    } else {
      await db.query(`INSERT INTO community_chat_payment_events(request_id,actor_id,event_type,details)
        VALUES($1,$2,'rejected',$3::jsonb)`, [id, actor.id, JSON.stringify({ reason })]);
      await addPaymentNotice(db, payment.userId,
        payment.purpose === 'room' ? 'room_payment_rejected' : 'membership_rejected',
        `chat-payment:${id}:rejected`, `Ödeme talebin reddedildi: ${reason}`);
    }

    const status = input.decision === 'approve' ? 'approved' : 'rejected';
    await db.query(`UPDATE community_chat_payment_requests
      SET status=$2,decision_reason=$3,decided_by=$4,decided_at=clock_timestamp(),result_id=$5
      WHERE id=$1`, [id, status, reason, actor.id, resultId]);
    await audit(db, actor.id, 'community_chat.payment_decide', 'community_chat_payment_request', id,
      reason, { decision: input.decision, purpose: payment.purpose, amountTry: payment.amountTry,
        planKey: payment.planKey, referenceCode: payment.referenceCode, resultId });
    await notifyCommunityChat(db, payment.purpose === 'room' && input.decision === 'approve' ? 'rooms' : 'state',
      payment.purpose === 'room' && input.decision === 'approve' ? resultId ?? undefined : undefined);
    const refreshed = (await db.query<PaymentRow>(`SELECT p.id,p.user_id AS "userId",u.nickname,p.purpose,
        p.plan_key AS "planKey",p.tier,p.plan_name AS "planName",p.amount_try AS "amountTry",
        p.duration_days AS "durationDays",p.room_title AS "roomTitle",p.room_description AS "roomDescription",
        p.status,p.reference_code AS "referenceCode",p.payment_date AS "paymentDate",
        p.bank_reference AS "bankReference",p.receipt_ready AS "receiptReady",
        p.receipt_client_id AS "receiptClientId",p.decision_reason AS "decisionReason",
        p.result_id AS "resultId",p.created_at AS "createdAt",p.submitted_at AS "submittedAt",
        p.decided_at AS "decidedAt"
      FROM community_chat_payment_requests p JOIN community_users u ON u.id=p.user_id WHERE p.id=$1`, [id])).rows[0];
    return adminPayment(refreshed);
  });
  res.json(DecideAdminCommunityChatPaymentRequestResponse.parse(result));
}));

router.post('/admin/community-chat/memberships/:userId', route(async (req, res) => {
  const userId = String(req.params.userId);
  const input = parse(GrantAdminCommunityChatMembershipBody, req.body);
  const reason = reasonText(input.reason);
  const result = await adminWrite(req, true, async (db, actor) => {
    const user = (await db.query<{ nickname: string }>('SELECT nickname FROM community_users WHERE id=$1 FOR SHARE', [userId])).rows[0];
    if (!user) return fail(404, 'Kullanıcı bulunamadı.');
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-membership:${userId}`]);
    if (await getActiveChatMembership(userId, db)) return fail(409, 'Kullanıcının zaten aktif bir sohbet üyeliği var.');
    const keys = CHAT_MEMBERSHIP_FEATURES
      .filter((feature) => feature.minimumTier === 'vip' || input.tier === 'premium')
      .map((feature) => feature.key);
    const row = (await db.query<{ id: string; startsAt: Date; expiresAt: Date }>(`INSERT INTO community_chat_memberships(
        user_id,tier,plan_name,source,features,starts_at,expires_at,granted_by)
      VALUES($1,$2,$3,'admin',$4::jsonb,clock_timestamp(),
        clock_timestamp()+make_interval(days=>$5),$6)
      RETURNING id,starts_at AS "startsAt",expires_at AS "expiresAt"`,
    [userId, input.tier, `Yönetici ${input.tier.toUpperCase()}`, JSON.stringify(keys), input.durationDays, actor.id])).rows[0];
    const membership: CommunityChatMembership = {
      id: row.id, tier: input.tier, planName: `Yönetici ${input.tier.toUpperCase()}`,
      source: 'admin', startsAt: new Date(row.startsAt), expiresAt: new Date(row.expiresAt),
    };
    await addPaymentNotice(db, userId, 'membership_approved', `chat-membership:${row.id}:granted`,
      `${membership.planName} sohbet üyeliğin yönetici tarafından etkinleştirildi.`);
    await audit(db, actor.id, 'community_chat.membership_grant', 'community_chat_membership', row.id,
      reason, { userId, tier: input.tier, durationDays: input.durationDays });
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
