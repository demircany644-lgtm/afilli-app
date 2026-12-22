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

async function activeCount(userId) {
  const result = await pool.query(`SELECT count(*)::int AS count FROM push_subscriptions
    WHERE owner_id=$1 AND revoked_at IS NULL`, [userId]);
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

  const config = await api('/push/config', null);
  assert.ok(config.webPushPublicKey, 'A public VAPID key must be available to web clients.');
  assert.equal(Object.hasOwn(config, 'webPushPrivateKey'), false, 'The private VAPID key must never reach clients.');
  checks += 2;

  for (let index = 0; index < deviceIds.length; index++) {
    await api('/push/subscriptions', ownerToken, 'POST', {
      deviceId: deviceIds[index],
      deviceSecret: deviceSecrets[index],
      platform: 'web',
      endpoint: endpoints[index],
      keys,
    }, 204);
  }
  assert.equal(await activeCount(users[0]), 2, 'One account can register multiple devices.');
  checks++;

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

  await api(`/push/subscriptions/${deviceIds[0]}`, ownerToken, 'DELETE',
    { deviceSecret: `${randomUUID()}${randomUUID()}` }, 204);
  assert.equal(await activeCount(users[0]), 2, 'A wrong device proof cannot remove a subscription.');
  checks++;
  await api(`/push/subscriptions/${deviceIds[0]}`, ownerToken, 'DELETE',
    { deviceSecret: deviceSecrets[0] }, 204);
  assert.equal(await activeCount(users[0]), 1);
  await api(`/push/subscriptions/${deviceIds[1]}`, ownerToken, 'DELETE',
    { deviceSecret: deviceSecrets[1] }, 204);
  assert.equal(await activeCount(users[0]), 0);
  checks += 2;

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
  await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [users]).catch(() => {});
  await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [users]).catch(() => {});
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]).catch(() => {});
}
