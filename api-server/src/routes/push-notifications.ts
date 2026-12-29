import { Router, type IRouter } from 'express';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import {
  GetPushNotificationConfigResponse, GetPushNotificationPreferencesResponse,
  GetPushSubscriptionStatusBody, GetPushSubscriptionStatusResponse,
  GetPushSubscriptionsResponse, RegisterPushSubscriptionBody, RemovePushDeviceParams,
  RemovePushSubscriptionBody, UpdatePushNotificationPreferencesBody,
} from '@workspace/api-zod';
import { digest } from '../lib/auth-crypto';
import { deviceProofMatches, isAllowedWebPushEndpoint } from '../lib/push-notification-security';
import { getWebPushVapidConfig } from '../lib/push-notifications';
import { fail, parse, requirePerson, route, transaction } from '../lib/community';

const router: IRouter = Router();
const registrationLimits = new Map<string, { startedAt: number; count: number }>();
const testNotificationLimits = new Map<string, number>();

function canRegister(userId: string) {
  const now = Date.now();
  if (registrationLimits.size > 5000) {
    for (const [key, value] of registrationLimits) {
      if (now - value.startedAt > 60 * 60 * 1000) registrationLimits.delete(key);
    }
  }
  const current = registrationLimits.get(userId);
  if (!current || now - current.startedAt > 60 * 60 * 1000) {
    registrationLimits.set(userId, { startedAt: now, count: 1 });
    return true;
  }
  if (current.count >= 30) return false;
  current.count++;
  return true;
}

router.get('/push/config', route(async (_req, res) => {
  const vapid = await getWebPushVapidConfig();
  res.json(GetPushNotificationConfigResponse.parse({
    webPushPublicKey: vapid.publicKey,
    expoProjectId: process.env.EXPO_PROJECT_ID || null,
  }));
}));

router.get('/push/preferences', route(async (req, res) => {
  const person = await requirePerson(req);
  const result = await pool.query(`SELECT all_push_enabled AS "allPushEnabled",books_enabled AS "booksEnabled",
      chapters_enabled AS "chaptersEnabled",comments_enabled AS "commentsEnabled",
      likes_enabled AS "likesEnabled",follows_enabled AS "followsEnabled",
      messages_enabled AS "messagesEnabled",system_enabled AS "systemEnabled",
      sound_enabled AS "soundEnabled",show_message_content AS "showMessageContent"
    FROM push_notification_preferences WHERE user_id=$1`, [person.id]);
  res.json(GetPushNotificationPreferencesResponse.parse(result.rows[0] ?? {
    allPushEnabled: true, booksEnabled: true, chaptersEnabled: true, commentsEnabled: true, likesEnabled: true,
    followsEnabled: true, messagesEnabled: true, systemEnabled: true,
    soundEnabled: false, showMessageContent: false,
  }));
}));

router.put('/push/preferences', route(async (req, res) => {
  const person = await requirePerson(req);
  const input = parse(UpdatePushNotificationPreferencesBody, req.body);
  const showMessageContent = input.messagesEnabled && input.showMessageContent;
  const result = await pool.query(`INSERT INTO push_notification_preferences
      (user_id,all_push_enabled,books_enabled,chapters_enabled,comments_enabled,likes_enabled,follows_enabled,
       messages_enabled,system_enabled,sound_enabled,show_message_content,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now())
    ON CONFLICT(user_id) DO UPDATE SET all_push_enabled=excluded.all_push_enabled,books_enabled=excluded.books_enabled,
      chapters_enabled=excluded.chapters_enabled,comments_enabled=excluded.comments_enabled,
      likes_enabled=excluded.likes_enabled,follows_enabled=excluded.follows_enabled,
      messages_enabled=excluded.messages_enabled,system_enabled=excluded.system_enabled,
      sound_enabled=excluded.sound_enabled,show_message_content=excluded.show_message_content,
      updated_at=now()
    RETURNING all_push_enabled AS "allPushEnabled",books_enabled AS "booksEnabled",chapters_enabled AS "chaptersEnabled",
      comments_enabled AS "commentsEnabled",likes_enabled AS "likesEnabled",
      follows_enabled AS "followsEnabled",messages_enabled AS "messagesEnabled",
      system_enabled AS "systemEnabled",sound_enabled AS "soundEnabled",
      show_message_content AS "showMessageContent"`,
  [person.id, input.allPushEnabled, input.booksEnabled, input.chaptersEnabled, input.commentsEnabled, input.likesEnabled,
    input.followsEnabled, input.messagesEnabled, input.systemEnabled, input.soundEnabled, showMessageContent]);
  if (!showMessageContent) {
    await pool.query(`UPDATE push_notification_events
      SET body='Yeni özel mesaj aldın.',
          data=jsonb_set(data,'{messageContent}','"hidden"'::jsonb,true)
      WHERE recipient_id=$1 AND event_key LIKE 'dm:%' AND data->>'messageContent'='shown'`,
    [person.id]);
  }
  res.json(GetPushNotificationPreferencesResponse.parse(result.rows[0]));
}));

