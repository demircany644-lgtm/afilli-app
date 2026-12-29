import { createHash, randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import type { ReaderProfile, SocialSettings } from '@workspace/api-zod';
import { fail, type Transaction } from './community';
import { publicBook } from './book-access';
import {
  writerBadgesSql, writerLifetimeReadCountSql, writerPublishedBookCountSql,
  writerRecentReadCountSql, writerRecentReadRankSql,
} from './writer-achievements';
import { premiumNameAvailabilitySql } from './premium-features';
import { billingEnabled } from './billing';
import { purchasedWriterBadgesSql } from './wallet-queries';
import { coinPremiumActiveSql } from './coin-premium-shared';
import { staffIdentitySql } from './staff-styling';
import { AFILLI_BOT_ID } from './afilli-bot-identity';
import { assertDirectProfileVisible, directContactOpenSql } from './direct-contact';

// The only default official handle. All clients receive it from this configuration.
export const DEFAULT_SOCIAL_SETTINGS: SocialSettings = { instagramUrl: null, popularDays: 30, popularLimit: 10 };
export const personJson = (includeWriterBadges: boolean, viewerIdSql = 'NULL::text') => {
  const identity = staffIdentitySql('u.id', viewerIdSql);
  return `json_build_object('id',u.id,'nickname',u.nickname,'avatar',u.avatar,
  'staff',${identity.staff},'usernameColor',${identity.usernameColor},'isGuest',${identity.isGuest},'staffStyle',${identity.staffStyle},
  ${includeWriterBadges ? `'writerBadges',${writerBadgesSql('u.id')},` : ''}
  'purchasedWriterBadges',${purchasedWriterBadgesSql('u.id')},
  'premiumNameColor',(SELECT p.username_color FROM premium_style_preferences p WHERE p.user_id=u.id
    AND ${premiumNameAvailabilitySql('u.id', 'username_color')} LIMIT 1),
  'premiumNameEffect',(SELECT p.username_effect FROM premium_style_preferences p WHERE p.user_id=u.id
    AND ${premiumNameAvailabilitySql('u.id', 'username_effect')} LIMIT 1))`;
};
export const PERSON = personJson(false);
export const PERSON_WITH_WRITER_BADGES = personJson(true);
export { writerBadgesSql } from './writer-achievements';
export function personId(value: unknown) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(value)) return fail(400, 'Geçersiz kullanıcı.');
  return value;
}
export function officialInstagramUrl(value: string | null): string | null {
  if (value === null || !value.trim()) return null;
  let url: URL;
  try { url = new URL(value.trim()); } catch { return fail(400, 'Geçerli bir Instagram bağlantısı yaz.'); }
  const parts = url.pathname.split('/').filter(Boolean);
  if (url.protocol !== 'https:' || !['instagram.com', 'www.instagram.com'].includes(url.hostname)
    || url.username || url.password || url.port || url.search || url.hash || parts.length !== 1
    || !/^[a-z0-9_.]{1,30}$/i.test(parts[0])
    || ['explore', 'accounts', 'direct', 'p', 'reel', 'stories'].includes(parts[0].toLowerCase())) {
    return fail(400, 'Yalnızca Instagram profilinin HTTPS bağlantısını gir.');
  }
  return `https://www.instagram.com/${parts[0].toLowerCase()}/`;
}
export async function getSettings(): Promise<SocialSettings> {
  const existing = await pool.query<SocialSettings>(`SELECT instagram_handle AS "instagramUrl",
    popular_days AS "popularDays",popular_limit AS "popularLimit" FROM social_settings WHERE id=true`);
  if (existing.rows[0]) {
    const row = existing.rows[0];
    // Old installations contained a built-in handle rather than an admin-saved
    // URL. Do not show it as an official account until a valid link is saved.
    return { ...row, instagramUrl: /^https:\/\/www\.instagram\.com\/[a-z0-9_.]{1,30}\/$/.test(row.instagramUrl ?? '') ? row.instagramUrl : null };
  }
  const settings = DEFAULT_SOCIAL_SETTINGS;
  const result = await pool.query<SocialSettings>(`INSERT INTO social_settings(id,instagram_handle,popular_days,popular_limit)
    VALUES(true,$1,$2,$3) ON CONFLICT(id) DO UPDATE SET id=excluded.id
    RETURNING instagram_handle AS "instagramUrl",popular_days AS "popularDays",popular_limit AS "popularLimit"`,
  [settings.instagramUrl, settings.popularDays, settings.popularLimit]);
  return result.rows[0];
}
export async function isAdministrator(id: string) {
  const found = await pool.query(`SELECT 1 FROM afilli_auth_accounts WHERE user_id=$1 AND role IN ('admin','management','superadmin') AND NOT disabled`, [id]);
  return !!found.rowCount;
}
export async function requireAdministrator(id: string) {
  if (!await isAdministrator(id)) return fail(403, 'Bu işlem için yönetici yetkisi gerekiyor.');
}
export async function profileData(id: string, viewer: string | null): Promise<ReaderProfile> {
  await assertDirectProfileVisible(pool, viewer, id);
  for (let attempt = 0; attempt < 3; attempt++) {
    const handle = 'okur_' + (attempt ? randomUUID().replaceAll('-', '').slice(0, 20) : createHash('md5').update(id).digest('hex').slice(0, 12));
    try { await pool.query('UPDATE community_users SET handle=$2 WHERE id=$1 AND handle IS NULL', [id, handle]); break; }
    catch (error) { if ((error as { code?: string }).code !== '23505' || attempt === 2) throw error; }
  }
  const settings = await getSettings();
  const identity = staffIdentitySql('u.id', '$2');
  const result = await pool.query<ReaderProfile>(`SELECT u.id,u.nickname,coalesce(u.handle,'okur_'||substr(md5(u.id),1,12)) AS handle,
    u.avatar,u.cover,u.bio,u.quote,
    ${identity.staff} AS staff,${identity.usernameColor} AS "usernameColor",
    ${identity.isGuest} AS "isGuest",${identity.staffStyle} AS "staffStyle",
    (SELECT count(*)::int FROM authored_books b WHERE b.author_id=u.id AND
      (u.id=$2 OR ${publicBook()})) AS "bookCount",
    (SELECT count(*)::int FROM profile_follows f WHERE f.followed_id=u.id AND ${directContactOpenSql('$2', 'f.follower_id')}) AS "followersCount",
    (SELECT count(*)::int FROM profile_follows f WHERE f.follower_id=u.id AND ${directContactOpenSql('$2', 'f.followed_id')}) AS "followingCount",
    EXISTS(SELECT 1 FROM profile_follows f WHERE f.followed_id=u.id AND f.follower_id=$2
      AND ${directContactOpenSql('$2', 'u.id')}) AS following,
    (u.id=$2) IS TRUE AS "isMe",
    (u.id=$1 OR u.online_visible AND u.presence_active AND u.last_seen>now()-interval '60 seconds') AS online,
    CASE WHEN u.online_visible THEN u.last_seen ELSE NULL END AS "lastSeen",
    (u.online_visible AND EXISTS(SELECT 1 FROM conversations c WHERE
      ((c.user_low=u.id AND c.user_high=$2) OR (c.user_high=u.id AND c.user_low=$2))
      AND (CASE WHEN c.user_low=u.id THEN c.low_typing_until ELSE c.high_typing_until END)>now())) AS typing,
    ${writerBadgesSql('u.id')} AS "writerBadges",
    ${purchasedWriterBadgesSql('u.id')} AS "purchasedWriterBadges",
    CASE WHEN u.id=$2 THEN ${writerRecentReadCountSql('u.id')} ELSE NULL END AS "popularReadCount",
    CASE WHEN u.id=$2 THEN ${writerRecentReadRankSql('u.id')} ELSE NULL END AS "popularReadRank",
    CASE WHEN u.id=$2 THEN ${writerPublishedBookCountSql('u.id')} ELSE NULL END AS "publishedBookCount",
    CASE WHEN u.id=$2 THEN ${writerLifetimeReadCountSql('u.id')} ELSE NULL END AS "lifetimeReadCount",
    CASE WHEN okey_score.user_id IS NULL THEN NULL ELSE json_build_object(
      'id',CASE
        WHEN okey_score.points<=coalesce(okey_league.novice_max,499) THEN 'acemiler'
        WHEN okey_score.points<=coalesce(okey_league.rookie_max,1499) THEN 'caylaklar'
        WHEN okey_score.points<=coalesce(okey_league.master_max,3499) THEN 'ustalar'
        ELSE 'profesyoneller'
      END,
      'name',CASE
        WHEN okey_score.points<=coalesce(okey_league.novice_max,499) THEN 'Acemiler'
        WHEN okey_score.points<=coalesce(okey_league.rookie_max,1499) THEN 'Çaylaklar'
        WHEN okey_score.points<=coalesce(okey_league.master_max,3499) THEN 'Ustalar'
        ELSE 'Profesyoneller'
      END,
      'points',okey_score.points,
      'rank',(SELECT count(*)::int+1
        FROM okey_player_scores ranked_score
        JOIN community_users ranked_user ON ranked_user.id=ranked_score.user_id
        WHERE (
          (okey_score.points<=coalesce(okey_league.novice_max,499)
            AND ranked_score.points<=coalesce(okey_league.novice_max,499))
          OR (okey_score.points>coalesce(okey_league.novice_max,499)
            AND okey_score.points<=coalesce(okey_league.rookie_max,1499)
            AND ranked_score.points>coalesce(okey_league.novice_max,499)
            AND ranked_score.points<=coalesce(okey_league.rookie_max,1499))
          OR (okey_score.points>coalesce(okey_league.rookie_max,1499)
            AND okey_score.points<=coalesce(okey_league.master_max,3499)
            AND ranked_score.points>coalesce(okey_league.rookie_max,1499)
            AND ranked_score.points<=coalesce(okey_league.master_max,3499))
          OR (okey_score.points>coalesce(okey_league.master_max,3499)
            AND ranked_score.points>coalesce(okey_league.master_max,3499))
        )
        AND (
          ranked_score.points>okey_score.points
          OR (ranked_score.points=okey_score.points AND ranked_score.wins>okey_score.wins)
          OR (ranked_score.points=okey_score.points AND ranked_score.wins=okey_score.wins
            AND ranked_score.updated_at<okey_score.updated_at)
          OR (ranked_score.points=okey_score.points AND ranked_score.wins=okey_score.wins
            AND ranked_score.updated_at=okey_score.updated_at AND ranked_user.nickname<u.nickname)
        )
      )
    ) END AS "okeyLeague",
    (SELECT p.username_color FROM premium_style_preferences p WHERE p.user_id=u.id
      AND ${premiumNameAvailabilitySql('u.id', 'username_color')} LIMIT 1) AS "premiumNameColor",
    (SELECT p.username_effect FROM premium_style_preferences p WHERE p.user_id=u.id
      AND ${premiumNameAvailabilitySql('u.id', 'username_effect')} LIMIT 1) AS "premiumNameEffect",
    EXISTS(SELECT 1 FROM (SELECT b.author_id FROM book_reads r JOIN authored_books b ON b.id=r.book_id
      WHERE r.created_at>now()-make_interval(days=>$3) AND r.reader_id<>b.author_id
      GROUP BY b.author_id ORDER BY count(*) DESC,b.author_id LIMIT $4) ranking WHERE ranking.author_id=u.id) AS popular
    FROM community_users u
    LEFT JOIN okey_player_scores okey_score ON okey_score.user_id=u.id
    LEFT JOIN okey_league_settings okey_league ON okey_league.id=1
    WHERE u.id=$1`, [id, viewer, settings.popularDays, settings.popularLimit]);
  const row = result.rows[0] ?? fail(404, 'Profil bulunamadı.');
  const isAdmin = row.isMe ? await isAdministrator(id) : false;
  const preference = isAdmin ? (await pool.query<{ online_visible: boolean }>(
    'SELECT online_visible FROM community_users WHERE id=$1', [id])).rows[0]?.online_visible ?? null : null;
  const premiumState = await pool.query<{ active: boolean }>(`SELECT
    EXISTS(SELECT 1 FROM premium_memberships WHERE user_id=$1 AND status='active'
      AND (source='free' OR expires_at>now())) OR ${coinPremiumActiveSql('$1')} AS active`, [id]);
  const premium = premiumState.rows[0]?.active ?? false;
  const [styleRow, featureRows, walletItems] = await Promise.all([pool.query<{
    profileFrame: import('@workspace/api-zod').PremiumPreferences['profileFrame'];
    profileBackground: import('@workspace/api-zod').PremiumPreferences['profileBackground'];
    chatEffect: import('@workspace/api-zod').PremiumPreferences['chatEffect'];
    storeDesign: import('@workspace/api-zod').PremiumPreferences['storeDesign'];
    usernameColor: import('@workspace/api-zod').PremiumPreferences['usernameColor'];
    usernameEffect: import('@workspace/api-zod').PremiumPreferences['usernameEffect']; updatedAt: Date;
  }>(`SELECT profile_frame AS "profileFrame",profile_background AS "profileBackground",
      chat_effect AS "chatEffect",store_design AS "storeDesign",username_color AS "usernameColor",
      username_effect AS "usernameEffect",updated_at AS "updatedAt"
    FROM premium_style_preferences WHERE user_id=$1`, [id]), pool.query<{
      featureId: string; source: 'free' | 'paid'; enabled: boolean;
    }>(`SELECT feature_id AS "featureId",source,enabled FROM premium_feature_entitlements WHERE user_id=$1`, [id]),
    pool.query<{ itemId: string }>('SELECT item_id AS "itemId" FROM afilli_wallet_owned_items WHERE user_id=$1', [id])]);
  const preferenceRow = styleRow.rows[0] ?? null;
  const featureState = new Map(featureRows.rows.map((row) => [row.featureId, row]));
  const walletOwned = new Set(walletItems.rows.map((row) => row.itemId));
  const hasFeature = (key: string, value: string) => {
    if (!billingEnabled()) return true;
    const entitlement = featureState.get(key);
    const granted = entitlement ? entitlement.source === 'free' && entitlement.enabled
      || premium && entitlement.enabled
      : premium;
    const freeValue: Record<string, string> = {
      profile_frame: 'classic', profile_background: 'classic', chat_effect: 'none',
      store_design: 'classic', username_color: 'default', username_effect: 'none',
    };
    const itemValue = key === 'store_design' && value === 'night' ? 'midnight' : value;
    return granted || value === freeValue[key] || walletOwned.has(`${key}_${itemValue}`);
  };
  const styles = preferenceRow ? {
    profileFrame: hasFeature('profile_frame', preferenceRow.profileFrame) ? preferenceRow.profileFrame : 'classic',
    profileBackground: hasFeature('profile_background', preferenceRow.profileBackground) ? preferenceRow.profileBackground : 'classic',
    chatEffect: hasFeature('chat_effect', preferenceRow.chatEffect) ? preferenceRow.chatEffect : 'none',
    storeDesign: hasFeature('store_design', preferenceRow.storeDesign) ? preferenceRow.storeDesign : 'classic',
    usernameColor: hasFeature('username_color', preferenceRow.usernameColor) ? preferenceRow.usernameColor : 'default',
    usernameEffect: hasFeature('username_effect', preferenceRow.usernameEffect) ? preferenceRow.usernameEffect : 'none',
    updatedAt: new Date(preferenceRow.updatedAt),
  } : null;
  return { ...row, isBot: id === AFILLI_BOT_ID, online: id === AFILLI_BOT_ID || !!row.online, lastSeen: row.lastSeen ? new Date(row.lastSeen).toISOString() : null,
    premium, writerBadges: row.writerBadges ?? [], purchasedWriterBadges: row.purchasedWriterBadges ?? [],
    premiumPreferences: styles,
    isAdmin, onlineVisible: preference };
}
export async function socialNotify(client: Transaction, recipient: string, actor: string, kind: string, event: string,
  threadId: string | null = null, bookId: string | null = null, commentId: string | null = null, chapterId: string | null = null) {
  if (recipient === actor || !['chapter', 'book_like', 'book_comment', 'comment_reply', 'follow'].includes(kind)) return;
  await client.query(`INSERT INTO social_notifications(recipient_id,actor_id,kind,event_key,thread_id,book_id,comment_id,chapter_id)
    SELECT $1,$2,$3,$4,$5,$6,$7,$8 WHERE ${directContactOpenSql('$1', '$2')}
    ON CONFLICT(recipient_id,event_key) DO NOTHING`,
  [recipient, actor, kind, event, threadId, bookId, commentId, chapterId]);
}
export function pageCursor(value: unknown): { date: string | null; id: string | null } {
  if (!value) return { date: null, id: null };
  const [date, id, extra] = String(value).split('|');
  if (extra || !Number.isFinite(Date.parse(date)) || !/^[0-9a-f-]{36}$/i.test(id ?? '')) return fail(400, 'Geçersiz sayfa.');
  return { date: new Date(date).toISOString(), id };
}
