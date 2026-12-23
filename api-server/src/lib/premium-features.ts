import { pool, type PoolClient } from '@workspace/db';
import type { PremiumFeatureId } from '@workspace/api-zod';
import { billingEnabled } from './billing';
import { coinPremiumActiveSql } from './coin-premium-shared';

export const PREMIUM_FEATURES = [
  {
    id: 'profile_frame',
    title: 'Profil çerçeveleri',
    description: 'Profil fotoğrafı çevresinde kullanılabilen mevcut çerçeve stilleri.',
    options: [
      { value: 'classic', label: 'Klasik', previewToken: 'classic' },
      { value: 'gold', label: 'Altın', previewToken: 'gold' },
      { value: 'rose', label: 'Gül', previewToken: 'rose' },
      { value: 'midnight', label: 'Gece', previewToken: 'midnight' },
    ],
  },
  {
    id: 'profile_background',
    title: 'Profil arka planları',
    description: 'Profil kapağında kullanılabilen mevcut renk ve doku seçenekleri.',
    options: [
      { value: 'classic', label: 'Klasik', previewToken: 'classic' },
      { value: 'linen', label: 'Keten', previewToken: 'linen' },
      { value: 'wine', label: 'Bordo', previewToken: 'wine' },
      { value: 'starlight', label: 'Yıldızlı', previewToken: 'starlight' },
    ],
  },
  {
    id: 'chat_effect',
    title: 'Sohbet efektleri',
    description: 'Özel mesaj balonlarında gösterilebilen mevcut kenarlık efektleri.',
    options: [
      { value: 'none', label: 'Kapalı', previewToken: 'none' },
      { value: 'gold', label: 'Altın', previewToken: 'gold' },
      { value: 'rose', label: 'Gül', previewToken: 'rose' },
      { value: 'violet', label: 'Menekşe', previewToken: 'violet' },
    ],
  },
  {
    id: 'store_design',
    title: 'Mağaza görünümleri',
    description: 'Mevcut mağaza görünümü ayarları.',
    options: [
      { value: 'classic', label: 'Klasik', previewToken: 'classic' },
      { value: 'gold', label: 'Altın', previewToken: 'gold' },
      { value: 'wine', label: 'Bordo', previewToken: 'wine' },
      { value: 'night', label: 'Gece', previewToken: 'night' },
    ],
  },
  {
    id: 'username_color',
    title: 'Kullanıcı adı renkleri',
    description: 'Profil, kitap, bülten, yorum ve sohbetlerde adının görünen rengi.',
    options: [
      { value: 'default', label: 'Varsayılan', previewToken: 'default' },
      { value: 'gold', label: 'Altın', previewToken: 'gold' },
      { value: 'wine', label: 'Bordo', previewToken: 'wine' },
      { value: 'rose', label: 'Gül', previewToken: 'rose' },
      { value: 'violet', label: 'Menekşe', previewToken: 'violet' },
    ],
  },
  {
    id: 'username_effect',
    title: 'Kullanıcı adı efektleri',
    description: 'Kullanıcı adına eklenen mevcut renk paletine dayalı metin vurguları.',
    options: [
      { value: 'none', label: 'Kapalı', previewToken: 'none' },
      { value: 'gold', label: 'Altın', previewToken: 'gold' },
      { value: 'rose', label: 'Gül', previewToken: 'rose' },
      { value: 'violet', label: 'Menekşe', previewToken: 'violet' },
    ],
  },
] as const;

export type PremiumFeatureDefinition = typeof PREMIUM_FEATURES[number];
export const PREMIUM_FEATURE_IDS = PREMIUM_FEATURES.map((feature) => feature.id) as PremiumFeatureId[];
export const isPremiumFeatureId = (value: unknown): value is PremiumFeatureId =>
  typeof value === 'string' && PREMIUM_FEATURE_IDS.includes(value as PremiumFeatureId);

type Db = PoolClient | typeof pool;

export function writerShareRewardPremiumSql(userIdExpression: string) {
  return `EXISTS (
    WITH bounds AS (
      SELECT (date_trunc('month',clock_timestamp() AT TIME ZONE 'UTC')::date-interval '1 month')::date AS month_start,
        date_trunc('month',clock_timestamp() AT TIME ZONE 'UTC') AS current_month_start
    ), totals AS (
      SELECT e.user_id,count(*)::int AS share_count,min(e.created_at) AS first_share
      FROM writer_share_intents e,bounds
      WHERE e.month_start=bounds.month_start GROUP BY e.user_id
    ), ranked AS (
      SELECT t.user_id,row_number() OVER(
        ORDER BY t.share_count DESC,t.first_share ASC,t.user_id ASC)::int AS rank FROM totals t
    )
    SELECT 1 FROM ranked,bounds
    WHERE ranked.user_id=${userIdExpression} AND ranked.rank<=3
      AND (clock_timestamp() AT TIME ZONE 'UTC') < bounds.current_month_start+interval '7 days'
  )`;
}

