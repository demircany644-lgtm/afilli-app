import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';

if (process.env.NODE_ENV === 'production') throw new Error('Synthetic push subscription tests are development-only.');
const base = process.env.AFFILLI_TEST_API_BASE
  || (process.env.REPLIT_DEV_DOMAIN ? `https://${process.env.REPLIT_DEV_DOMAIN}/api` : null);
if (!base) throw new Error('Set AFFILLI_TEST_API_BASE or run inside the Replit development environment.');

const tag = randomUUID().replaceAll('-', '');
const users = [`af_push_api_${tag}_one`, `af_push_api_${tag}_two`];
const emails = users.map((_, index) => `push-api-${tag}-${index}@example.com`);
const password = `Synthetic-${randomUUID()}-9a`;
const deviceIds = [randomUUID(), randomUUID()];
const deviceSecrets = [`${randomUUID()}${randomUUID()}`, `${randomUUID()}${randomUUID()}`];
const expoDeviceId = randomUUID();
const expoDeviceSecret = `${randomUUID()}${randomUUID()}`;
const expoTokens = [`ExpoPushToken[${tag}_old]`, `ExpoPushToken[${tag}_new]`];
const endpoints = [
  `https://fcm.googleapis.com/fcm/send/${randomUUID()}`,
  `https://updates.push.services.mozilla.com/wpush/v2/${randomUUID()}`,
];
const keys = {
  p256dh: Buffer.alloc(65, 7).toString('base64'),
  auth: Buffer.alloc(16, 9).toString('base64'),
};
let checks = 0;

