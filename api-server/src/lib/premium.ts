import { pool, type PoolClient } from '@workspace/db';
import type { PremiumAccount, PremiumApplication, PremiumPreferences } from '@workspace/api-zod';
import { transaction } from './community';
import {
  revenueCatConfig, revenueCatWebhookAccessChange, verifyActiveRevenueCatEntitlement,
  type RevenueCatWebhookEvent,
} from './revenuecat-premium';
import { billingEnabled } from './billing';
import { coinPremiumPassAccount } from './coin-premium';
import { writerShareRewardPremiumSql } from './premium-features';

export const DEFAULT_PREMIUM_PREFERENCES: PremiumPreferences = {
  profileFrame: 'classic', profileBackground: 'classic', chatEffect: 'none', storeDesign: 'classic',
  usernameColor: 'default', usernameEffect: 'none',
  updatedAt: new Date(0),
};

type Db = PoolClient | typeof pool;
type ApplicationRow = {
  id: string; packageIdentifier: string | null; productIdentifier: string | null; planName: string; status: PremiumApplication['status']; createdAt: Date;
};

export const PREMIUM_EXPIRY_REMINDER_DAYS = 3;

export async function assertPremiumSchema() {
  const result = await pool.query(`SELECT
    (SELECT count(*) FROM information_schema.tables WHERE table_schema=current_schema()
      AND table_name IN ('premium_applications','premium_memberships','premium_style_preferences','coin_premium_passes'))=4
    AND (SELECT count(*) FROM information_schema.columns WHERE table_schema=current_schema()
      AND table_name='social_notifications' AND column_name IN ('application_id','notification_body'))=2
    AND (SELECT count(*) FROM information_schema.columns WHERE table_schema=current_schema()
      AND table_name='premium_memberships' AND column_name IN ('product_id','product_identifier',
        'store_transaction_id','store_original_transaction_id','last_store_event_at','last_store_event_id'))=6 AS ready`);
  if (!result.rows[0]?.ready) {
    throw new Error('Premium release blocked: apply the additive premium schema before serving production traffic.');
  }
}

export function applicationRecord(row: ApplicationRow): PremiumApplication {
  return { ...row, createdAt: new Date(row.createdAt) };
}

export async function notifyPremiumStatus(
  db: Db, userId: string, actorId: string, applicationId: string, status: string, eventKey = status,
) {
  const body = status === 'pending'
    ? 'Ücretsiz Afilli Premium başvurun yönetici incelemesine gönderildi.'
    : status === 'paid_approved'
    ? 'Afilli Premium başvurun onaylandı. Üyeliğini etkinleştirmek için ödeme adımını tamamla.'
    : status === 'active'
      ? 'Afilli Premium üyeliğin etkinleştirildi.'
      : status === 'renewed'
        ? 'Afilli Premium üyeliğin yenilendi.'
        : status === 'expired'
          ? 'Afilli Premium süren sona erdi. Premium görünüm ayrıcalıkları kapatıldı.'
      : status === 'refunded'
        ? 'Mağaza iadesi nedeniyle Afilli Premium erişimin kaldırıldı. Kaydedilmiş görünüm tercihlerin korundu.'
      : status === 'revoked'
        ? 'Mağaza kaynaklı Afilli Premium erişimi durduruldu. Bu işlem para iadesi değildir; görünüm tercihlerin korundu.'
      : status === 'rejected'
        ? 'Afilli Premium başvurun reddedildi.'
        : 'Afilli Premium başvurun ücretsiz olarak onaylandı.';
  await db.query(`INSERT INTO social_notifications(recipient_id,actor_id,kind,event_key,application_id,notification_body)
    VALUES($1,$2,'premium_status',$3,$4,$5) ON CONFLICT(recipient_id,event_key) DO NOTHING`,
  [userId, actorId, `premium:${applicationId}:${eventKey}`, applicationId, body]);
}

/**
 * Inserts one inbox reminder for each currently active paid membership that
 * expires within the next three days. The event key includes the verified
 * expiry so repeated sweeps are idempotent and a renewal gets a new schedule.
 */
