import { COMMUNITY_CHAT_SHARED_ROOM_ID, pool, type PoolClient } from '@workspace/db';
import type {
  CommunityChatMembership,
  CommunityChatMembershipFeature,
  CommunityChatMembershipPreferences,
  CommunityChatMessageStyle,
  CommunityChatMembershipPlan,
} from '@workspace/api-zod';
import { fail } from './community';

export type ChatMembershipDb = typeof pool | PoolClient;

export const CHAT_MEMBERSHIP_FEATURES: CommunityChatMembershipFeature[] = [
  { key: 'badge', label: 'VIP / Premium rozeti', enabled: true, minimumTier: 'vip', limit: 0 },
  { key: 'bubble', label: 'Mesaj balonu temaları', enabled: true, minimumTier: 'vip', limit: 0 },
  { key: 'reactions', label: 'Özel sohbet tepkileri', enabled: true, minimumTier: 'vip', limit: 0 },
  { key: 'avatar_frame', label: 'Avatar çerçeveleri', enabled: true, minimumTier: 'vip', limit: 0 },
  { key: 'highlight', label: 'Mesaj öne çıkarma', enabled: true, minimumTier: 'vip', limit: 900 },
  { key: 'typing', label: 'Yazıyor animasyonu', enabled: true, minimumTier: 'vip', limit: 0 },
  { key: 'gifs', label: 'Özel GIF koleksiyonu', enabled: true, minimumTier: 'vip', limit: 0 },
  { key: 'big_emoji', label: 'Büyük emoji', enabled: true, minimumTier: 'vip', limit: 0 },
  { key: 'voice_duration', label: 'Uzun sesli mesaj', enabled: true, minimumTier: 'vip', limit: 300 },
  { key: 'edit_window', label: 'Mesaj düzenleme süresi', enabled: true, minimumTier: 'vip', limit: 1800 },
  { key: 'send_effect', label: 'Gönderim efektleri', enabled: true, minimumTier: 'vip', limit: 0 },
  { key: 'entry_greeting', label: 'Sohbete giriş selamlaması', enabled: true, minimumTier: 'vip', limit: 0 },
  { key: 'text_color', label: 'Renkli mesaj yazısı', enabled: true, minimumTier: 'vip', limit: 0 },
  { key: 'font', label: 'Sohbet yazı tipleri', enabled: true, minimumTier: 'vip', limit: 0 },
  { key: 'profile_card', label: 'VIP sohbet profil kartı', enabled: true, minimumTier: 'vip', limit: 0 },
  { key: 'palette', label: 'Premium renk ve animasyon seçenekleri', enabled: true, minimumTier: 'premium', limit: 0 },
];

export const DEFAULT_CHAT_MEMBERSHIP_PREFERENCES: Omit<CommunityChatMembershipPreferences, 'canCustomize'> = {
  bubbleTheme: 'default',
  textColor: 'default',
  font: 'system',
  effect: 'none',
  avatarFrame: 'none',
};

export type ActiveChatMembership = CommunityChatMembership & {
  featureKeys: string[];
};

const DEFAULT_SUBSCRIPTION_PLANS: Array<{
  planKey: string;
  tier: 'vip' | 'premium';
  name: string;
  priceTry: number;
  durationDays: number;
  sortOrder: number;
  features: string[];
}> = [
  {
    planKey: 'afilli-baslangic',
    tier: 'vip',
    name: 'Afilli Başlangıç',
    priceTry: 100,
    durationDays: 30,
    sortOrder: 1,
    features: [
      'Sohbette VIP üyelik',
      'VIP profil simgesi',
      'Özel profil görünümü',
      'VIP kullanıcı işareti',
    ],
  },
  {
    planKey: 'afilli-gold',
    tier: 'vip',
    name: 'Afilli Gold',
    priceTry: 199,
    durationDays: 30,
    sortOrder: 2,
    features: [
      'Başlangıç paketindeki bütün özellikler',
      'Özel profil çerçevesi',
      'Özel mesaj balonları',
      'Sohbette özel görünüm',
      'VIP kullanıcı ayrıcalıkları',
    ],
  },
  {
    planKey: 'afilli-premium',
    tier: 'premium',
    name: 'Afilli Premium',
    priceTry: 299,
    durationDays: 30,
    sortOrder: 3,
    features: [
      'Gold paketindeki bütün özellikler',
      'Premium profil görünümü',
      'Özel profil arka planları',
      'Özel kullanıcı adı renkleri',
      'Sohbette daha fazla kişiselleştirme özelliği',
      'Premium üyelik rozeti',
    ],
  },
];