export async function hasVerifiedWebIbanPremiumMembership(userId: string, db: Db = pool): Promise<boolean> {
  const result = await db.query(`SELECT 1 FROM premium_memberships m
    JOIN premium_applications a ON a.id=m.application_id AND a.user_id=m.user_id
    WHERE m.user_id=$1 AND m.source='paid' AND m.status='active' AND m.revoked_at IS NULL
      AND m.verified_at IS NOT NULL AND m.expires_at>clock_timestamp() AND a.status='active'
      AND m.product_id IS NULL AND m.product_identifier IS NULL
      AND m.store_transaction_id IS NULL AND m.store_original_transaction_id IS NULL
    LIMIT 1`, [userId]);
  return !!result.rowCount;
}

export async function activePremiumMembership(userId: string, db: Db = pool) {
  return !!(await db.query(`SELECT 1 WHERE EXISTS(SELECT 1 FROM premium_memberships
    WHERE user_id=$1 AND status='active' AND (source='free' OR expires_at>now()))
    OR ${coinPremiumActiveSql('$1')} OR ${writerShareRewardPremiumSql('$1')}`, [userId])).rowCount;
}

export async function hasPremiumFeatureAccess(userId: string, featureId: PremiumFeatureId, db: Db = pool) {
  if (!billingEnabled()) return true;
  const result = await db.query(`SELECT
    EXISTS(SELECT 1 FROM premium_feature_entitlements e WHERE e.user_id=$1 AND e.feature_id=$2
      AND e.source='free' AND e.enabled) OR
    ((EXISTS(SELECT 1 FROM premium_memberships m WHERE m.user_id=$1 AND m.status='active'
      AND (m.source='free' OR m.expires_at>now())) OR ${coinPremiumActiveSql('$1')} OR ${writerShareRewardPremiumSql('$1')})
     AND NOT EXISTS(SELECT 1 FROM premium_feature_entitlements e WHERE e.user_id=$1 AND e.feature_id=$2
       AND NOT e.enabled)) AS allowed`, [userId, featureId]);
  return !!result.rows[0]?.allowed;
}

export async function grantPremiumFeatures(
  db: Db, userId: string, requestId: string, featureIds: PremiumFeatureId[], source: 'free' | 'paid', adminId: string | null,
) {
  for (const featureId of featureIds) {
    await db.query(`INSERT INTO premium_feature_entitlements
      (user_id,feature_id,request_id,source,enabled,granted_by,granted_at,updated_at)
      VALUES($1,$2,$3,$4,true,$5,clock_timestamp(),clock_timestamp())
      ON CONFLICT(user_id,feature_id) DO UPDATE SET request_id=excluded.request_id,source=excluded.source,
        enabled=true,granted_by=excluded.granted_by,granted_at=clock_timestamp(),updated_at=clock_timestamp()`,
    [userId, featureId, requestId, source, adminId]);
  }
}

export async function notifyPremiumFeatureRequest(
  db: Db, userId: string, actorId: string, requestId: string, status: 'pending' | 'payment_pending' | 'approved' | 'rejected',
  applicationId: string | null = null,
) {
  const body = status === 'pending'
    ? 'Abonelik özellikleri talebin yönetici incelemesine gönderildi.'
    : status === 'payment_pending'
      ? 'Abonelik özellikleri talebin ücretli olarak onaylandı. Satın alma adımını tamamla.'
      : status === 'approved'
        ? 'Abonelik özellikleri talebin onaylandı ve hesabına tanımlandı.'
        : 'Abonelik özellikleri talebin reddedildi.';
  await db.query(`INSERT INTO social_notifications(recipient_id,actor_id,kind,event_key,application_id,notification_body)
    VALUES($1,$2,'premium_status',$3,$4,$5) ON CONFLICT(recipient_id,event_key) DO NOTHING`,
  [userId, actorId, `premium-feature:${requestId}:${status}`, applicationId, body]);
}

export function premiumFeatureAvailabilitySql(userIdExpression: string, featureId: PremiumFeatureId) {
  // These preferences now describe free appearance choices, not paid access.
  // Existing membership and entitlement records remain intact for account history.
  void userIdExpression;
  void featureId;
  return 'TRUE';
}

export function premiumNameAvailabilitySql(userIdExpression: string, featureId: 'username_color' | 'username_effect') {
  return premiumFeatureAvailabilitySql(userIdExpression, featureId);
}