export async function schedulePremiumExpiryReminders(db: Db = pool) {
  const result = await db.query<{ recipientId: string }>(`INSERT INTO social_notifications
    (recipient_id,actor_id,kind,event_key,application_id,notification_body)
    SELECT m.user_id,m.user_id,'premium_status',
      'premium:'||m.application_id::text||':expiry-reminder:'||
        to_char(m.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      m.application_id,
      'Afilli Premium üyeliğin '||
        to_char(m.expires_at AT TIME ZONE 'Europe/Istanbul','DD.MM.YYYY')||
        ' tarihinde sona erecek. Üyelik durumunu Abonelikler sayfasından kontrol edebilirsin.'
    FROM premium_memberships m
    JOIN premium_applications a ON a.id=m.application_id AND a.user_id=m.user_id
    WHERE m.source='paid' AND m.status='active' AND m.revoked_at IS NULL
      AND a.status='active' AND m.expires_at>now()
      AND m.expires_at<=now()+($1::int*interval '1 day')
    ON CONFLICT(recipient_id,event_key) DO NOTHING
    RETURNING recipient_id AS "recipientId"`, [PREMIUM_EXPIRY_REMINDER_DAYS]);
  return result.rows.length;
}

type PremiumEventTransaction = <T>(fn: (db: PoolClient) => Promise<T>) => Promise<T>;

export async function grantFreePremium(
  db: PoolClient, userId: string, applicationId: string, adminId: string,
) {
  await db.query(`INSERT INTO premium_memberships(user_id,application_id,source,status,granted_by,started_at)
    VALUES($1,$2,'free','active',$3,clock_timestamp())
    ON CONFLICT(user_id) DO UPDATE SET application_id=excluded.application_id,source='free',status='active',
      product_id=NULL,product_identifier=NULL,started_at=clock_timestamp(),expires_at=NULL,
    verified_at=NULL,store_transaction_id=NULL,store_original_transaction_id=NULL,
    last_store_event_at=NULL,last_store_event_id=NULL,granted_by=excluded.granted_by,revoked_at=NULL`,
  [userId, applicationId, adminId]);
}

/**
 * Revoke legacy store-backed Premium access without touching Web IBAN grants.
 * Web approvals do not carry RevenueCat product or store transaction identifiers.
 */
export async function revokeLegacyStorePremiumAccess(
  runTransaction: PremiumEventTransaction = transaction,
) {
  return runTransaction(async (db) => {
    const storeMemberships = await db.query<{ userId: string; applicationId: string }>(`UPDATE premium_memberships
      SET status='revoked',revoked_at=coalesce(revoked_at,clock_timestamp())
      WHERE source='paid' AND status='active'
        AND (product_id IS NOT NULL OR product_identifier IS NOT NULL
          OR store_transaction_id IS NOT NULL OR store_original_transaction_id IS NOT NULL)
      RETURNING user_id AS "userId",application_id AS "applicationId"`);
    for (const membership of storeMemberships.rows) {
      await db.query(`UPDATE premium_applications SET status='expired'
        WHERE id=$1 AND user_id=$2 AND status IN ('active','paid_approved')`,
      [membership.applicationId, membership.userId]);
      await db.query(`UPDATE premium_feature_entitlements SET enabled=false,updated_at=clock_timestamp()
        WHERE user_id=$1 AND source='paid' AND request_id IN (
          SELECT id FROM premium_feature_requests WHERE premium_application_id=$2
        )`, [membership.userId, membership.applicationId]);
      await notifyPremiumStatus(
        db, membership.userId, membership.userId, membership.applicationId, 'revoked', 'store-access-retired',
      );
    }
    return storeMemberships.rows.length;
  });
}

export const RETIRED_STORE_ACCESS_PAGE_SIZE = 25;

type RetiredStoreAccessDbRow = {
  recordId: string;
  accessType: 'store_revoked' | 'web_iban';
  userId: string;
  nickname: string;
  status: 'revoked' | 'approved';
  planName: string | null;
  packageIdentifier: string | null;
  productId: string | null;
  productIdentifier: string | null;
  storeTransactionId: string | null;
  storeOriginalTransactionId: string | null;
  lastStoreEventId: string | null;
  lastStoreEventAt: Date | null;
  recordedAt: Date;
  revokedAt: Date | null;
};