export async function ensureChatMembershipSettings(db: ChatMembershipDb = pool) {
  await db.query(`INSERT INTO community_chat_membership_settings(id) VALUES(true) ON CONFLICT(id) DO NOTHING`);
  const existing = await db.query<{ count: string }>('SELECT count(*)::text AS count FROM community_chat_membership_plans');
  if (Number(existing.rows[0]?.count ?? 0) === 0) {
    for (const plan of DEFAULT_SUBSCRIPTION_PLANS) {
      await db.query(
        `INSERT INTO community_chat_membership_plans(plan_key,tier,name,price_try,duration_days,features,enabled,sort_order)
         VALUES($1,$2,$3,$4,$5,$6::jsonb,true,$7)
         ON CONFLICT(plan_key) DO NOTHING`,
        [plan.planKey, plan.tier, plan.name, plan.priceTry, plan.durationDays, JSON.stringify(plan.features), plan.sortOrder],
      );
    }
  }
}

export async function getChatMembershipFeatures(db: ChatMembershipDb = pool): Promise<CommunityChatMembershipFeature[]> {
  await ensureChatMembershipSettings(db);
  const row = (await db.query<{ features: unknown }>(
    'SELECT features FROM community_chat_membership_settings WHERE id=true',
  )).rows[0];
  const saved = Array.isArray(row?.features) ? row.features : [];
  const byKey = new Map<string, CommunityChatMembershipFeature>();
  for (const feature of CHAT_MEMBERSHIP_FEATURES) byKey.set(feature.key, feature);
  for (const item of saved) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Partial<CommunityChatMembershipFeature>;
    if (!candidate.key || !byKey.has(candidate.key) || typeof candidate.enabled !== 'boolean'
      || !['vip', 'premium'].includes(String(candidate.minimumTier))
      || typeof candidate.limit !== 'number' || !Number.isInteger(candidate.limit)
      || candidate.limit < 0 || candidate.limit > 86400
      || typeof candidate.label !== 'string' || candidate.label.length < 1 || candidate.label.length > 80) continue;
    byKey.set(candidate.key, candidate as CommunityChatMembershipFeature);
  }
  return [...byKey.values()];
}

export async function getActiveChatMembership(userId: string, db: ChatMembershipDb = pool): Promise<ActiveChatMembership | null> {
  const result = await db.query<{
    id: string; tier: 'vip' | 'premium'; planName: string; source: 'payment' | 'admin';
    startsAt: Date; expiresAt: Date; features: unknown;
  }>(`SELECT id,tier,plan_name AS "planName",source,starts_at AS "startsAt",expires_at AS "expiresAt",features
      FROM community_chat_memberships
      WHERE user_id=$1 AND revoked_at IS NULL
        AND starts_at<=clock_timestamp() AND expires_at>clock_timestamp()
     ORDER BY expires_at DESC,created_at DESC,id DESC LIMIT 1`, [userId]);
  const row = result.rows[0];
  if (!row) return null;
  const featureKeys = Array.isArray(row.features)
    ? row.features.filter((item): item is string => typeof item === 'string')
    : [];
  return {
    id: row.id,
    tier: row.tier,
    planName: row.planName,
    source: row.source,
    startsAt: new Date(row.startsAt),
    expiresAt: new Date(row.expiresAt),
    featureKeys,
  };
}

export async function getScheduledChatMembership(userId: string, db: ChatMembershipDb = pool): Promise<CommunityChatMembership | null> {
  const result = await db.query<{
    id: string; tier: 'vip' | 'premium'; planName: string; source: 'payment' | 'admin';
    startsAt: Date; expiresAt: Date;
  }>(`SELECT id,tier,plan_name AS "planName",source,starts_at AS "startsAt",expires_at AS "expiresAt"
      FROM community_chat_memberships
      WHERE user_id=$1 AND revoked_at IS NULL
        AND starts_at>clock_timestamp() AND expires_at>clock_timestamp()
      ORDER BY starts_at ASC,created_at DESC,id DESC LIMIT 1`, [userId]);
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    tier: row.tier,
    planName: row.planName,
    source: row.source,
    startsAt: new Date(row.startsAt),
    expiresAt: new Date(row.expiresAt),
  };
}

