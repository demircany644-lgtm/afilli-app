import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1'
  || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Okey VIP expiry reminder tests only run against the Replit development database.');
}

const { pool } = await import('@workspace/db');
const { processPushNotificationQueue, scheduleOkeyVipExpiryReminders } =
  await import('../src/lib/push-notifications.ts');

const marker = randomUUID().replaceAll('-', '');
const enabledUserId = `okey_vip_reminder_${marker}_enabled`;
const disabledUserId = `okey_vip_reminder_${marker}_disabled`;
const retryUserId = `okey_vip_reminder_${marker}_retry`;
const renewedUserId = `okey_vip_reminder_${marker}_renewed`;
const permissionBlockedUserId = `okey_vip_reminder_${marker}_permission_blocked`;
const expiredTokenUserId = `okey_vip_reminder_${marker}_expired_token`;
const browserUserId = `okey_vip_reminder_${marker}_browser`;
const switchedFromUserId = `okey_vip_reminder_${marker}_switched_from`;
const switchedToUserId = `okey_vip_reminder_${marker}_switched_to`;
const permanentUserId = `okey_vip_reminder_${marker}_permanent`;
const utcBeforeMidnightUserId = `okey_vip_reminder_${marker}_utc_before`;
const utcAfterMidnightUserId = `okey_vip_reminder_${marker}_utc_after`;
const istanbulBeforeMidnightUserId = `okey_vip_reminder_${marker}_istanbul_before`;
const istanbulAfterMidnightUserId = `okey_vip_reminder_${marker}_istanbul_after`;
const users = [
  enabledUserId, disabledUserId, retryUserId, renewedUserId, permissionBlockedUserId,
  expiredTokenUserId, browserUserId, switchedFromUserId, switchedToUserId, permanentUserId,
  utcBeforeMidnightUserId,
  utcAfterMidnightUserId, istanbulBeforeMidnightUserId, istanbulAfterMidnightUserId,
];
const subscriptionIds = Array.from({ length: 12 }, () => randomUUID());
const deviceIds = Array.from({ length: 10 }, () => randomUUID());
const enabledToken = `ExpoPushToken[${randomUUID()}]`;
const disabledToken = `ExpoPushToken[${randomUUID()}]`;
const retryToken = `ExpoPushToken[${randomUUID()}]`;
const renewedToken = `ExpoPushToken[${randomUUID()}]`;
const blockedPrimaryToken = `ExpoPushToken[${randomUUID()}]`;
const blockedSecondaryToken = `ExpoPushToken[${randomUUID()}]`;
const expiredExpoToken = `ExpoPushToken[${randomUUID()}]`;
const validAfterExpiredToken = `ExpoPushToken[${randomUUID()}]`;
const switchedDeviceToken = `ExpoPushToken[${randomUUID()}]`;
const browserEndpoint = `https://push.mock.invalid/okey-vip/${marker}`;
let testReady = false;
let requests = [];
const webPushRequests = [];