const STORE_REVOKED_ACCESS = `m.source='paid' AND m.status='revoked' AND m.revoked_at IS NOT NULL
  AND (m.product_id IS NOT NULL OR m.product_identifier IS NOT NULL
    OR m.store_transaction_id IS NOT NULL OR m.store_original_transaction_id IS NOT NULL)`;
const APPROVED_WEB_PREMIUM_GRANT = `p.purpose='profile_product'
  AND p.profile_product_key='afilli_premium' AND p.status='approved'`;

/**
 * Read-only administrator view of store-origin revocations alongside approved
 * Web IBAN Premium grants. This never mutates either payment history.
 */
export async function retiredStorePremiumAccess(db: Db = pool, offset = 0) {
  const summary = (await db.query<{
    affectedAccountCount: number;
    webIbanGrantAccountCount: number;
    total: number;
  }>(`SELECT
      (SELECT count(DISTINCT m.user_id)::int FROM premium_memberships m WHERE ${STORE_REVOKED_ACCESS})
        AS "affectedAccountCount",
      (SELECT count(DISTINCT p.user_id)::int FROM community_chat_payment_requests p
        WHERE ${APPROVED_WEB_PREMIUM_GRANT}) AS "webIbanGrantAccountCount",
      ((SELECT count(*) FROM premium_memberships m WHERE ${STORE_REVOKED_ACCESS})
        + (SELECT count(*) FROM community_chat_payment_requests p WHERE ${APPROVED_WEB_PREMIUM_GRANT}))::int AS total`)).rows[0];

  const rows = await db.query<RetiredStoreAccessDbRow>(`WITH records AS (
      SELECT m.application_id::text AS "recordId",'store_revoked'::text AS "accessType",
        m.user_id AS "userId",u.nickname,'revoked'::text AS status,a.plan_name AS "planName",
        a.package_identifier AS "packageIdentifier",m.product_id AS "productId",
        coalesce(m.product_identifier,a.product_identifier) AS "productIdentifier",
        m.store_transaction_id AS "storeTransactionId",
        m.store_original_transaction_id AS "storeOriginalTransactionId",
        m.last_store_event_id AS "lastStoreEventId",m.last_store_event_at AS "lastStoreEventAt",
        m.revoked_at AS "recordedAt",m.revoked_at AS "revokedAt"
      FROM premium_memberships m
      JOIN premium_applications a ON a.id=m.application_id AND a.user_id=m.user_id
      JOIN community_users u ON u.id=m.user_id
      WHERE ${STORE_REVOKED_ACCESS}
      UNION ALL
      SELECT p.id::text AS "recordId",'web_iban'::text AS "accessType",
        p.user_id AS "userId",u.nickname,'approved'::text AS status,p.plan_name AS "planName",
        NULL::text AS "packageIdentifier",NULL::text AS "productId",NULL::text AS "productIdentifier",
        NULL::text AS "storeTransactionId",NULL::text AS "storeOriginalTransactionId",
        NULL::text AS "lastStoreEventId",NULL::timestamptz AS "lastStoreEventAt",
        coalesce(p.decided_at,p.submitted_at,p.created_at) AS "recordedAt",
        NULL::timestamptz AS "revokedAt"
      FROM community_chat_payment_requests p
      JOIN community_users u ON u.id=p.user_id
      WHERE ${APPROVED_WEB_PREMIUM_GRANT}
    )
    SELECT * FROM records
    ORDER BY "recordedAt" DESC,"recordId" DESC
    LIMIT $1 OFFSET $2`, [RETIRED_STORE_ACCESS_PAGE_SIZE, offset]);

  return {
    affectedAccountCount: summary.affectedAccountCount,
    webIbanGrantAccountCount: summary.webIbanGrantAccountCount,
    items: rows.rows.map((row) => ({
      ...row,
      lastStoreEventAt: row.lastStoreEventAt ? new Date(row.lastStoreEventAt).toISOString() : null,
      recordedAt: new Date(row.recordedAt).toISOString(),
      revokedAt: row.revokedAt ? new Date(row.revokedAt).toISOString() : null,
    })),
    total: summary.total,
    nextOffset: offset + RETIRED_STORE_ACCESS_PAGE_SIZE < summary.total
      ? offset + RETIRED_STORE_ACCESS_PAGE_SIZE : null,
  };
}