router.post('/push/test', route(async (req, res) => {
  const person = await requirePerson(req);
  const now = Date.now();
  for (const [userId, timestamp] of testNotificationLimits) {
    if (now - timestamp > 60 * 60 * 1000) testNotificationLimits.delete(userId);
  }
  const lastSent = testNotificationLimits.get(person.id);
  if (lastSent && now - lastSent < 60_000) return fail(429, 'Test bildirimi için bir dakika bekle.');
  const enabled = await pool.query(`SELECT 1 FROM push_notification_preferences
    WHERE user_id=$1 AND NOT all_push_enabled`, [person.id]);
  if (enabled.rowCount) return fail(409, 'Tüm push bildirimleri kapalı.');
  const devices = await pool.query(`SELECT 1 FROM push_subscriptions
    WHERE owner_id=$1 AND notifications_enabled AND revoked_at IS NULL LIMIT 1`, [person.id]);
  if (!devices.rowCount) return fail(409, 'Bu hesapta açık bir push cihazı bulunmuyor.');
  const preferences = await pool.query<{ soundEnabled: boolean }>(`SELECT coalesce(sound_enabled,false) AS "soundEnabled"
    FROM push_notification_preferences WHERE user_id=$1`, [person.id]);
  const soundEnabled = preferences.rows[0]?.soundEnabled ?? false;
  const eventId = randomUUID();
  await pool.query(`INSERT INTO push_notification_events
      (recipient_id,event_key,title,body,data,is_eligible,created_at,expires_at)
    VALUES($1,$2,'Afilli bildirimi','Test bildirimi cihazına ulaştı.',
      $3::jsonb,true,now(),now()+interval '1 hour')
    ON CONFLICT(recipient_id,event_key) DO NOTHING`,
  [person.id, `test:${eventId}`, JSON.stringify({
    sourceType: 'test',
    sourceId: eventId,
    channelId: soundEnabled ? 'system-sound' : 'system',
    pushSound: soundEnabled ? 'enabled' : 'disabled',
    mobilePath: '/(tabs)/saved',
    webPath: '/?notifications=1',
  })]);
  testNotificationLimits.set(person.id, now);
  res.status(204).end();
}));

router.get('/push/subscriptions', route(async (req, res) => {
  const person = await requirePerson(req);
  const result = await pool.query(`SELECT device_id AS "deviceId",platform,device_name AS "deviceName",
      coalesce(device_type,CASE WHEN platform='web' THEN 'browser' ELSE 'mobile' END) AS "deviceType",
      created_at AS "createdAt",last_seen_at AS "lastSeenAt"
    FROM push_subscriptions
    WHERE owner_id=$1 AND notifications_enabled AND revoked_at IS NULL
    ORDER BY last_seen_at DESC,created_at DESC,device_id`, [person.id]);
  res.json(GetPushSubscriptionsResponse.parse({ devices: result.rows }));
}));

