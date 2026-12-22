import { generateVAPIDKeys, sendNotification, setVapidDetails } from 'web-push';
import { pool } from '@workspace/db';
import { logger } from './logger';
import { isBookNotificationPushEligible } from './book-notifications';

type SocialEventRow = {
  id: string; recipientId: string; actorId: string; actorName: string; kind: string; eventKey: string;
  threadId: string | null; bookId: string | null; videoId: string | null; bulletinId: string | null;
  commentId: string | null; chapterId: string | null; visualStoryBookId: string | null;
  visualStoryChapterId: string | null; notificationBody: string | null; createdAt: Date;
};
type DirectMessageEventRow = {
  id: string; threadId: string; recipientId: string; actorName: string; createdAt: Date;
};
type DeliveryRow = {
  id: string; attempts: number; platform: 'web' | 'expo'; endpoint: string | null;
  p256dhKey: string | null; authKey: string | null; expoPushToken: string | null;
  title: string; body: string; data: Record<string, string>; expiresAt: Date; recipientId: string;
};

const MAX_ATTEMPTS = 8;
const EVENT_RETENTION_DAYS = 7;
let processing = false;
let vapidConfigured = false;
let cachedVapidConfig: { publicKey: string; privateKey: string; subject: string } | null = null;

function validId(value: string | null) {
  return value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? encodeURIComponent(value) : null;
}

function validUserId(value: string | null) {
  return value && /^[A-Za-z0-9_-]{1,100}$/.test(value) ? encodeURIComponent(value) : null;
}