export async function processRevenueCatPremiumEvent(
  event: RevenueCatWebhookEvent,
  runTransaction: PremiumEventTransaction = transaction,
) {
  const accessChange = revenueCatWebhookAccessChange(event);
  return runTransaction(async (db) => {
    const membership = (await db.query<{
      applicationId: string;
      userId: string;
      applicationStatus: string;
      decidedBy: string | null;
      status: string;
      expiresAt: Date | null;
      productId: string | null;
      productIdentifier: string | null;
      storeTransactionId: string | null;
      storeOriginalTransactionId: string | null;
      lastStoreEventAt: Date | null;
      lastStoreEventId: string | null;
    }>(`SELECT m.application_id AS "applicationId",m.user_id AS "userId",
        a.status AS "applicationStatus",a.decided_by AS "decidedBy",m.status,
        m.expires_at AS "expiresAt",m.product_id AS "productId",
        m.product_identifier AS "productIdentifier",
        m.store_transaction_id AS "storeTransactionId",
        m.store_original_transaction_id AS "storeOriginalTransactionId",
        m.last_store_event_at AS "lastStoreEventAt",m.last_store_event_id AS "lastStoreEventId"
      FROM premium_memberships m
      JOIN premium_applications a ON a.id=m.application_id AND a.user_id=m.user_id
      WHERE m.user_id=$1 AND m.source='paid'
        AND (m.product_identifier=$2 OR m.product_id=$2)
      LIMIT 1 FOR UPDATE OF m,a`, [event.appUserId, event.productId])).rows[0];
    if (!membership) return { processed: false, reason: 'unmatched' };

    const eventAt = event.eventTimestamp.getTime();
    const lastEventAt = membership.lastStoreEventAt ? new Date(membership.lastStoreEventAt).getTime() : 0;
    if (eventAt < lastEventAt || (eventAt === lastEventAt && event.id === membership.lastStoreEventId)) {
      return { processed: false, reason: 'out_of_order_or_duplicate' };
    }

    const expirationIsOlder = !!event.expirationAt && !!membership.expiresAt
      && event.expirationAt.getTime() + 1_000 < new Date(membership.expiresAt).getTime();
    const transactionMatches = !event.transactionId || !membership.storeTransactionId
      || event.transactionId === membership.storeTransactionId;
    const originalTransactionMatches = !event.originalTransactionId || !membership.storeOriginalTransactionId
      || event.originalTransactionId === membership.storeOriginalTransactionId;
    const isForwardPurchaseEvent = ['INITIAL_PURCHASE', 'RENEWAL', 'UNCANCELLATION', 'NON_RENEWING_PURCHASE']
      .includes(event.type);
    const eventMatchesCurrentPurchase = transactionMatches && originalTransactionMatches;
    const canAdvancePurchase = isForwardPurchaseEvent && !expirationIsOlder
      && eventAt >= lastEventAt;
    const canRevoke = !!accessChange && !expirationIsOlder
      && (eventMatchesCurrentPurchase || canAdvancePurchase);

    if (event.transactionId && !transactionMatches && !canAdvancePurchase && !canRevoke) {
      return { processed: false, reason: 'transaction_mismatch' };
    }
    if (event.originalTransactionId && !originalTransactionMatches && !canAdvancePurchase) {
      return { processed: false, reason: 'original_transaction_mismatch' };
    }

    if (canRevoke) {
      const newStatus = accessChange === 'revoked' ? 'revoked' : 'expired';
      const previousStatus = membership.status;
      await db.query(`UPDATE premium_memberships SET status=$2,
          revoked_at=coalesce(revoked_at,clock_timestamp()),
          last_store_event_at=$3,last_store_event_id=$4
        WHERE user_id=$1 AND source='paid'`,
      [event.appUserId, newStatus, event.eventTimestamp, event.id]);
      await db.query(`UPDATE premium_applications SET status='expired'
        WHERE id=$1 AND user_id=$2 AND status IN ('active','expired')`,
      [membership.applicationId, event.appUserId]);
      if (previousStatus === 'active') {
        const notice = event.type === 'REFUND' ? 'refunded' : newStatus;
        await notifyPremiumStatus(
          db, event.appUserId, membership.decidedBy ?? event.appUserId,
          membership.applicationId, notice, `store-event:${event.id}`,
        );
      }
      return { processed: true, reason: newStatus };
    }

    const shouldRecordTransaction = canAdvancePurchase && !expirationIsOlder
      && (!event.transactionId || eventMatchesCurrentPurchase
        || !membership.expiresAt || !event.expirationAt
        || event.expirationAt.getTime() >= new Date(membership.expiresAt).getTime() - 1_000);
    await db.query(`UPDATE premium_memberships SET
        last_store_event_at=$2,last_store_event_id=$3,
        store_transaction_id=CASE WHEN $4 THEN coalesce($5,store_transaction_id) ELSE store_transaction_id END,
        store_original_transaction_id=CASE WHEN $4 THEN coalesce($6,store_original_transaction_id) ELSE store_original_transaction_id END
      WHERE user_id=$1 AND source='paid'`,
    [event.appUserId, event.eventTimestamp, event.id, shouldRecordTransaction,
      event.transactionId, event.originalTransactionId]);
    return { processed: true, reason: 'recorded' };
  });
}

