import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import {
  buildDirectMessagePushNotification,
  processPushNotificationQueue,
} from '../src/lib/push-notifications.ts';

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
const secondExpoDeviceId = randomUUID();
const secondExpoDeviceSecret = `${randomUUID()}${randomUUID()}`;
const secondExpoToken = `ExpoPushToken[${tag}_second]`;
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

async function queuePrivateMessage({ threadId, senderId, recipientId, actorName, body }) {
  const message = (await pool.query(`INSERT INTO direct_messages(thread_id,sender_id,client_id,body)
    VALUES($1,$2,$3,$4) RETURNING id,created_at`,
  [threadId, senderId, randomUUID(), body])).rows[0];
  const notice = buildDirectMessagePushNotification({
    id: message.id,
    threadId,
    recipientId,
    actorName,
    createdAt: message.created_at,
    messageBody: body,
    soundEnabled: false,
  });
  const event = (await pool.query(`INSERT INTO push_notification_events
      (recipient_id,event_key,title,body,data,is_eligible,created_at,expires_at)
    VALUES($1,$2,$3,$4,$5::jsonb,true,$6,$6::timestamptz+interval '7 days')
    RETURNING id`,
  [recipientId, `dm:${message.id}`, notice.title, notice.body, JSON.stringify(notice.data), message.created_at])).rows[0];
  return { messageId: message.id, eventId: event.id };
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
  await api('/push/subscriptions', null, 'GET', undefined, 401);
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
  const configAgain = await api('/push/config', null);
  assert.equal(configAgain.webPushPublicKey, config.webPushPublicKey, 'the public key remains stable between config reads');
  const persistedVapid = await pool.query(`SELECT web_push_public_key AS public_key,
      length(web_push_private_key)>0 AS private_key_persisted
    FROM push_provider_settings WHERE id=true`);
  assert.equal(persistedVapid.rows[0]?.public_key, config.webPushPublicKey);
  assert.equal(persistedVapid.rows[0]?.private_key_persisted, true);
  checks += 4;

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
  const listedDevices = await api('/push/subscriptions', ownerToken);
  assert.deepEqual(new Set(listedDevices.devices.map(device => device.deviceId)),
    new Set([...deviceIds, expoDeviceId]), 'the owner sees all active platforms and devices');
  assert.deepEqual(await api('/push/subscriptions', otherToken), { devices: [] },
    'another account cannot list someone else’s devices');
  assert.ok(listedDevices.devices.every(device => ![
    'deviceSecret', 'deviceSecretHash', 'expoPushToken', 'endpoint', 'p256dhKey', 'authKey',
  ].some(secret => Object.hasOwn(device, secret))), 'device summaries never expose proof or provider credentials');
  checks += 3;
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

  await api(`/push/devices/${deviceIds[0]}`, otherToken, 'DELETE', undefined, 204);
  assert.equal(await activeCount(users[0], 'web'), 2,
    'a foreign account cannot disable another account’s device');
  const remoteDevice = await pool.query(`SELECT id,created_at FROM push_subscriptions
    WHERE device_id=$1 AND owner_id=$2 AND notifications_enabled AND revoked_at IS NULL`,
  [deviceIds[1], users[0]]);
  const removalEvent = await pool.query(`INSERT INTO push_notification_events
      (recipient_id,event_key,title,body,data,is_eligible,created_at,expires_at)
    VALUES($1,$2,'Device removal test','Synthetic queued alert',$3::jsonb,true,now()-interval '1 minute',now()+interval '1 hour')
    RETURNING id,created_at`,
  [users[0], `device-removal:${tag}`, JSON.stringify({ sourceType: 'test' })]);
  await pool.query(`INSERT INTO push_notification_deliveries(event_id,subscription_id)
    VALUES($1,$2)`, [removalEvent.rows[0].id, remoteDevice.rows[0].id]);
  await api(`/push/devices/${deviceIds[1]}`, ownerToken, 'DELETE', undefined, 204);
  const removedRemoteDevice = await pool.query(`SELECT notifications_enabled,revoked_at,
      (SELECT status FROM push_notification_deliveries WHERE event_id=$2 AND subscription_id=s.id) AS delivery_status
    FROM push_subscriptions s WHERE device_id=$1 AND owner_id=$3`,
  [deviceIds[1], removalEvent.rows[0].id, users[0]]);
  assert.equal(removedRemoteDevice.rows[0]?.notifications_enabled, false);
  assert.equal(removedRemoteDevice.rows[0]?.delivery_status, 'expired');
  assert.ok(removedRemoteDevice.rows[0].revoked_at instanceof Date,
    'removal keeps a non-sendable tombstone so this device cannot silently re-register');
  const remainingDevices = await api('/push/subscriptions', ownerToken);
  assert.deepEqual(new Set(remainingDevices.devices.map(device => device.deviceId)),
    new Set([deviceIds[0], expoDeviceId]), 'removing one device leaves the other web and Android devices active');
  checks++;
  assert.deepEqual(await api('/push/subscriptions/status', ownerToken, 'POST', {
    deviceId: deviceIds[1], deviceSecret: deviceSecrets[1],
  }), { registered: true, enabled: false }, 'a removed remote device stays blocked from automatic registration');
  await api('/push/subscriptions', ownerToken, 'POST', {
    deviceId: deviceIds[1], deviceSecret: deviceSecrets[1], platform: 'web',
    endpoint: endpoints[1], keys,
  }, 204);
  const reactivatedDevice = await pool.query(`SELECT id,created_at FROM push_subscriptions WHERE device_id=$1`, [deviceIds[1]]);
  assert.ok(new Date(reactivatedDevice.rows[0].created_at).getTime()
    > new Date(removalEvent.rows[0].created_at).getTime(),
  'explicitly re-enabling a removed device excludes alerts created while it was disabled');
  const reenabledAlertBody = `Alert after explicit re-enable ${tag}`;
  const reenabledEvent = await pool.query(`INSERT INTO push_notification_events
      (recipient_id,event_key,title,body,data,is_eligible,created_at,expires_at)
    VALUES($1,$2,'Re-enabled device alert',$3,$4::jsonb,true,now(),now()+interval '1 hour')
    RETURNING id,created_at`,
  [users[0], `device-reenabled:${tag}`, reenabledAlertBody, JSON.stringify({ sourceType: 'test' })]);
  const originalFetchAfterReenable = globalThis.fetch;
  const reenabledExpoDeliveries = [];
  const reenabledWebDeliveries = [];
  globalThis.fetch = async (_url, init) => {
    reenabledExpoDeliveries.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ data: { status: 'ok' } }), { status: 200 });
  };
  const reenabledWebPushSender = async (subscription, payload) => {
    reenabledWebDeliveries.push({
      endpoint: subscription.endpoint,
      payload: JSON.parse(String(payload)),
    });
  };
  try {
    await processPushNotificationQueue({ recipientId: users[0], webPushSender: reenabledWebPushSender });
  } finally {
    globalThis.fetch = originalFetchAfterReenable;
  }
  assert.equal(reenabledWebDeliveries.some(({ endpoint, payload }) =>
    endpoint === endpoints[1] && payload.body === 'Synthetic queued alert'), false,
  'an alert queued before removal is not replayed to the explicitly re-enabled device');
  assert.ok(reenabledWebDeliveries.some(({ endpoint, payload }) =>
    endpoint === endpoints[1] && payload.body === reenabledAlertBody),
  'the explicitly re-enabled device receives a new eligible alert');
  const reenabledDeliveryStates = await pool.query(`SELECT e.id,d.status FROM push_notification_deliveries d
    JOIN push_notification_events e ON e.id=d.event_id
    WHERE d.subscription_id=$1 AND e.id=ANY($2::uuid[]) ORDER BY e.id`,
  [reactivatedDevice.rows[0].id, [removalEvent.rows[0].id, reenabledEvent.rows[0].id]]);
  assert.deepEqual(new Map(reenabledDeliveryStates.rows.map(row => [row.id, row.status])),
    new Map([[removalEvent.rows[0].id, 'expired'], [reenabledEvent.rows[0].id, 'delivered']]),
    'the old delivery stays expired while the new delivery is acknowledged');
  checks += 8;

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
  await api('/push/subscriptions', ownerToken, 'POST', {
    deviceId: secondExpoDeviceId,
    deviceSecret: secondExpoDeviceSecret,
    platform: 'expo',
    expoPushToken: secondExpoToken,
  }, 204);
  await api('/push/subscriptions', ownerToken, 'POST', {
    deviceId: deviceIds[0],
    deviceSecret: deviceSecrets[0],
    platform: 'web',
    deviceName: 'Synthetic browser',
    endpoint: endpoints[0],
    keys,
  }, 204);
  assert.equal(await activeCount(users[0], 'expo'), 2,
    'one account can keep independent Android subscriptions on two devices');
  assert.equal(await activeCount(users[0], 'web'), 1,
    'the same account can keep a browser subscription alongside its Android devices');
  await api('/push/test', ownerToken, 'POST', undefined, 204);
  const switchAlertBody = `Queued before account switch ${tag}`;
  const switchAlert = await pool.query(`INSERT INTO push_notification_events
      (recipient_id,event_key,title,body,data,is_eligible,created_at,expires_at)
    VALUES($1,$2,'Old account alert',$3,$4::jsonb,true,now(),now()+interval '1 hour')
    RETURNING id,created_at`,
  [users[0], `account-switch:${tag}`, switchAlertBody, JSON.stringify({ sourceType: 'test', webPath: '/' })]);
  const phoneSubscription = await pool.query(`SELECT id FROM push_subscriptions
    WHERE device_id=$1 AND owner_id=$2 AND notifications_enabled AND revoked_at IS NULL`,
  [expoDeviceId, users[0]]);
  assert.ok(phoneSubscription.rows[0]?.id, 'the old alert is queued while the phone belongs to the first account');
  await pool.query(`INSERT INTO push_notification_deliveries(event_id,subscription_id)
    VALUES($1,$2)`, [switchAlert.rows[0].id, phoneSubscription.rows[0].id]);
  const ownerMessagePreferences = await api('/push/preferences', ownerToken);
  await api('/push/preferences', ownerToken, 'PUT', {
    ...ownerMessagePreferences, showMessageContent: true,
  });
  const otherMessagePreferences = await api('/push/preferences', otherToken);
  await api('/push/preferences', otherToken, 'PUT', {
    ...otherMessagePreferences, showMessageContent: true,
  });
  const messageThread = (await pool.query(`INSERT INTO conversations(user_low,user_high)
    VALUES(least($1::text,$2::text),greatest($1::text,$2::text)) RETURNING id`,
  [users[0], users[1]])).rows[0].id;
  const oldPrivateMessageBody = `Private text from old account ${tag}`;
  const oldPrivateMessage = await queuePrivateMessage({
    threadId: messageThread,
    senderId: users[1],
    recipientId: users[0],
    actorName: `PushApi1${tag.slice(0, 5)}`,
    body: oldPrivateMessageBody,
  });
  await pool.query(`INSERT INTO push_notification_deliveries(event_id,subscription_id)
    VALUES($1,$2)`, [oldPrivateMessage.eventId, phoneSubscription.rows[0].id]);
  const queuedOldPrivateMessage = await pool.query(`SELECT e.body,d.status FROM push_notification_events e
    JOIN push_notification_deliveries d ON d.event_id=e.id
    WHERE e.id=$1 AND d.subscription_id=$2`,
  [oldPrivateMessage.eventId, phoneSubscription.rows[0].id]);
  assert.deepEqual(queuedOldPrivateMessage.rows, [{
    body: `PushApi1${tag.slice(0, 5)}: ${oldPrivateMessageBody}`,
    status: 'pending',
  }], 'a private message containing text is queued for the phone before the account switch');
  checks += 4;

  await api('/auth/logout', otherToken, 'POST', undefined, 204);
  const otherSession = await api('/auth/session', otherToken);
  assert.equal(otherSession.user, null, 'legacy Web logout remains valid without a push-device body');
  checks++;

  await api(`/push/subscriptions/${expoDeviceId}`, ownerToken, 'DELETE', {
    deviceSecret: `${randomUUID()}${randomUUID()}`,
  }, 204);
  assert.equal(await activeCount(users[0], 'expo'), 2,
    'a failed device proof cannot remove either Android subscription');
  await api('/auth/logout', ownerToken, 'POST', undefined, 409);
  assert.equal(await activeCount(users[0], 'expo'), 2,
    'native logout without the saved identity cannot leave a sendable device behind');
  assert.equal((await api('/auth/session', ownerToken)).user.id, users[0],
    'incomplete push cleanup does not revoke the account session');
  await api('/auth/logout', ownerToken, 'POST', {
    deviceId: expoDeviceId, deviceSecret: `${randomUUID()}${randomUUID()}`,
  }, 409);
  assert.equal(await activeCount(users[0], 'expo'), 2,
    'a wrong device proof cannot silently leave the sendable subscription behind');
  checks += 4;
  await api('/auth/logout', ownerToken, 'POST', { deviceId: expoDeviceId, deviceSecret: expoDeviceSecret }, 204);
  assert.equal(await activeCount(users[0], 'expo'), 1,
    'logout removes only the authenticated phone and keeps the other device active');
  const remainingDevice = await pool.query(`SELECT owner_id,notifications_enabled,revoked_at FROM push_subscriptions
    WHERE device_id=$1`, [secondExpoDeviceId]);
  assert.deepEqual(remainingDevice.rows, [{ owner_id: users[0], notifications_enabled: true, revoked_at: null }],
    'the remaining phone stays registered to the original account');
  const removedPhoneDelivery = await pool.query(`SELECT count(*)::int AS count
    FROM push_notification_deliveries WHERE event_id=$1 AND subscription_id=$2`,
  [switchAlert.rows[0].id, phoneSubscription.rows[0].id]);
  assert.equal(removedPhoneDelivery.rows[0]?.count, 0,
    'logout removes the old phone’s queued delivery with its device row');
  checks += 2;
  const revokedSession = await api('/auth/session', ownerToken);
  assert.equal(revokedSession.user, null, 'logout still revokes the session');
  const switchedSession = await api('/auth/login', null, 'POST', { email: emails[1], password });
  await api('/push/subscriptions', switchedSession.token, 'POST', {
    deviceId: expoDeviceId,
    deviceSecret: expoDeviceSecret,
    platform: 'expo',
    expoPushToken: expoTokens[1],
  }, 204);
  assert.equal(await activeCount(users[0]), 2,
    'the previous account retains its other phone and browser after the first phone changes accounts');
  assert.equal(await activeCount(users[0], 'expo'), 1,
    'the original account keeps only its other phone after the first phone switches accounts');
  assert.equal(await activeCount(users[1], 'expo'), 1, 'the switched phone is registered only under its current account');
  assert.equal(await activeCount(users[0], 'web'), 1,
    'switching the phone to another account leaves the browser under its original owner');
  const browserAfterSwitch = await pool.query(`SELECT owner_id,notifications_enabled,revoked_at,endpoint
    FROM push_subscriptions WHERE device_id=$1`, [deviceIds[0]]);
  assert.deepEqual(browserAfterSwitch.rows, [{
    owner_id: users[0], notifications_enabled: true, revoked_at: null, endpoint: endpoints[0],
  }]);
  const switchedAccountDevices = await api('/push/subscriptions', switchedSession.token);
  assert.equal(switchedAccountDevices.devices.some(device => device.deviceId === deviceIds[0]), false,
    'the new phone account cannot claim or see the original browser subscription');
  assert.deepEqual(await api('/push/subscriptions/status', switchedSession.token, 'POST', {
    deviceId: expoDeviceId, deviceSecret: expoDeviceSecret,
  }), { registered: true, enabled: true });
  const switchedOwner = await pool.query(`SELECT owner_id,expo_push_token FROM push_subscriptions
    WHERE device_id=$1`, [expoDeviceId]);
  assert.deepEqual(switchedOwner.rows, [{ owner_id: users[1], expo_push_token: expoTokens[1] }]);

  const newAccountAlertBody = `Eligible after switch ${tag}`;
  const newAccountAlert = await pool.query(`INSERT INTO push_notification_events
      (recipient_id,event_key,title,body,data,is_eligible,created_at,expires_at)
    VALUES($1,$2,'New account alert',$3,$4::jsonb,true,now(),now()+interval '1 hour')
    RETURNING id`,
  [users[1], `account-switch-new:${tag}`, newAccountAlertBody,
    JSON.stringify({ sourceType: 'test', webPath: '/' })]);
  const switchedPhoneSubscription = await pool.query(`SELECT id FROM push_subscriptions
    WHERE device_id=$1 AND owner_id=$2 AND notifications_enabled AND revoked_at IS NULL`,
  [expoDeviceId, users[1]]);
  const newPrivateMessageBody = `Private text for new account ${tag}`;
  const newPrivateMessage = await queuePrivateMessage({
    threadId: messageThread,
    senderId: users[0],
    recipientId: users[1],
    actorName: `PushApi0${tag.slice(0, 5)}`,
    body: newPrivateMessageBody,
  });
  const originalFetch = globalThis.fetch;
  const expoDeliveries = { firstAccount: [], secondAccount: [] };
  const browserDeliveries = { firstAccount: [], secondAccount: [] };
  let processingAccount = 'firstAccount';
  globalThis.fetch = async (_url, init) => {
    expoDeliveries[processingAccount].push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ data: { status: 'ok' } }), { status: 200 });
  };
  const webPushSender = async (subscription, payload) => {
    browserDeliveries[processingAccount].push({
      subscription, payload: JSON.parse(String(payload)),
    });
  };
  try {
    await processPushNotificationQueue({ recipientId: users[0], webPushSender });
    processingAccount = 'secondAccount';
    await processPushNotificationQueue({ recipientId: users[1], webPushSender });
  } finally {
    globalThis.fetch = originalFetch;
  }
  const retainedBrowser = await pool.query(`SELECT owner_id,notifications_enabled,revoked_at,endpoint
    FROM push_subscriptions WHERE device_id=$1`, [deviceIds[0]]);
  assert.deepEqual(retainedBrowser.rows, [{
    owner_id: users[0], notifications_enabled: true, revoked_at: null, endpoint: endpoints[0],
  }], 'logging out from Android and switching accounts keeps the browser with its original owner');
  assert.ok(browserDeliveries.firstAccount.some(({ subscription, payload }) =>
    subscription.endpoint === endpoints[0] && payload.body === 'Test bildirimi cihazına ulaştı.'),
  'the browser receives its queued test alert after Android logout');
  assert.ok(browserDeliveries.firstAccount.some(({ subscription, payload }) =>
    subscription.endpoint === endpoints[0] && payload.body === switchAlertBody),
  'the first account’s browser still receives its own queued alert');
  assert.ok(expoDeliveries.firstAccount.some(payload =>
    payload.to === secondExpoToken && payload.body === switchAlertBody),
  'the first account’s remaining phone receives its queued alert');
  assert.ok(expoDeliveries.firstAccount.some(payload =>
    payload.to === secondExpoToken && payload.body.includes(oldPrivateMessageBody)),
  'the first account’s remaining phone receives its private message alert');
  assert.ok(browserDeliveries.firstAccount.some(({ subscription, payload }) =>
    subscription.endpoint === endpoints[0] && payload.body.includes(oldPrivateMessageBody)),
  'the first account’s browser receives its private message alert');
  assert.equal(expoDeliveries.firstAccount.some(payload =>
    payload.to === expoTokens[1] && payload.body === switchAlertBody), false,
  'the old account’s queued alert never reaches the phone after it switches accounts');
  assert.equal(expoDeliveries.firstAccount.some(payload =>
    payload.to === expoTokens[1] && payload.body.includes(oldPrivateMessageBody)), false,
  'the previous account’s private message text never reaches the switched phone');
  const staleDeviceDelivery = await pool.query(`SELECT count(*)::int AS count
    FROM push_notification_deliveries WHERE event_id=$1 AND subscription_id=$2`,
  [switchAlert.rows[0].id, switchedPhoneSubscription.rows[0].id]);
  assert.equal(staleDeviceDelivery.rows[0]?.count, 0,
    'fan-out does not attach the old account event to the re-registered phone');
  const stalePrivateMessageDelivery = await pool.query(`SELECT count(*)::int AS count
    FROM push_notification_deliveries WHERE event_id=$1 AND subscription_id=$2`,
  [oldPrivateMessage.eventId, switchedPhoneSubscription.rows[0].id]);
  assert.equal(stalePrivateMessageDelivery.rows[0]?.count, 0,
    'fan-out does not attach the old private message to the re-registered phone');
  assert.ok(expoDeliveries.secondAccount.some(payload =>
    payload.to === expoTokens[1] && payload.body === newAccountAlertBody),
  'the switched phone receives a new eligible alert for its new account');
  assert.ok(expoDeliveries.secondAccount.some(payload =>
    payload.to === expoTokens[1] && payload.body.includes(newPrivateMessageBody)),
  'the switched phone still receives private messages for its new account');
  assert.equal(expoDeliveries.secondAccount.some(payload =>
    payload.body.includes(oldPrivateMessageBody) || payload.body === switchAlertBody
      || payload.body === 'Test bildirimi cihazına ulaştı.'), false,
  'the new account receives no queued alert or private message from the previous owner');
  const browserDeliveryStatus = await pool.query(`SELECT d.status FROM push_notification_deliveries d
    JOIN push_notification_events e ON e.id=d.event_id
    JOIN push_subscriptions s ON s.id=d.subscription_id
    WHERE e.recipient_id=$1 AND e.body='Test bildirimi cihazına ulaştı.' AND s.device_id=$2`,
  [users[0], deviceIds[0]]);
  assert.ok(browserDeliveryStatus.rows.some(row => row.status === 'delivered'),
    'the browser test alert delivery is recorded as delivered');
  const newOwnerDeliveryStatus = await pool.query(`SELECT d.status FROM push_notification_deliveries d
    WHERE d.event_id=$1 AND d.subscription_id=$2`, [newAccountAlert.rows[0].id, switchedPhoneSubscription.rows[0].id]);
  assert.deepEqual(newOwnerDeliveryStatus.rows, [{ status: 'delivered' }],
    'the new account alert is acknowledged for the switched device');
  const newPrivateMessageStatus = await pool.query(`SELECT d.status FROM push_notification_deliveries d
    WHERE d.event_id=$1 AND d.subscription_id=$2`,
  [newPrivateMessage.eventId, switchedPhoneSubscription.rows[0].id]);
  assert.deepEqual(newPrivateMessageStatus.rows, [{ status: 'delivered' }],
    'the new account private message is acknowledged for the switched device');
  const oldPrivateMessageOtherDevices = await pool.query(`SELECT s.device_id,d.status
    FROM push_notification_deliveries d JOIN push_subscriptions s ON s.id=d.subscription_id
    WHERE d.event_id=$1 ORDER BY s.device_id`, [oldPrivateMessage.eventId]);
  assert.deepEqual(new Set(oldPrivateMessageOtherDevices.rows.map(row => row.device_id)),
    new Set([deviceIds[0], secondExpoDeviceId]),
    'the old private message remains deliverable only to the first account’s other devices');
  assert.ok(oldPrivateMessageOtherDevices.rows.every(row => row.status === 'delivered'),
    'the first account’s other devices acknowledge the old private message');
  checks += 15;

  await api('/auth/logout', switchedSession.token, 'POST', {
    deviceId: expoDeviceId, deviceSecret: expoDeviceSecret,
  }, 204);
  assert.equal(await activeCount(users[1], 'expo'), 0, 'logging out of the new account removes the same phone again');
  assert.equal(await activeCount(users[0], 'expo'), 1,
    'logging out of the switched phone never removes the original account’s remaining phone');
  assert.equal(await activeCount(users[0], 'web'), 1,
    'the original account’s browser stays active after the phone logs out of the second account');
  checks += 9;

  console.log(`PASS ${checks} push API checks: device ownership, mixed-platform logout, account switching, token refresh, and transactional cleanup.`);
} finally {
  await pool.query('DELETE FROM push_subscriptions WHERE owner_id=ANY($1::text[])', [users]).catch(() => {});
  await pool.query('DELETE FROM push_notification_events WHERE recipient_id=ANY($1::text[])', [users]).catch(() => {});
  await pool.query('DELETE FROM social_notifications WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])', [users]).catch(() => {});
  await pool.query('DELETE FROM push_notification_broadcasts WHERE created_by=ANY($1::text[])', [users]).catch(() => {});
  await pool.query(`DELETE FROM conversations
    WHERE user_low=ANY($1::text[]) OR user_high=ANY($1::text[])`, [users]).catch(() => {});
  await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [users]).catch(() => {});
  await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [users]).catch(() => {});
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]).catch(() => {});
}