export function buildSocialPushNotification(row: SocialEventRow) {
  const name = row.actorName || 'Bir Afilli kullanıcısı';
  const notificationId = encodeURIComponent(row.id);
  let mobileTarget = '/(tabs)/saved';
  let webTarget = '/';
  if (row.kind === 'book_promotion' && validId(row.bookId)) {
    const bookId = validId(row.bookId)!;
    mobileTarget = `/web-purchase?kind=book_promotion&bookId=${bookId}`;
    webTarget = `/yazar/kitap/${bookId}?purchase=promotion`;
  } else if (row.kind === 'follow' && validUserId(row.actorId)) {
    mobileTarget = `/people/${validUserId(row.actorId)}`;
    webTarget = `/profil/${validUserId(row.actorId)}`;
  } else if (row.kind.startsWith('visual_story_')) {
    const storyId = validId(row.visualStoryBookId);
    const chapter = validId(row.visualStoryChapterId);
    if (row.kind === 'visual_story_payment' || row.kind === 'visual_story_request') {
      mobileTarget = storyId ? `/visual-story-editor/${storyId}` : '/visual-story-library';
      webTarget = storyId ? `/yazar/gorsel-hikaye/${storyId}` : '/yazar/gorsel-hikayeler';
    } else if (storyId) {
      mobileTarget = `/visual-story/${storyId}${chapter ? `?bolum=${chapter}` : ''}`;
      webTarget = `/gorsel-hikaye/${storyId}${chapter ? `?bolum=${chapter}` : ''}`;
    } else {
      mobileTarget = '/visual-stories';
      webTarget = '/gorsel-hikayeler';
    }
  } else if (row.bookId && validId(row.bookId)) {
    const bookId = validId(row.bookId)!;
    const mobileQuery = new URLSearchParams();
    if (row.chapterId && validId(row.chapterId)) mobileQuery.set('chapter', row.chapterId);
    if (row.commentId && validId(row.commentId)) mobileQuery.set('focusComment', row.commentId);
    mobileTarget = `/authored-book/${bookId}${mobileQuery.size ? `?${mobileQuery.toString()}` : ''}`;
    webTarget = `/kitap/${bookId}`;
    if (row.chapterId && validId(row.chapterId)) webTarget = `/oku/${bookId}/${validId(row.chapterId)}`;
    if (row.commentId && validId(row.commentId)) webTarget += `?focusComment=${validId(row.commentId)}`;
  } else if (row.bulletinId && validId(row.bulletinId)) {
    mobileTarget = `/bulletin/${validId(row.bulletinId)}`;
    webTarget = '/bultenler';
  } else if (row.videoId && validId(row.videoId)) {
    mobileTarget = `/video/${validId(row.videoId)}`;
    webTarget = '/bultenler';
  }
  const data: Record<string, string> = {
    sourceType: 'social_notification',
    sourceId: row.id,
    notificationId: row.id,
    kind: row.kind,
    mobileTarget,
    webTarget,
    mobilePath: `/(tabs)/saved?pushNotificationId=${notificationId}&pushTarget=${encodeURIComponent(mobileTarget)}`,
    webPath: `/?notifications=1&pushNotificationId=${notificationId}&pushTarget=${encodeURIComponent(webTarget)}`,
  };

  let body = 'Afilli hesabında yeni bir bildirim var.';
  switch (row.kind) {
    case 'chapter': body = `${name}, takip ettiğin kitaba yeni bölüm ekledi.`; break;
    case 'book_like': body = `${name}, kitabını beğendi.`; break;
    case 'book_comment': body = `${name}, kitabına yorum yaptı.`; break;
    case 'comment_reply': body = `${name}, yorumuna yanıt verdi.`; break;
    case 'follow': body = `${name} seni takip etmeye başladı.`; break;
    case 'video_like': body = `${name}, videonu beğendi.`; break;
    case 'video_comment': body = `${name}, videona yorum yaptı.`; break;
    case 'admin_publication': body = 'Afilli’de yeni bir yönetici paylaşımı var.'; break;
    case 'premium_status': body = 'Üyelik durumunla ilgili yeni bir karar var.'; break;
    case 'profile_product': body = 'Profil ürününle ilgili yeni bir durum var.'; break;
    case 'book_promotion': body = 'Kitap tanıtım talebinle ilgili yeni bir karar var.'; break;
    case 'store_order': body = 'Mağaza siparişinle ilgili yeni bir durum var.'; break;
    case 'account_appeal': body = 'Hesap başvurunla ilgili yeni bir karar var.'; break;
    case 'writer_badge': body = 'Yazar rozeti durumun güncellendi.'; break;
    case 'visual_story_like': body = `${name}, görsel hikâyendeki bir sahneyi beğendi.`; break;
    case 'visual_story_comment': body = `${name}, görsel hikâyendeki bir sahneye yorum yaptı.`; break;
    case 'visual_story_reply': body = `${name}, görsel hikâye yorumuna yanıt verdi.`; break;
    case 'visual_story_payment': body = row.notificationBody ?? 'Görsel hikâye ödeme durumun güncellendi.'; break;
    case 'visual_story_request': body = row.notificationBody ?? 'Görsel hikâye bölüm talebin güncellendi.'; break;
    default:
      if (row.notificationBody?.toLocaleLowerCase('tr').includes('cüzdan')) body = 'Cüzdan hareketinle ilgili yeni bir bildirim var.';
  }
  return { title: 'Afilli', body: body.slice(0, 180), data };
}

export function buildDirectMessagePushNotification(row: DirectMessageEventRow) {
  return {
    title: 'Yeni özel mesaj',
    body: `${row.actorName || 'Bir kullanıcı'} sana özel mesaj gönderdi.`,
    data: {
      sourceType: 'direct_message',
      sourceId: row.id,
      threadId: row.threadId,
      mobilePath: `/chat/${validId(row.threadId)}`,
      webPath: `/mesajlar/${validId(row.threadId)}`,
    },
  };
}