type ActiveEntitlementResolver = (owner: string, productId: string, productIdentifier: string) => Promise<Date | null>;
const DEFAULT_ENTITLEMENT_REFRESH_INTERVAL = 5 * 60_000;
const ENTITLEMENT_REFRESH_WINDOW = 24 * 60 * 60_000;

export async function refreshPremiumEntitlement(
  userId: string,
  resolveActiveEntitlement: ActiveEntitlementResolver = async (owner, productId, productIdentifier) => {
    const config = await revenueCatConfig();
    return verifyActiveRevenueCatEntitlement(owner, productId, productIdentifier, config.projectId);
  },
) {
  if (!billingEnabled()) return;
  const result = await pool.query<{
    applicationId: string;
    applicationStatus: string;
    productId: string | null;
    productIdentifier: string | null;
    status: string;
    expiresAt: Date | null;
    verifiedAt: Date | null;
  }>(`SELECT m.application_id AS "applicationId",a.status AS "applicationStatus",
      m.product_id AS "productId",m.product_identifier AS "productIdentifier",m.status,
      m.expires_at AS "expiresAt",m.verified_at AS "verifiedAt"
    FROM premium_memberships m JOIN premium_applications a ON a.id=m.application_id
    WHERE m.user_id=$1 AND m.source='paid' AND m.status IN ('active','expired') LIMIT 1`, [userId]);
  const membership = result.rows[0];
  if (!membership?.productId || !membership.productIdentifier) return;
  const now = Date.now();
  const expiresAt = membership.expiresAt ? new Date(membership.expiresAt).getTime() : 0;
  if (membership.status !== 'expired' && expiresAt - now > ENTITLEMENT_REFRESH_WINDOW) return;
  const verifiedAt = membership.verifiedAt ? new Date(membership.verifiedAt).getTime() : 0;
  if (verifiedAt && now - verifiedAt < DEFAULT_ENTITLEMENT_REFRESH_INTERVAL) return;

  const activeExpiry = await resolveActiveEntitlement(userId, membership.productId, membership.productIdentifier);
  if (!activeExpiry || activeExpiry.getTime() <= Date.now()) {
    await pool.query(`UPDATE premium_memberships SET verified_at=clock_timestamp()
      WHERE user_id=$1 AND application_id=$2 AND source='paid' AND status IN ('active','expired')`,
    [userId, membership.applicationId]);
    return;
  }

  await transaction(async (db) => {
    const current = (await db.query<{
      applicationId: string;
      applicationStatus: string;
      decidedBy: string | null;
      source: string;
      status: string;
      expiresAt: Date | null;
    }>(`SELECT m.application_id AS "applicationId",a.status AS "applicationStatus",
        a.decided_by AS "decidedBy",m.source,m.status,m.expires_at AS "expiresAt"
      FROM premium_memberships m JOIN premium_applications a ON a.id=m.application_id
      WHERE m.user_id=$1 FOR UPDATE OF m,a`, [userId])).rows[0];
    if (!current || current.applicationId !== membership.applicationId || current.source !== 'paid') return;
    const previousExpiry = current.expiresAt ? new Date(current.expiresAt).getTime() : 0;
    const needsRenewalNotice = current.status === 'expired' || current.applicationStatus === 'expired'
      || activeExpiry.getTime() > previousExpiry + 1000;
    await db.query(`UPDATE premium_memberships SET status='active',expires_at=$2,verified_at=clock_timestamp(),
      revoked_at=NULL WHERE user_id=$1 AND source='paid'`, [userId, activeExpiry]);
    await db.query(`UPDATE premium_applications SET status='active'
      WHERE id=$1 AND user_id=$2 AND status IN ('active','expired')`, [current.applicationId, userId]);
    if (needsRenewalNotice) {
      await notifyPremiumStatus(
        db, userId, current.decidedBy ?? userId, current.applicationId, 'renewed',
        `renewed:${activeExpiry.toISOString()}`,
      );
    }
  });
}