async function api(path, token, method = 'GET', body, expected = 200) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}`, 'X-Afilli-Client': 'native' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  assert.equal(response.status, expected, `${method} ${path}: ${text}`);
  checks++;
  return text ? JSON.parse(text) : null;
}

async function activeCount(userId, platform = null) {
  const result = await pool.query(`SELECT count(*)::int AS count FROM push_subscriptions
    WHERE owner_id=$1 AND notifications_enabled AND revoked_at IS NULL
      AND ($2::text IS NULL OR platform=$2)`, [userId, platform]);
  return result.rows[0].count;
}

try {
  const passwordHash = await hashPassword(password);
  for (let index = 0; index < users.length; index++) {
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)',
      [users[index], `PushApi${index}${tag.slice(0, 5)}`]);
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified)
      VALUES($1,$2,$3,true)`, [users[index], emails[index], passwordHash]);
  }
  const sessions = [];
  for (const email of emails) {
    sessions.push(await api('/auth/login', null, 'POST', { email, password }));
  }
  const [ownerToken, otherToken] = sessions.map(session => session.token);
  await api('/push/subscriptions/status', null, 'POST', {
    deviceId: deviceIds[0], deviceSecret: deviceSecrets[0],
  }, 401);
  await api('/admin/notifications/broadcast', otherToken, 'POST', {
    requestId: randomUUID(), title: 'Synthetic test', body: 'Yetkisiz toplu gönderim engellenmeli.',
  }, 403);
  const broadcastId = randomUUID();
  const broadcastRequestId = randomUUID();
  const broadcastText = `Synthetic broadcast ${tag}`;
  await pool.query(`INSERT INTO push_notification_broadcasts
      (id,request_id,payload_hash,created_by,title,body,cursor_user_id,max_user_id,recipient_count,status,completed_at)
    VALUES($1,$2,'synthetic-test-hash',$3,'Synthetic duyuru',$4,$5,$5,1,'complete',now())`,
  [broadcastId, broadcastRequestId, users[0], broadcastText, users[1]]);
  const broadcastNotification = await pool.query(`INSERT INTO social_notifications
      (recipient_id,actor_id,kind,event_key,notification_body)
    VALUES($1,$2,'admin_broadcast',$3,$4) RETURNING id`,
  [users[1], users[0], `admin-broadcast:${broadcastId}`, `Synthetic duyuru — ${broadcastText}`]);
  const broadcastInbox = await api('/book-notifications', otherToken);
  assert.ok(broadcastInbox.items.some(item => item.id === broadcastNotification.rows[0].id
    && item.kind === 'admin_broadcast' && item.body === `Synthetic duyuru — ${broadcastText}`));
  checks++;

  const config = await api('/push/config', null);
  assert.ok(config.webPushPublicKey, 'A public VAPID key must be available to web clients.');
  assert.equal(Object.hasOwn(config, 'webPushPrivateKey'), false, 'The private VAPID key must never reach clients.');
  checks += 2;

  const defaultPreferences = await api('/push/preferences', ownerToken);
  assert.equal(defaultPreferences.allPushEnabled, true);
  assert.equal(defaultPreferences.likesEnabled, true);
  assert.equal(defaultPreferences.showMessageContent, false);
  const savedPreferences = await api('/push/preferences', ownerToken, 'PUT', {
    ...defaultPreferences, likesEnabled: false, soundEnabled: true, showMessageContent: true,
  });
  assert.equal(savedPreferences.likesEnabled, false);
  assert.equal(savedPreferences.soundEnabled, true);
  assert.equal((await api('/push/preferences', ownerToken)).showMessageContent, true);
  checks += 4;

  for (let index = 0; index < deviceIds.length; index++) {
    await api('/push/subscriptions', ownerToken, 'POST', {
      deviceId: deviceIds[index],
      deviceSecret: deviceSecrets[index],
      platform: 'web',
      endpoint: endpoints[index],
      keys,
    }, 204);
  }
  assert.deepEqual(await api('/push/subscriptions/status', ownerToken, 'POST', {
    deviceId: deviceIds[0], deviceSecret: deviceSecrets[0],
  }), { registered: true, enabled: true });
  assert.deepEqual(await api('/push/subscriptions/status', otherToken, 'POST', {
    deviceId: deviceIds[0], deviceSecret: deviceSecrets[0],
  }), { registered: false, enabled: false });
  checks += 2;
  await api('/push/subscriptions', ownerToken, 'POST', {
    deviceId: expoDeviceId,
    deviceSecret: expoDeviceSecret,
    platform: 'expo',
    expoPushToken: expoTokens[0],
  }, 204);
  assert.equal(await activeCount(users[0], 'web'), 2, 'One account can register multiple web devices.');
  const deviceDetails = await pool.query(`SELECT device_type FROM push_subscriptions
    WHERE owner_id=$1 AND platform='web' AND revoked_at IS NULL ORDER BY device_id`, [users[0]]);
  assert.deepEqual(deviceDetails.rows.map(row => row.device_type), ['browser', 'browser']);
  checks++;
  const privateMessage = `private-${tag}`;
  const privateEvent = await pool.query(`INSERT INTO push_notification_events
      (recipient_id,event_key,title,body,data,is_eligible,created_at,expires_at)
    VALUES($1,$2,'Yeni özel mesaj',$3,$4::jsonb,true,now(),now()+interval '1 hour')
    RETURNING id`,
  [users[0], `dm:${tag}`, `Yazar: ${privateMessage}`, JSON.stringify({ messageContent: 'shown' })]);
  const hiddenPreferences = await api('/push/preferences', ownerToken, 'PUT', {
    ...savedPreferences, showMessageContent: false,
  });
  assert.equal(hiddenPreferences.showMessageContent, false);
  const hiddenMessageEvent = await pool.query(`SELECT body,data->>'messageContent' AS visibility
    FROM push_notification_events WHERE id=$1`, [privateEvent.rows[0].id]);
  assert.deepEqual(hiddenMessageEvent.rows[0], { body: 'Yeni özel mesaj aldın.', visibility: 'hidden' });
  const disabledPreferences = await api('/push/preferences', ownerToken, 'PUT', {
    ...hiddenPreferences, allPushEnabled: false,
  });
  assert.equal(disabledPreferences.allPushEnabled, false);
  await api('/push/test', ownerToken, 'POST', undefined, 409);
  await api('/push/preferences', ownerToken, 'PUT', {
    ...disabledPreferences, allPushEnabled: true,
  });
  checks += 3;

  await api('/push/subscriptions', otherToken, 'POST', {
    deviceId: randomUUID(),
    deviceSecret: `${randomUUID()}${randomUUID()}`,
    platform: 'web',
    endpoint: endpoints[0],
    keys,
  }, 409);
  await api('/push/subscriptions', otherToken, 'POST', {
    deviceId: deviceIds[0],
    deviceSecret: `${randomUUID()}${randomUUID()}`,
    platform: 'web',
    endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`,
    keys,
  }, 409);
  await api('/push/subscriptions', ownerToken, 'POST', {
    deviceId: randomUUID(),
    deviceSecret: `${randomUUID()}${randomUUID()}`,
    platform: 'web',
    endpoint: `https://attacker.example/${randomUUID()}`,
    keys,
  }, 400);
  assert.equal(await activeCount(users[1]), 0);
  checks++;
  await api('/push/test', otherToken, 'POST', undefined, 409);

  const notificationKey = `premium-feature:${tag}:delete-test`;
  const notification = await pool.query(`INSERT INTO social_notifications
      (recipient_id,actor_id,kind,event_key,notification_body)
    VALUES($1,$1,'premium_status',$2,'Synthetic notification for deletion test')
    RETURNING id`, [users[0], notificationKey]);
  const queuedEvent = await pool.query(`INSERT INTO push_notification_events
      (recipient_id,event_key,title,body,data,is_eligible,created_at,expires_at)
    VALUES($1,$2,'Test','Test',$3::jsonb,true,now(),now()+interval '1 hour')
    RETURNING id`, [users[0], `social:${notificationKey}`,
    JSON.stringify({ sourceType: 'social_notification', sourceId: notification.rows[0].id })]);
  const subscription = await pool.query(`SELECT id FROM push_subscriptions
    WHERE owner_id=$1 AND notifications_enabled AND revoked_at IS NULL LIMIT 1`, [users[0]]);
  await pool.query(`INSERT INTO push_notification_deliveries(event_id,subscription_id)
    VALUES($1,$2)`, [queuedEvent.rows[0].id, subscription.rows[0].id]);
  await api(`/book-notifications/${notification.rows[0].id}`, ownerToken, 'DELETE', undefined, 204);
  const removed = await pool.query(`SELECT
      (SELECT count(*)::int FROM social_notifications WHERE id=$1) AS notification_count,
      (SELECT is_eligible FROM push_notification_events WHERE id=$2) AS event_eligible,
      (SELECT status FROM push_notification_deliveries WHERE event_id=$2 LIMIT 1) AS delivery_status`,
  [notification.rows[0].id, queuedEvent.rows[0].id]);
  assert.deepEqual(removed.rows[0], {
    notification_count: 0, event_eligible: false, delivery_status: 'expired',
  }, 'deleting an inbox entry must also cancel its unsent push');
  checks++;

  await api(`/push/subscriptions/${deviceIds[0]}`, ownerToken, 'DELETE',
    { deviceSecret: `${randomUUID()}${randomUUID()}` }, 204);
  assert.equal(await activeCount(users[0], 'web'), 2, 'A wrong device proof cannot remove a subscription.');
  assert.deepEqual(await api('/push/subscriptions/status', ownerToken, 'POST', {
    deviceId: deviceIds[0], deviceSecret: deviceSecrets[0],
  }), { registered: true, enabled: true });
  assert.deepEqual(await api('/push/subscriptions/status', ownerToken, 'POST', {
    deviceId: deviceIds[0], deviceSecret: `${randomUUID()}${randomUUID()}`,
  }), { registered: false, enabled: false }, 'a device status query must prove ownership of the device secret');
  checks++;
  await api(`/push/subscriptions/${deviceIds[0]}`, ownerToken, 'DELETE',
    { deviceSecret: deviceSecrets[0] }, 204);
  assert.equal(await activeCount(users[0], 'web'), 1);
  const removedDevice = await pool.query('SELECT count(*)::int AS count FROM push_subscriptions WHERE device_id=$1', [deviceIds[0]]);
  assert.equal(removedDevice.rows[0]?.count, 0, 'unregister removes only that device row and its transport credentials');
  assert.deepEqual(await api('/push/subscriptions/status', ownerToken, 'POST', {
    deviceId: deviceIds[0], deviceSecret: deviceSecrets[0],
  }), { registered: false, enabled: false });
  await api('/push/subscriptions', ownerToken, 'POST', {
    deviceId: deviceIds[0], deviceSecret: deviceSecrets[0], platform: 'web',
    endpoint: endpoints[0], keys,
  }, 204);
  assert.deepEqual(await api('/push/subscriptions/status', ownerToken, 'POST', {
    deviceId: deviceIds[0], deviceSecret: deviceSecrets[0],
  }), { registered: true, enabled: true }, 'the same device can create a fresh subscription after turning push back on');
  await api(`/push/subscriptions/${deviceIds[0]}`, ownerToken, 'DELETE',
    { deviceSecret: deviceSecrets[0] }, 204);
  assert.deepEqual(await api('/push/subscriptions/status', ownerToken, 'POST', {
    deviceId: deviceIds[0], deviceSecret: deviceSecrets[0],
  }), { registered: false, enabled: false });
  assert.deepEqual(await api('/push/subscriptions/status', ownerToken, 'POST', {
    deviceId: deviceIds[1], deviceSecret: deviceSecrets[1],
  }), { registered: true, enabled: true });
  assert.deepEqual(await api('/push/subscriptions/status', ownerToken, 'POST', {
    deviceId: expoDeviceId, deviceSecret: expoDeviceSecret,
  }), { registered: true, enabled: true }, 'turning off web devices must not disable Android devices');
  await api(`/push/subscriptions/${deviceIds[1]}`, ownerToken, 'DELETE',
    { deviceSecret: deviceSecrets[1] }, 204);
  assert.equal(await activeCount(users[0], 'web'), 0);
  checks += 3;

  await api('/push/subscriptions', ownerToken, 'POST', {
    deviceId: expoDeviceId,
    deviceSecret: expoDeviceSecret,
    platform: 'expo',
    expoPushToken: expoTokens[0],
  }, 204);
  await api('/push/subscriptions', ownerToken, 'POST', {
    deviceId: expoDeviceId,
    deviceSecret: expoDeviceSecret,
    platform: 'expo',
    expoPushToken: expoTokens[1],
  }, 204);
  assert.deepEqual(await api('/push/subscriptions/status', ownerToken, 'POST', {
    deviceId: expoDeviceId, deviceSecret: expoDeviceSecret,
  }), { registered: true, enabled: true });
  const rotated = await pool.query(`SELECT expo_push_token FROM push_subscriptions
    WHERE device_id=$1 AND owner_id=$2 AND revoked_at IS NULL`, [expoDeviceId, users[0]]);
  assert.deepEqual(rotated.rows.map(row => row.expo_push_token), [expoTokens[1]],
    'a refreshed Expo token replaces the previous token on the same securely bound device');
  checks++;

  await api('/auth/logout', otherToken, 'POST', undefined, 204);
  const otherSession = await api('/auth/session', otherToken);
  assert.equal(otherSession.user, null, 'legacy Web logout remains valid without a push-device body');
  checks++;

  await api('/auth/logout', ownerToken, 'POST', { deviceId: expoDeviceId, deviceSecret: expoDeviceSecret }, 204);
  assert.equal(await activeCount(users[0]), 0, 'logout removes the authenticated device push token transactionally');
  const revokedSession = await api('/auth/session', ownerToken);
  assert.equal(revokedSession.user, null, 'logout still revokes the session');
  checks += 2;

  console.log(`PASS ${checks} push API checks: public-key privacy, multi-device ownership, conflict rejection, token refresh, and transactional logout cleanup.`);
} finally {
  await pool.query('DELETE FROM push_subscriptions WHERE owner_id=ANY($1::text[])', [users]).catch(() => {});
  await pool.query('DELETE FROM push_notification_events WHERE recipient_id=ANY($1::text[])', [users]).catch(() => {});
  await pool.query('DELETE FROM social_notifications WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])', [users]).catch(() => {});
  await pool.query('DELETE FROM push_notification_broadcasts WHERE created_by=ANY($1::text[])', [users]).catch(() => {});
  await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [users]).catch(() => {});
  await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [users]).catch(() => {});
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]).catch(() => {});
}