async function enqueueSocialEvents() {
  const result = await pool.query<SocialEventRow>(`SELECT n.id,n.recipient_id AS "recipientId",
      n.actor_id AS "actorId",coalesce(u.nickname,'') AS "actorName",n.kind,n.event_key AS "eventKey",
      n.thread_id AS "threadId",n.book_id AS "bookId",n.video_id AS "videoId",
      n.bulletin_id AS "bulletinId",n.comment_id AS "commentId",n.chapter_id AS "chapterId",
      n.visual_story_book_id AS "visualStoryBookId",n.visual_story_chapter_id AS "visualStoryChapterId",
      n.notification_body AS "notificationBody",n.created_at AS "createdAt"
    FROM social_notifications n
    LEFT JOIN community_users u ON u.id=n.actor_id
    WHERE n.created_at >= now()-interval '7 days'
      AND EXISTS (SELECT 1 FROM push_subscriptions s
        WHERE s.owner_id=n.recipient_id AND s.revoked_at IS NULL AND s.created_at<=n.created_at)
      AND NOT EXISTS (SELECT 1 FROM push_notification_events e
        WHERE e.recipient_id=n.recipient_id AND e.event_key='social:'||n.event_key)
    ORDER BY n.created_at,n.id LIMIT 250`);
  for (let i = 0; i < result.rows.length; i += 10) {
    await Promise.all(result.rows.slice(i, i + 10).map(async (row) => {
      const eligible = await isBookNotificationPushEligible(row.recipientId, row.id);
      const notice = buildSocialPushNotification(row);
      await pool.query(`INSERT INTO push_notification_events
        (recipient_id,event_key,title,body,data,is_eligible,created_at,expires_at)
        VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$7+interval '${EVENT_RETENTION_DAYS} days')
        ON CONFLICT(recipient_id,event_key) DO NOTHING`,
      [row.recipientId, `social:${row.eventKey}`, notice.title, notice.body, JSON.stringify(notice.data), eligible, row.createdAt]);
    }));
  }
}

async function enqueueDirectMessageEvents() {
  const result = await pool.query<DirectMessageEventRow>(`SELECT m.id,m.thread_id AS "threadId",
      CASE WHEN c.user_low=m.sender_id THEN c.user_high ELSE c.user_low END AS "recipientId",
      coalesce(sender.nickname,'') AS "actorName",m.created_at AS "createdAt"
    FROM direct_messages m
    JOIN conversations c ON c.id=m.thread_id
    JOIN community_users sender ON sender.id=m.sender_id
    WHERE m.created_at >= now()-interval '7 days' AND m.deleted_at IS NULL
      AND m.sender_id IN (c.user_low,c.user_high)
      AND EXISTS (SELECT 1 FROM push_subscriptions s
        WHERE s.owner_id=CASE WHEN c.user_low=m.sender_id THEN c.user_high ELSE c.user_low END
          AND s.revoked_at IS NULL AND s.created_at<=m.created_at)
      AND NOT EXISTS (SELECT 1 FROM push_notification_events e
        WHERE e.recipient_id=CASE WHEN c.user_low=m.sender_id THEN c.user_high ELSE c.user_low END
          AND e.event_key='dm:'||m.id::text)
    ORDER BY m.created_at,m.id LIMIT 250`);
  for (const row of result.rows) {
    const notice = buildDirectMessagePushNotification(row);
    await pool.query(`INSERT INTO push_notification_events
      (recipient_id,event_key,title,body,data,created_at,expires_at)
      VALUES($1,$2,$3,$4,$5::jsonb,$6,$6+interval '${EVENT_RETENTION_DAYS} days')
      ON CONFLICT(recipient_id,event_key) DO NOTHING`,
    [row.recipientId, `dm:${row.id}`, notice.title, notice.body, JSON.stringify(notice.data), row.createdAt]);
  }
}

async function fanOutEvents() {
  await pool.query(`INSERT INTO push_notification_deliveries(event_id,subscription_id)
    SELECT e.id,s.id FROM push_notification_events e
    JOIN push_subscriptions s ON s.owner_id=e.recipient_id AND s.revoked_at IS NULL
      AND s.created_at<=e.created_at
    WHERE e.expires_at>now() AND e.is_eligible
    ON CONFLICT(event_id,subscription_id) DO NOTHING`);
  await pool.query(`UPDATE push_notification_deliveries d SET status='expired',lease_until=NULL
    FROM push_notification_events e
    WHERE d.event_id=e.id AND e.expires_at<=now() AND d.status IN ('pending','sending')`);
}

