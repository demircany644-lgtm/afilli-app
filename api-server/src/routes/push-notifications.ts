import { Router, type IRouter } from 'express';
import { pool } from '@workspace/db';
import {
  GetPushNotificationConfigResponse, RegisterPushSubscriptionBody, RemovePushSubscriptionBody,
} from '@workspace/api-zod';
import { digest } from '../lib/auth-crypto';
import { deviceProofMatches, isAllowedWebPushEndpoint } from '../lib/push-notification-security';
import { getWebPushVapidConfig } from '../lib/push-notifications';
import { fail, parse, requirePerson, route, transaction } from '../lib/community';

const router: IRouter = Router();
const registrationLimits = new Map<string, { startedAt: number; count: number }>();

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

router.post('/push/subscriptions', route(async (req, res) => {
  const person = await requirePerson(req);
  if (!canRegister(person.id)) return fail(429, 'Bildirim kaydı için geçici sınır aşıldı. Daha sonra yeniden dene.');
  const input = parse(RegisterPushSubscriptionBody, req.body);
  const deviceSecretHash = digest(input.deviceSecret);

  let expoPushToken: string | null = null;
  let endpoint: string | null = null;
  let p256dhKey: string | null = null;
  let authKey: string | null = null;
  if (input.platform === 'expo') {
    if (!process.env.EXPO_PROJECT_ID) return fail(503, 'Android push yapılandırması henüz tamamlanmadı.');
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
        SET owner_id=$2,device_id=$3,device_secret_hash=$4,platform=$5,expo_push_token=$6,
            endpoint=$7,p256dh_key=$8,auth_key=$9,revoked_at=NULL,updated_at=now(),last_seen_at=now(),
            created_at=CASE WHEN owner_id<>$2 OR device_id<>$3 THEN now() ELSE created_at END
        WHERE id=$1`,
      [existing.id, person.id, input.deviceId, deviceSecretHash, input.platform,
        expoPushToken, endpoint, p256dhKey, authKey]);
      return;
    }

    await client.query(`INSERT INTO push_subscriptions
      (owner_id,device_id,device_secret_hash,platform,expo_push_token,endpoint,p256dh_key,auth_key)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [person.id, input.deviceId, deviceSecretHash, input.platform,
      expoPushToken, endpoint, p256dhKey, authKey]);
  });
  res.status(204).end();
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

export default router;