export async function isChatMembershipFeatureEnabled(
  userId: string,
  featureKey: CommunityChatMembershipFeature['key'],
  db: ChatMembershipDb = pool,
): Promise<boolean> {
  const membership = await getActiveChatMembership(userId, db);
  if (!membership) return false;
  const features = await getChatMembershipFeatures(db);
  const feature = features.find((item) => item.key === featureKey);
  if (!feature?.enabled) return false;
  const tierAllowed = membership.tier === 'premium' || feature.minimumTier === 'vip';
  return tierAllowed;
}

export async function getChatMembershipFeatureLimit(
  userId: string,
  featureKey: CommunityChatMembershipFeature['key'],
  db: ChatMembershipDb = pool,
): Promise<number | null> {
  if (!(await isChatMembershipFeatureEnabled(userId, featureKey, db))) return null;
  const feature = (await getChatMembershipFeatures(db)).find((item) => item.key === featureKey);
  if (featureKey === 'voice_duration' && feature) return Math.max(60, Math.min(600, feature.limit));
  return feature?.limit ?? null;
}

export function publicChatMembershipPlan(row: {
  id: string; planKey: string; tier: 'vip' | 'premium'; name: string; priceTry: number;
  durationDays: number; features: unknown; enabled: boolean; sortOrder: number;
}): CommunityChatMembershipPlan {
  return {
    id: row.id,
    planKey: row.planKey,
    tier: row.tier,
    name: row.name,
    priceTry: row.priceTry,
    durationDays: row.durationDays,
    features: Array.isArray(row.features) ? row.features.filter((item): item is string => typeof item === 'string') : [],
    enabled: row.enabled,
    sortOrder: row.sortOrder,
  };
}

export async function getChatMembershipPreferences(
  userId: string,
  db: ChatMembershipDb = pool,
): Promise<CommunityChatMembershipPreferences> {
  const membership = await getActiveChatMembership(userId, db);
  const row = (await db.query<{ preferences: unknown }>(
    'SELECT preferences FROM community_chat_membership_preferences WHERE user_id=$1', [userId],
  )).rows[0];
  const saved = row?.preferences && typeof row.preferences === 'object'
    ? row.preferences as Record<string, unknown>
    : {};
  const features = await getChatMembershipFeatures(db);
  const allowed = (key: CommunityChatMembershipFeature['key']) => {
    const feature = features.find((candidate) => candidate.key === key);
    return !!membership && !!feature?.enabled
      && (membership.tier === 'premium' || feature.minimumTier === 'vip');
  };
  const paletteAllowed = membership?.tier === 'premium'
    && !!features.find((candidate) => candidate.key === 'palette')?.enabled;
  const bubbleValues: CommunityChatMembershipPreferences['bubbleTheme'][] =
    ['default', 'gradient', 'glass', 'gold', 'rose', 'midnight'];
  const textValues: CommunityChatMembershipPreferences['textColor'][] =
    ['default', 'white', 'gold', 'rose', 'violet'];
  const fontValues: CommunityChatMembershipPreferences['font'][] = ['system', 'serif', 'rounded'];
  const effectValues: CommunityChatMembershipPreferences['effect'][] = ['none', 'glow', 'celebration'];
  const frameValues: CommunityChatMembershipPreferences['avatarFrame'][] = ['none', 'gold', 'rose', 'violet'];
  const defaults = DEFAULT_CHAT_MEMBERSHIP_PREFERENCES;
  let bubbleTheme = bubbleValues.includes(saved.bubbleTheme as CommunityChatMembershipPreferences['bubbleTheme'])
    ? saved.bubbleTheme as CommunityChatMembershipPreferences['bubbleTheme'] : defaults.bubbleTheme;
  let textColor = textValues.includes(saved.textColor as CommunityChatMembershipPreferences['textColor'])
    ? saved.textColor as CommunityChatMembershipPreferences['textColor'] : defaults.textColor;
  let font = fontValues.includes(saved.font as CommunityChatMembershipPreferences['font'])
    ? saved.font as CommunityChatMembershipPreferences['font'] : defaults.font;
  let effect = effectValues.includes(saved.effect as CommunityChatMembershipPreferences['effect'])
    ? saved.effect as CommunityChatMembershipPreferences['effect'] : defaults.effect;
  let avatarFrame = frameValues.includes(saved.avatarFrame as CommunityChatMembershipPreferences['avatarFrame'])
    ? saved.avatarFrame as CommunityChatMembershipPreferences['avatarFrame'] : defaults.avatarFrame;
  if (!allowed('bubble')) bubbleTheme = defaults.bubbleTheme;
  if (!allowed('text_color')) textColor = defaults.textColor;
  if (!allowed('font')) font = defaults.font;
  if (!allowed('send_effect')) effect = defaults.effect;
  if (!allowed('avatar_frame')) avatarFrame = defaults.avatarFrame;
  if (!paletteAllowed) {
    if (['glass', 'gold', 'midnight'].includes(bubbleTheme)) bubbleTheme = 'gradient';
    if (textColor === 'violet') textColor = defaults.textColor;
    if (effect === 'celebration') effect = defaults.effect;
    if (avatarFrame === 'violet') avatarFrame = defaults.avatarFrame;
  }
  const preferences: CommunityChatMembershipPreferences = {
    bubbleTheme, textColor, font, effect, avatarFrame,
    canCustomize: allowed('bubble'),
  };
  return preferences;
}