async function claimDeliveries(limit: number) {
  const result = await pool.query<DeliveryRow>(`WITH next AS (
      SELECT d.id FROM push_notification_deliveries d
      JOIN push_notification_events e ON e.id=d.event_id
      JOIN push_subscriptions s ON s.id=d.subscription_id
      WHERE d.status IN ('pending','sending') AND d.next_attempt_at<=now()
        AND (d.lease_until IS NULL OR d.lease_until<now()) AND e.expires_at>now()
        AND s.revoked_at IS NULL AND s.owner_id=e.recipient_id
      ORDER BY d.next_attempt_at,d.created_at
      LIMIT $1 FOR UPDATE OF d SKIP LOCKED
    )
    UPDATE push_notification_deliveries d SET status='sending',attempts=d.attempts+1,
      lease_until=now()+interval '2 minutes'
    FROM next,push_notification_events e,push_subscriptions s
    WHERE d.id=next.id AND e.id=d.event_id AND s.id=d.subscription_id
    RETURNING d.id,d.attempts,s.platform,s.endpoint,s.p256dh_key AS "p256dhKey",
      s.auth_key AS "authKey",s.expo_push_token AS "expoPushToken",
      e.title,e.body,e.data,e.expires_at AS "expiresAt",e.recipient_id AS "recipientId"`, [limit]);
  return result.rows;
}

export async function getWebPushVapidConfig() {
  if (cachedVapidConfig) return cachedVapidConfig;
  const publicKey = process.env.WEB_PUSH_VAPID_PUBLIC_KEY;
  const privateKey = process.env.WEB_PUSH_VAPID_PRIVATE_KEY;
  const subject = process.env.WEB_PUSH_VAPID_SUBJECT || 'https://afilli.site';
  if (publicKey || privateKey) {
    if (!publicKey || !privateKey) throw new Error('Web Push environment key pair is incomplete');
    cachedVapidConfig = { publicKey, privateKey, subject };
    return cachedVapidConfig;
  }
  const existing = await pool.query<{ webPushPublicKey: string; webPushPrivateKey: string; webPushSubject: string }>(
    `SELECT web_push_public_key AS "webPushPublicKey",web_push_private_key AS "webPushPrivateKey",
      web_push_subject AS "webPushSubject" FROM push_provider_settings WHERE id=true`,
  );
  if (existing.rows[0]) {
    cachedVapidConfig = {
      publicKey: existing.rows[0].webPushPublicKey,
      privateKey: existing.rows[0].webPushPrivateKey,
      subject: existing.rows[0].webPushSubject,
    };
    return cachedVapidConfig;
  }
  const keys = generateVAPIDKeys();
  await pool.query(`INSERT INTO push_provider_settings(id,web_push_public_key,web_push_private_key,web_push_subject)
    VALUES(true,$1,$2,$3) ON CONFLICT(id) DO NOTHING`, [keys.publicKey, keys.privateKey, subject]);
  return getWebPushVapidConfig();
}

async function configureVapid() {
  if (vapidConfigured) return true;
  const config = await getWebPushVapidConfig();
  setVapidDetails(config.subject, config.publicKey, config.privateKey);
  vapidConfigured = true;
  return true;
}