export async function premiumAccount(userId: string): Promise<PremiumAccount> {
  await transaction(async (db) => {
    const expired = await db.query<{ application_id: string }>(`UPDATE premium_memberships
      SET status='expired',revoked_at=coalesce(revoked_at,now())
      WHERE user_id=$1 AND source='paid' AND status='active' AND expires_at<=now()
      RETURNING application_id`, [userId]);
    for (const { application_id: applicationId } of expired.rows) {
      const application = await db.query<{ id: string }>(
        `UPDATE premium_applications SET status='expired' WHERE id=$1 AND user_id=$2 AND status='active' RETURNING id`,
        [applicationId, userId],
      );
      if (application.rowCount) await notifyPremiumStatus(db, userId, userId, applicationId, 'expired');
    }
  });
  const [application, membership, preferences, coinPass, shareReward] = await Promise.all([
    pool.query<ApplicationRow>(`SELECT id,package_identifier AS "packageIdentifier",product_identifier AS "productIdentifier",
      plan_name AS "planName",status,created_at AS "createdAt"
      FROM premium_applications WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1`, [userId]),
    pool.query<{ source: 'free' | 'paid'; expiresAt: Date | null }>(`SELECT source,expires_at AS "expiresAt"
      FROM premium_memberships WHERE user_id=$1 AND status='active'
        AND (source='free' OR expires_at>now())`, [userId]),
    pool.query<PremiumPreferences>(`SELECT profile_frame AS "profileFrame",profile_background AS "profileBackground",
      chat_effect AS "chatEffect",store_design AS "storeDesign",username_color AS "usernameColor",
      username_effect AS "usernameEffect",updated_at AS "updatedAt"
      FROM premium_style_preferences WHERE user_id=$1`, [userId]),
    coinPremiumPassAccount(userId),
    pool.query<{ active: boolean; expiresAt: Date | null }>(`SELECT
      ${writerShareRewardPremiumSql('$1')} AS active,
      ((date_trunc('month',clock_timestamp() AT TIME ZONE 'UTC')+interval '7 days') AT TIME ZONE 'UTC') AS "expiresAt"`,
    [userId]),
  ]);
  const active = membership.rows[0] ?? null;
  const activeCoinPass = coinPass.active;
  const activeShareReward = shareReward.rows[0]?.active === true;
  const prefs = preferences.rows[0];
  return {
    active: !!active || activeCoinPass || activeShareReward,
    source: active?.source ?? (activeCoinPass ? 'coin' : activeShareReward ? 'share_reward' : null),
    expiresAt: active?.expiresAt ? new Date(active.expiresAt)
      : activeCoinPass && coinPass.expiresAt ? new Date(coinPass.expiresAt)
        : activeShareReward && shareReward.rows[0]?.expiresAt ? new Date(shareReward.rows[0].expiresAt) : null,
    application: application.rows[0] ? applicationRecord(application.rows[0]) : null,
    preferences: prefs ? { ...prefs, updatedAt: new Date(prefs.updatedAt) } : DEFAULT_PREMIUM_PREFERENCES,
    coinPass,
  };
}