router.post('/push/subscriptions', route(async (req, res) => {
  const person = await requirePerson(req);
  if (!canRegister(person.id)) return fail(429, 'Bildirim kaydı için geçici sınır aşıldı. Daha sonra yeniden dene.');
  const input = parse(RegisterPushSubscriptionBody, req.body);
  const deviceSecretHash = digest(input.deviceSecret);
  const deviceName = input.deviceName?.replace(/\s+/g, ' ').trim().slice(0, 120) || null;
  const deviceType = input.deviceType || (input.platform === 'web' ? 'browser' : 'mobile');

  let expoPushToken: string | null = null;
  let endpoint: string | null = null;
  let p256dhKey: string | null = null;
  let authKey: string | null = null;
  if (input.platform === 'expo') {
    if (!input.expoPushToken || !/^Expo(nent)?PushToken\[[A-Za-z0-9_-]+\]$/.test(input.expoPushToken)) {
      return fail(400, 'Android bildirim anahtarı geçersiz.');
    }
    expoPushToken = input.expoPushToken;
  } else {
    await getWebPushVapidConfig();
    if (!input.endpoint || !input.keys || !isAllowedWebPushEndpoint(input.endpoint)) {
      return fail(400, 'Tarayıcı bildirim aboneliği geçersiz.');
    }
    endpoint = input.endpoint;
    p256dhKey = input.keys.p256dh;
    authKey = input.keys.auth;
  }

  await transaction(async (client) => {
    const lockKeys = [
      `device:${input.deviceId}`,
      `transport:${input.platform === 'expo' ? expoPushToken : endpoint}`,
    ].sort();
    for (const key of lockKeys) {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [key]);
    }
    const existingDevice = await client.query<{
      id: string; ownerId: string; deviceSecretHash: string;
    }>(`SELECT id,owner_id AS "ownerId",device_secret_hash AS "deviceSecretHash"
       FROM push_subscriptions WHERE device_id=$1 FOR UPDATE`, [input.deviceId]);
    let existing = existingDevice.rows[0];
    if (existing && !deviceProofMatches(existing.deviceSecretHash, input.deviceSecret)) {
      return fail(409, 'Bu cihaz kaydı başka bir hesaba bağlı.');
    }

    if (!existing) {
      const transport = input.platform === 'expo'
        ? await client.query<{ id: string; ownerId: string; deviceSecretHash: string }>(
          `SELECT id,owner_id AS "ownerId",device_secret_hash AS "deviceSecretHash"
           FROM push_subscriptions WHERE expo_push_token=$1 FOR UPDATE`, [expoPushToken])
        : await client.query<{ id: string; ownerId: string; deviceSecretHash: string }>(
          `SELECT id,owner_id AS "ownerId",device_secret_hash AS "deviceSecretHash"
           FROM push_subscriptions WHERE endpoint=$1 FOR UPDATE`, [endpoint]);
      existing = transport.rows[0];
      if (existing && existing.ownerId !== person.id) {
        return fail(409, 'Bu bildirim aboneliği başka bir hesaba bağlı.');
      }
    }

    if (existing) {
      await client.query(`UPDATE push_subscriptions
        SET owner_id=$2,device_id=$3,device_secret_hash=$4,platform=$5,device_name=$6,device_type=$7,
            notifications_enabled=true,expo_push_token=$8,endpoint=$9,p256dh_key=$10,auth_key=$11,
            revoked_at=NULL,updated_at=now(),last_seen_at=now(),
            created_at=CASE
              WHEN owner_id<>$2 OR device_id<>$3 OR revoked_at IS NOT NULL OR NOT notifications_enabled
              THEN now() ELSE created_at END
        WHERE id=$1`,
      [existing.id, person.id, input.deviceId, deviceSecretHash, input.platform,
        deviceName, deviceType, expoPushToken, endpoint, p256dhKey, authKey]);
      return;
    }

    await client.query(`INSERT INTO push_subscriptions
      (owner_id,device_id,device_secret_hash,platform,device_name,device_type,notifications_enabled,
       expo_push_token,endpoint,p256dh_key,auth_key)
      VALUES($1,$2,$3,$4,$5,$6,true,$7,$8,$9,$10)`,
    [person.id, input.deviceId, deviceSecretHash, input.platform,
      deviceName, deviceType, expoPushToken, endpoint, p256dhKey, authKey]);
  });
  res.status(204).end();
}));

router.post('/push/subscriptions/status', route(async (req, res) => {
  const person = await requirePerson(req);
  const input = parse(GetPushSubscriptionStatusBody, req.body);
  const result = await pool.query<{ enabled: boolean }>(`SELECT notifications_enabled AND revoked_at IS NULL AS enabled
    FROM push_subscriptions
    WHERE device_id=$1 AND owner_id=$2 AND device_secret_hash=$3`,
  [input.deviceId, person.id, digest(input.deviceSecret)]);
  const registered = (result.rowCount ?? 0) > 0;
  res.json(GetPushSubscriptionStatusResponse.parse({
    registered,
    enabled: registered && result.rows[0].enabled,
  }));
}));

router.delete('/push/subscriptions/:deviceId', route(async (req, res) => {
  const person = await requirePerson(req);
  const deviceId = parse(RegisterPushSubscriptionBody.pick({ deviceId: true }).shape.deviceId, req.params.deviceId);
  const input = parse(RemovePushSubscriptionBody, req.body);
  await pool.query(`DELETE FROM push_subscriptions
    WHERE device_id=$1 AND owner_id=$2 AND device_secret_hash=$3`,
  [deviceId, person.id, digest(input.deviceSecret)]);
  res.status(204).end();
}));

router.delete('/push/devices/:deviceId', route(async (req, res) => {
  const person = await requirePerson(req);
  const { deviceId } = RemovePushDeviceParams.parse(req.params);
  await transaction(async (client) => {
    const removed = await client.query<{ id: string }>(`UPDATE push_subscriptions
      SET notifications_enabled=false,revoked_at=coalesce(revoked_at,now()),updated_at=now()
      WHERE device_id=$1 AND owner_id=$2 RETURNING id`, [deviceId, person.id]);
    for (const { id } of removed.rows) {
      await client.query(`UPDATE push_notification_deliveries
        SET status='expired',lease_until=NULL,last_error='device_removed'
        WHERE subscription_id=$1 AND status IN ('pending','sending')`, [id]);
    }
  });
  res.status(204).end();
}));

export default router;