export async function sendExpo(delivery: DeliveryRow) {
  if (!delivery.expoPushToken) throw Object.assign(new Error('Push token missing'), { statusCode: 410 });
  const response = await fetch('https://exp.host/--/api/v2/push/send', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(process.env.EXPO_PUSH_ACCESS_TOKEN ? { authorization: `Bearer ${process.env.EXPO_PUSH_ACCESS_TOKEN}` } : {}),
    },
    body: JSON.stringify({
      to: delivery.expoPushToken,
      title: delivery.title,
      body: delivery.body,
      data: delivery.data,
      ttl: Math.max(60, Math.floor((delivery.expiresAt.getTime() - Date.now()) / 1000)),
      priority: 'default',
      channelId: 'afilli-updates',
      sound: null,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw Object.assign(new Error('Expo push request failed'), { statusCode: response.status });
  const result = await response.json() as { data?: { status?: string; details?: { error?: string } } | { status?: string; details?: { error?: string } }[] };
  const ticket = Array.isArray(result.data) ? result.data[0] : result.data;
  if (ticket?.status === 'ok') return;
  const error = ticket?.details?.error;
  if (error === 'DeviceNotRegistered') throw Object.assign(new Error('Push token expired'), { statusCode: 410 });
  if (error === 'MessageRateExceeded') throw Object.assign(new Error('Provider rate limited'), { statusCode: 429 });
  throw Object.assign(new Error('Expo rejected push'), { statusCode: 503 });
}

async function sendWeb(delivery: DeliveryRow) {
  await configureVapid();
  if (!delivery.endpoint || !delivery.p256dhKey || !delivery.authKey) {
    throw Object.assign(new Error('Web push keys are missing'), { statusCode: 410 });
  }
  await sendNotification({
    endpoint: delivery.endpoint,
    keys: { p256dh: delivery.p256dhKey, auth: delivery.authKey },
  }, JSON.stringify({
    title: delivery.title,
    body: delivery.body,
    tag: `afilli-${delivery.id}`,
    data: { url: delivery.data.webPath || '/' },
  }), { TTL: Math.max(60, Math.floor((delivery.expiresAt.getTime() - Date.now()) / 1000)) });
}

async function sendDelivery(delivery: DeliveryRow) {
  if (delivery.data.sourceType === 'direct_message') {
    const read = await pool.query(`SELECT 1 FROM direct_messages
      WHERE id=$1 AND deleted_at IS NULL AND read_at IS NULL`, [delivery.data.sourceId]);
    if (!read.rowCount) {
      await pool.query(`UPDATE push_notification_deliveries
        SET status='delivered',sent_at=now(),lease_until=NULL,last_error=NULL WHERE id=$1`, [delivery.id]);
      return;
    }
  }
  try {
    if (delivery.platform === 'expo') await sendExpo(delivery);
    else await sendWeb(delivery);
    await pool.query(`UPDATE push_notification_deliveries
      SET status='delivered',sent_at=now(),lease_until=NULL,last_error=NULL WHERE id=$1`, [delivery.id]);
  } catch (error) {
    const statusCode = Number((error as { statusCode?: unknown })?.statusCode) || 0;
    if (statusCode === 404 || statusCode === 410) {
      await pool.query(`UPDATE push_subscriptions SET revoked_at=now(),updated_at=now() WHERE id=(
        SELECT subscription_id FROM push_notification_deliveries WHERE id=$1)`, [delivery.id]);
      await pool.query(`UPDATE push_notification_deliveries
        SET status='expired',lease_until=NULL,last_error='provider_subscription_expired' WHERE id=$1`, [delivery.id]);
      return;
    }
    if (delivery.attempts >= MAX_ATTEMPTS || Date.now() >= delivery.expiresAt.getTime()) {
      await pool.query(`UPDATE push_notification_deliveries
        SET status='expired',lease_until=NULL,last_error='delivery_attempts_exhausted' WHERE id=$1`, [delivery.id]);
      return;
    }
    const delaySeconds = Math.min(900, 5 * (2 ** Math.min(delivery.attempts - 1, 8)));
    await pool.query(`UPDATE push_notification_deliveries
      SET status='pending',next_attempt_at=now()+($2::int * interval '1 second'),
          lease_until=NULL,last_error=$3 WHERE id=$1`,
    [delivery.id, delaySeconds, statusCode === 429 ? 'provider_rate_limited' : 'provider_unavailable']);
    logger.warn({ platform: delivery.platform, statusCode, attempt: delivery.attempts },
      'Push notification delivery will retry');
  }
}

export async function processPushNotificationQueue() {
  if (processing) return;
  processing = true;
  try {
    await enqueueSocialEvents();
    await enqueueDirectMessageEvents();
    await fanOutEvents();
    const deliveries = await claimDeliveries(30);
    await Promise.all(deliveries.map(sendDelivery));
    await pool.query(`DELETE FROM push_notification_events
      WHERE expires_at < now()-interval '30 days'`);
  } catch (error) {
    logger.error({ errorType: error instanceof Error ? error.name : 'Unknown' },
      'Push notification queue processing failed');
  } finally {
    processing = false;
  }
}