try {
  const identity = await pool.query('SELECT current_database() AS name');
  const databaseName = String(identity.rows[0]?.name ?? '');
  if (!databaseName || /(^|[_-])prod(?:uction)?($|[_-])/i.test(databaseName)) {
    throw new Error('Okey VIP reminder tests refuse a production or unidentified database.');
  }
  const schema = await pool.query(`SELECT
    to_regclass('public.okey_vip_memberships') AS vip,
    to_regclass('public.push_notification_events') AS events,
    to_regclass('public.push_notification_deliveries') AS deliveries,
    to_regclass('public.push_subscriptions') AS subscriptions,
    to_regclass('public.push_notification_preferences') AS preferences`);
  if (Object.values(schema.rows[0] ?? {}).some((value) => !value)) {
    throw new Error('Okey VIP or push notification schemas are not installed in the test database.');
  }
  testReady = true;

  await pool.query(`INSERT INTO community_users(id,nickname) VALUES
    ($1,'Okey VIP Hatırlatma Testi'),($2,'Okey VIP Tercih Testi'),
    ($3,'Okey VIP Yeniden Deneme Testi'),($4,'Okey VIP Yenileme Testi'),
    ($5,'Okey VIP İzin Testi'),($6,'Okey VIP Eski Anahtar Testi'),
    ($7,'Okey VIP Tarayıcı İzin Testi'),($8,'Okey VIP Eski Hesap Testi'),
    ($9,'Okey VIP Yeni Hesap Testi'),($10,'Okey VIP Süresiz Testi'),
    ($11,'Okey VIP UTC Gece Yarısı Öncesi'),($12,'Okey VIP UTC Gece Yarısı Sonrası'),
    ($13,'Okey VIP İstanbul Gece Yarısı Öncesi'),($14,'Okey VIP İstanbul Gece Yarısı Sonrası')`,
  users);
  await pool.query(`INSERT INTO okey_vip_memberships(user_id,starts_at,expires_at,source)
    VALUES ($1,now(),now()+interval '2 days','admin'),
      ($2,now(),now()+interval '2 days','admin'),
      ($3,now(),now()+interval '2 days','admin'),
      ($4,now(),now()+interval '2 days','admin'),
      ($5,now(),now()+interval '2 days','admin'),
      ($6,now(),now()+interval '2 days','admin'),
      ($7,now(),now()+interval '2 days','admin'),
      ($8,now(),now()+interval '2 days','admin'),
      ($9,now(),now()+interval '2 days','admin'),
      ($10,now(),NULL,'admin')`, users.slice(0, 10));
  await pool.query(`WITH boundaries AS (
      SELECT
        (date_trunc('day',now() AT TIME ZONE 'UTC')+interval '1 day') AT TIME ZONE 'UTC' AS utc_midnight,
        (date_trunc('day',now() AT TIME ZONE 'Europe/Istanbul')+interval '1 day')
          AT TIME ZONE 'Europe/Istanbul' AS istanbul_midnight
    ), expiries(user_id,expires_at) AS (
      SELECT $1,utc_midnight-interval '1 minute' FROM boundaries
      UNION ALL SELECT $2,utc_midnight+interval '1 minute' FROM boundaries
      UNION ALL SELECT $3,istanbul_midnight-interval '1 minute' FROM boundaries
      UNION ALL SELECT $4,istanbul_midnight+interval '1 minute' FROM boundaries
    )
    INSERT INTO okey_vip_memberships(user_id,starts_at,expires_at,source)
    SELECT user_id,now()-interval '1 day',expires_at,'admin' FROM expiries`,
  [utcBeforeMidnightUserId, utcAfterMidnightUserId,
    istanbulBeforeMidnightUserId, istanbulAfterMidnightUserId]);
  await pool.query(`INSERT INTO push_subscriptions
    (id,owner_id,device_id,device_secret_hash,platform,notifications_enabled,expo_push_token,endpoint,p256dh_key,auth_key)
    VALUES ($1,$2,$3,'synthetic-test-proof','expo',true,$4,NULL,NULL,NULL),
      ($5,$6,$7,'synthetic-test-proof','expo',true,$8,NULL,NULL,NULL),
      ($9,$10,$11,'synthetic-test-proof','expo',true,$12,NULL,NULL,NULL),
      ($13,$14,$15,'synthetic-test-proof','expo',true,$16,NULL,NULL,NULL),
      ($17,$18,$19,'synthetic-test-proof','expo',true,$20,NULL,NULL,NULL),
      ($21,$22,$23,'synthetic-test-proof','expo',true,$24,NULL,NULL,NULL),
      ($25,$26,$27,'synthetic-test-proof','expo',true,$28,NULL,NULL,NULL),
      ($29,$30,$31,'synthetic-test-proof','expo',true,$32,NULL,NULL,NULL),
      ($33,$34,$35,'synthetic-test-proof','expo',true,$36,NULL,NULL,NULL)`,
  [subscriptionIds[0], enabledUserId, deviceIds[0], enabledToken,
    subscriptionIds[1], disabledUserId, deviceIds[1], disabledToken,
    subscriptionIds[2], retryUserId, deviceIds[2], retryToken,
    subscriptionIds[3], renewedUserId, deviceIds[3], renewedToken,
    subscriptionIds[4], permissionBlockedUserId, deviceIds[4], blockedPrimaryToken,
    subscriptionIds[5], permissionBlockedUserId, deviceIds[5], blockedSecondaryToken,
    subscriptionIds[7], expiredTokenUserId, deviceIds[6], expiredExpoToken,
    subscriptionIds[8], expiredTokenUserId, deviceIds[7], validAfterExpiredToken,
    subscriptionIds[10], switchedFromUserId, deviceIds[9], switchedDeviceToken]);
  await pool.query(`INSERT INTO push_subscriptions
    (id,owner_id,device_id,device_secret_hash,platform,notifications_enabled,endpoint,p256dh_key,auth_key)
    VALUES($1,$2,$3,'synthetic-test-proof','web',true,$4,$5,$6)`,
  [subscriptionIds[9], browserUserId, deviceIds[8], browserEndpoint,
    Buffer.alloc(65, 7).toString('base64'), Buffer.alloc(16, 9).toString('base64')]);
  await pool.query(`INSERT INTO push_notification_preferences(user_id,all_push_enabled,system_enabled)
    VALUES($1,true,false),($2,true,true)`, [disabledUserId, retryUserId]);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const request = JSON.parse(String(init?.body));
    requests.push({ url: String(url), token: request.to, data: request.data });
    if (request.to === expiredExpoToken) {
      return new Response(JSON.stringify({
        data: { status: 'error', details: { error: 'DeviceNotRegistered' } },
      }), { status: 200 });
    }
    if (request.to === retryToken && requests.filter((item) => item.token === retryToken).length === 1) {
      return new Response('temporary provider failure', { status: 503 });
    }
    return new Response(JSON.stringify({ data: { status: 'ok' } }), { status: 200 });
  };
  try {
    const concurrentSchedules = await Promise.all([
      scheduleOkeyVipExpiryReminders(),
      scheduleOkeyVipExpiryReminders(),
    ]);
    assert.equal(concurrentSchedules.reduce((total, count) => total + count, 0), 13,
      'overlapping scheduler runs create one event for each temporary membership');
    assert.equal(await scheduleOkeyVipExpiryReminders(), 0,
      'a later scheduler run does not create another event for the same expiry');
    await pool.query(`UPDATE okey_vip_memberships
      SET expires_at=now()+interval '4 days' WHERE user_id=$1`, [renewedUserId]);
    const browserEvent = await pool.query(`SELECT id FROM push_notification_events
      WHERE recipient_id=$1 AND event_key LIKE 'okey-vip-expiry:%'`, [browserUserId]);
    await pool.query(`INSERT INTO push_notification_deliveries
      (event_id,subscription_id,status,next_attempt_at)
      VALUES($1,$2,'pending',now()+interval '1 minute')`,
    [browserEvent.rows[0].id, subscriptionIds[9]]);
    await pool.query('DELETE FROM push_subscriptions WHERE id=$1', [subscriptionIds[9]]);
    await pool.query('DELETE FROM push_subscriptions WHERE id=$1', [subscriptionIds[4]]);
    await pool.query('DELETE FROM push_subscriptions WHERE id=$1', [subscriptionIds[10]]);
    await pool.query(`INSERT INTO push_subscriptions
      (id,owner_id,device_id,device_secret_hash,platform,notifications_enabled,expo_push_token)
      VALUES($1,$2,$3,'synthetic-test-proof','expo',true,$4)`,
    [subscriptionIds[11], switchedToUserId, deviceIds[9], switchedDeviceToken]);
    await processPushNotificationQueue({ recipientId: enabledUserId });
    await processPushNotificationQueue({ recipientId: disabledUserId });
    await processPushNotificationQueue({ recipientId: retryUserId });
    await processPushNotificationQueue({ recipientId: renewedUserId });
    await processPushNotificationQueue({ recipientId: permissionBlockedUserId });
    await processPushNotificationQueue({ recipientId: expiredTokenUserId });
    await processPushNotificationQueue({ recipientId: expiredTokenUserId });
    await processPushNotificationQueue({ recipientId: switchedFromUserId });
    await processPushNotificationQueue({ recipientId: switchedToUserId });
    const browserSender = async (subscription, payload) => {
      webPushRequests.push({ endpoint: subscription.endpoint, payload: JSON.parse(payload) });
      return { statusCode: 201 };
    };
    await processPushNotificationQueue({ recipientId: browserUserId, webPushSender: browserSender });
    assert.equal(webPushRequests.length, 0,
      'a browser with revoked permission must not receive a queued retry');
    const blockedDeliveries = await pool.query(`SELECT count(*)::int AS count
      FROM push_notification_deliveries d JOIN push_notification_events e ON e.id=d.event_id
      WHERE e.recipient_id=$1`, [browserUserId]);
    assert.equal(blockedDeliveries.rows[0].count, 0,
      'removing the browser subscription must remove its pending sendable delivery');
    await pool.query(`INSERT INTO push_subscriptions
      (id,owner_id,device_id,device_secret_hash,platform,notifications_enabled,endpoint,p256dh_key,auth_key)
      VALUES($1,$2,$3,'synthetic-test-proof','web',true,$4,$5,$6)`,
    [subscriptionIds[9], browserUserId, deviceIds[8], browserEndpoint,
      Buffer.alloc(65, 8).toString('base64'), Buffer.alloc(16, 10).toString('base64')]);
    await pool.query(`UPDATE okey_vip_memberships
      SET expires_at=now()+interval '1 day' WHERE user_id=$1`, [browserUserId]);
    assert.equal(await scheduleOkeyVipExpiryReminders(), 1,
      'restoring browser permission allows a later eligible reminder to be queued');
    await processPushNotificationQueue({ recipientId: browserUserId, webPushSender: browserSender });
    await processPushNotificationQueue({ recipientId: browserUserId, webPushSender: browserSender });
    assert.equal(webPushRequests.length, 1,
      'restoring the browser subscription delivers a later eligible alert exactly once');
    assert.equal(webPushRequests[0].endpoint, browserEndpoint);
    await pool.query(`UPDATE push_notification_preferences
      SET system_enabled=false WHERE user_id=$1`, [retryUserId]);
    await pool.query(`UPDATE push_notification_deliveries d SET next_attempt_at=now()
      FROM push_notification_events e
      WHERE d.event_id=e.id AND e.recipient_id=$1 AND e.event_key LIKE 'okey-vip-expiry:%'`,
    [retryUserId]);
    await processPushNotificationQueue({ recipientId: retryUserId });

    await pool.query(`INSERT INTO push_subscriptions
      (id,owner_id,device_id,device_secret_hash,platform,notifications_enabled,expo_push_token)
      VALUES($1,$2,$3,'synthetic-test-proof','expo',true,$4)`,
    [subscriptionIds[6], permissionBlockedUserId, deviceIds[4], blockedPrimaryToken]);
    await pool.query(`UPDATE okey_vip_memberships
      SET expires_at=now()+interval '2 days 1 minute' WHERE user_id=$1`, [permissionBlockedUserId]);
    assert.equal(await scheduleOkeyVipExpiryReminders(), 1,
      'restored permission receives a new reminder event for a later eligible expiry');
    await processPushNotificationQueue({ recipientId: permissionBlockedUserId });
    await pool.query(`UPDATE okey_vip_memberships
      SET expires_at=now()+interval '1 day' WHERE user_id=$1`, [switchedToUserId]);
    assert.equal(await scheduleOkeyVipExpiryReminders(), 1,
      'the current account receives a distinct future reminder after the device changes accounts');
    await processPushNotificationQueue({ recipientId: switchedToUserId });
  } finally {
    globalThis.fetch = originalFetch;
  }

  const eventRows = await pool.query(`SELECT recipient_id,event_key,body,data,is_eligible
    FROM push_notification_events WHERE recipient_id=ANY($1::text[])
      AND event_key LIKE 'okey-vip-expiry:%' ORDER BY recipient_id`, [users]);
  assert.equal(eventRows.rows.length, 16);
  assert.ok(eventRows.rows.every((row) => row.event_key.startsWith('okey-vip-expiry:')));
  const uniqueEventKeys = eventRows.rows.map((row) => `${row.recipient_id}:${row.event_key}`);
  assert.equal(new Set(uniqueEventKeys).size, uniqueEventKeys.length,
    'concurrent scheduling leaves one event per account and expiry');
  const formatIstanbulDate = (instant) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Istanbul', day: '2-digit', month: '2-digit', year: 'numeric',
    }).formatToParts(new Date(instant)).map(({ type, value }) => [type, value]));
    return `${parts.day}.${parts.month}.${parts.year}`;
  };
  for (const userId of [
    utcBeforeMidnightUserId, utcAfterMidnightUserId,
    istanbulBeforeMidnightUserId, istanbulAfterMidnightUserId,
  ]) {
    const event = eventRows.rows.find((row) => row.recipient_id === userId);
    assert.ok(event, `midnight fixture ${userId} has a scheduled reminder`);
    assert.equal(event.event_key, `okey-vip-expiry:${event.data.vipExpiresAt}`,
      'the UTC event key identifies the exact expiry stored in the notification');
    assert.ok(event.body.includes(formatIstanbulDate(event.data.vipExpiresAt)),
      'the visible reminder date matches the expiry in Istanbul time');
  }
  const istanbulBeforeEvent = eventRows.rows.find((row) => row.recipient_id === istanbulBeforeMidnightUserId);
  const istanbulAfterEvent = eventRows.rows.find((row) => row.recipient_id === istanbulAfterMidnightUserId);
  assert.notEqual(formatIstanbulDate(istanbulBeforeEvent.data.vipExpiresAt),
    formatIstanbulDate(istanbulAfterEvent.data.vipExpiresAt),
  'expirations around Istanbul midnight show different local calendar dates');
  assert.ok(eventRows.rows.some((row) => row.recipient_id === permanentUserId) === false,
    'permanent Okey VIP must not create a reminder');

  const deliveryRows = await pool.query(`SELECT e.recipient_id,d.status,d.attempts,d.last_error,e.event_key,d.subscription_id
    FROM push_notification_deliveries d JOIN push_notification_events e ON e.id=d.event_id
    WHERE e.recipient_id=ANY($1::text[]) AND e.event_key LIKE 'okey-vip-expiry:%'`, [users]);
  assert.equal(deliveryRows.rows.length, 9,
    'disabled preferences and the previous account prevent stale delivery');
  const uniqueDeliveryKeys = deliveryRows.rows.map((row) => `${row.event_key}:${row.subscription_id}`);
  assert.equal(new Set(uniqueDeliveryKeys).size, uniqueDeliveryKeys.length,
    'each active device receives at most one delivery for an expiry event');
  const enabledDelivery = deliveryRows.rows.find((row) => row.recipient_id === enabledUserId);
  assert.equal(enabledDelivery?.status, 'delivered');
  assert.equal(enabledDelivery?.attempts, 1);
  const retryDelivery = deliveryRows.rows.find((row) => row.recipient_id === retryUserId);
  assert.equal(retryDelivery?.status, 'expired',
    'a retry must stop when system push preferences are disabled');
  assert.equal(retryDelivery?.attempts, 2,
    'the retried delivery is the same record, not a new duplicate');
  const restoredBrowserDelivery = deliveryRows.rows.find((row) => row.recipient_id === browserUserId);
  assert.equal(restoredBrowserDelivery?.status, 'delivered',
    'a later browser alert is delivered after permission is restored');
  assert.equal(restoredBrowserDelivery?.attempts, 1);
  const blockedDeliveries = deliveryRows.rows.filter((row) => row.recipient_id === permissionBlockedUserId);
  assert.equal(blockedDeliveries.length, 3,
    'the permitted device gets the current reminder, and both devices get the later reminder');
  const blockedEventKeys = [...new Set(blockedDeliveries.map((row) => row.event_key))].sort();
  assert.equal(blockedEventKeys.length, 2);
  const currentBlockedDeliveries = blockedDeliveries.filter((row) => row.event_key === blockedEventKeys[0]);
  const laterBlockedDeliveries = blockedDeliveries.filter((row) => row.event_key === blockedEventKeys[1]);
  assert.deepEqual(currentBlockedDeliveries.map((row) => row.subscription_id), [subscriptionIds[5]],
    'revoking permission on one device leaves the other permitted device subscribed');
  assert.deepEqual(new Set(laterBlockedDeliveries.map((row) => row.subscription_id)),
    new Set([subscriptionIds[5], subscriptionIds[6]]),
    'restoring permission allows both devices to receive a later eligible reminder');
  assert.equal(blockedDeliveries.some((row) =>
    row.event_key === blockedEventKeys[0] && row.subscription_id === subscriptionIds[6]), false,
  'restoring permission does not duplicate an already-created reminder on the re-registered device');
  const expiredTokenDeliveries = deliveryRows.rows.filter((row) => row.recipient_id === expiredTokenUserId);
  assert.equal(expiredTokenDeliveries.length, 2);
  const expiredDeviceDelivery = expiredTokenDeliveries.find((row) => row.subscription_id === subscriptionIds[7]);
  assert.equal(expiredDeviceDelivery?.status, 'expired');
  assert.equal(expiredDeviceDelivery?.attempts, 1);
  assert.equal(expiredDeviceDelivery?.last_error, 'provider_subscription_expired');
  const validDeviceDelivery = expiredTokenDeliveries.find((row) => row.subscription_id === subscriptionIds[8]);
  assert.equal(validDeviceDelivery?.status, 'delivered');
  assert.equal(validDeviceDelivery?.attempts, 1,
    'the valid device is not retried because its sibling device token expired');
  const previousAccountDeliveries = deliveryRows.rows.filter((row) => row.recipient_id === switchedFromUserId);
  const currentAccountDeliveries = deliveryRows.rows.filter((row) => row.recipient_id === switchedToUserId);
  assert.equal(previousAccountDeliveries.length, 0,
    'the old account event does not follow the device after logout');
  assert.equal(currentAccountDeliveries.length, 1,
    'the new account receives one delivery for its later eligible expiry');
  assert.equal(currentAccountDeliveries[0].subscription_id, subscriptionIds[11]);
  const tokenStatus = await pool.query(`SELECT id,revoked_at FROM push_subscriptions
    WHERE id=ANY($1::uuid[])`, [[subscriptionIds[7], subscriptionIds[8]]]);
  assert.ok(tokenStatus.rows.find((row) => row.id === subscriptionIds[7])?.revoked_at,
    'only the provider-rejected device is revoked');
  assert.equal(tokenStatus.rows.find((row) => row.id === subscriptionIds[8])?.revoked_at, null,
    'the valid sibling device remains active');
  assert.equal(deliveryRows.rows.some((row) => row.recipient_id === renewedUserId), false,
    'a reminder queued before renewal must not send for the old expiry');
  assert.equal(requests.length, 8, 'only eligible devices and reminders reach the push provider');
  assert.equal(requests[0].token, enabledToken);
  assert.equal(requests[0].data.sourceType, 'okey_vip_expiry');
  assert.equal(requests[0].data.mobilePath, '/okey');
  assert.equal(requests[0].data.webPath, '/okey?tab=scores');
  assert.equal(requests[1].token, retryToken);
  assert.equal(requests.filter((request) => request.token === blockedPrimaryToken).length, 1);
  assert.equal(requests.filter((request) => request.token === blockedSecondaryToken).length, 2);
  assert.equal(requests.filter((request) => request.token === expiredExpoToken).length, 1);
  assert.equal(requests.filter((request) => request.token === validAfterExpiredToken).length, 1);
  assert.equal(requests.filter((request) => request.token === switchedDeviceToken).length, 1,
    'the switched phone sends only the new account reminder, never the old account reminder');
  console.log('PASS concurrent Okey VIP scheduling, device permission recovery, stale-token isolation, account switching, and delivery deduplication.');
} finally {
  if (testReady) {
    const eventIds = await pool.query(`SELECT id FROM push_notification_events
      WHERE recipient_id=ANY($1::text[]) AND event_key LIKE 'okey-vip-expiry:%'`, [users]);
    const ids = eventIds.rows.map((row) => row.id);
    if (ids.length) {
      await pool.query('DELETE FROM push_notification_deliveries WHERE event_id=ANY($1::uuid[])', [ids]);
      await pool.query('DELETE FROM push_notification_events WHERE id=ANY($1::uuid[])', [ids]);
    }
    await pool.query('DELETE FROM push_subscriptions WHERE id=ANY($1::uuid[])', [subscriptionIds]);
    await pool.query('DELETE FROM push_notification_preferences WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM okey_vip_memberships WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
  }
  await pool.end();
}