export async function resolveChatMessageStyle(
  userId: string,
  requested: CommunityChatMessageStyle | null | undefined,
  roomId = COMMUNITY_CHAT_SHARED_ROOM_ID,
  db: ChatMembershipDb = pool,
): Promise<CommunityChatMessageStyle | null> {
  if (roomId !== COMMUNITY_CHAT_SHARED_ROOM_ID) {
    if (requested && (requested.bubbleTheme !== 'default' || requested.textColor !== 'default'
      || requested.font !== 'system' || requested.effect !== 'none' || requested.largeEmoji)) {
      return fail(403, 'VIP/Premium mesaj görünümleri yalnızca ana toplu sohbette kullanılabilir.');
    }
    return null;
  }
  const membership = await getActiveChatMembership(userId, db);
  if (!membership) {
    if (requested && (requested.bubbleTheme !== 'default' || requested.textColor !== 'default'
      || requested.font !== 'system' || requested.effect !== 'none' || requested.largeEmoji)) {
      return fail(403, 'Bu sohbet görünümü VIP/Premium üyeliği gerektiriyor.');
    }
    return null;
  }
  const saved = await getChatMembershipPreferences(userId, db);
  const style: CommunityChatMessageStyle = { ...(requested ?? {
    bubbleTheme: saved.bubbleTheme,
    textColor: saved.textColor,
    font: saved.font,
    effect: saved.effect,
    largeEmoji: false,
  }) };
  const explicit = requested !== undefined && requested !== null;
  const requiredFeatures: Array<[boolean, CommunityChatMembershipFeature['key']]> = [
    [style.bubbleTheme !== 'default', 'bubble'],
    [style.textColor !== 'default', 'text_color'],
    [style.font !== 'system', 'font'],
    [style.effect !== 'none', 'send_effect'],
    [style.largeEmoji, 'big_emoji'],
  ];
  for (const [used, key] of requiredFeatures) {
    if (used && !(await isChatMembershipFeatureEnabled(userId, key, db))) {
      if (explicit) return fail(403, 'Seçilen sohbet görünümü üyelik paketinde kullanılamıyor.');
      if (key === 'bubble') style.bubbleTheme = 'default';
      if (key === 'text_color') style.textColor = 'default';
      if (key === 'font') style.font = 'system';
      if (key === 'send_effect') style.effect = 'none';
      if (key === 'big_emoji') style.largeEmoji = false;
    }
  }
  const usesPremiumPalette = ['glass', 'gold', 'midnight'].includes(style.bubbleTheme)
    || (style.textColor === 'violet')
    || style.effect === 'celebration';
  if (usesPremiumPalette && !(await isChatMembershipFeatureEnabled(userId, 'palette', db))) {
    if (explicit) return fail(403, 'Bu renk veya animasyon yalnızca Premium sohbette kullanılabilir.');
    if (['glass', 'gold', 'midnight'].includes(style.bubbleTheme)) style.bubbleTheme = 'gradient';
    if (style.textColor === 'violet') style.textColor = 'default';
    if (style.effect === 'celebration') style.effect = 'none';
  }
  return style;
}
