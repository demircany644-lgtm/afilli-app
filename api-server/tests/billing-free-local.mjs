import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';

if (process.env.NODE_ENV === 'production') throw new Error('Development tests only');
const base = 'http://localhost:80/api';
const marker = randomUUID().replaceAll('-', '');
const password = `Free billing test ${randomUUID()}`;
const userId = `billing_${marker}`;
const adminId = `billing_admin_${marker}`;
const email = `billing-${marker}@example.com`;
const adminEmail = `billing-admin-${marker}@example.com`;
const ids = [userId, adminId];
let checks = 0;

async function api(path, token, body, expected = 200, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  assert.equal(response.status, expected, `${method} ${path}: ${response.status} ${data?.error ?? ''}`);
  checks++;
  return data;
}

async function seed(id, accountEmail, role, disabled = false) {
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, `Free${id.slice(-8)}`]);
  await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified,disabled)
    VALUES($1,$2,$3,$4,true,$5)`, [id, accountEmail, await hashPassword(password), role, disabled]);
  const login = await api('/auth/login', null, { email: accountEmail, password });
  return login;
}

try {
  assert.equal(process.env.AFILLI_BILLING_ENABLED, 'false');
  const user = await seed(userId, email, 'user');
  const admin = await seed(adminId, adminEmail, 'superadmin');

  const premiumConfig = await api('/premium/config', user.token);
  assert.equal(premiumConfig.billingEnabled, false);
  assert.equal(premiumConfig.configured, false);
  assert.deepEqual(premiumConfig.packages, []);
  assert.equal(premiumConfig.iosPublicKey, null);
  assert.equal(premiumConfig.androidPublicKey, null);

  const appealConfig = await api('/account-appeals/config', user.token);
  assert.equal(appealConfig.billingEnabled, false);
  assert.equal(appealConfig.configured, false);
  assert.deepEqual(appealConfig.packages, []);

  const preferences = await api('/premium/preferences', user.token, {
    profileFrame: 'classic',
    profileBackground: 'classic',
    chatEffect: 'none',
    storeDesign: 'classic',
    usernameColor: 'default',
    usernameEffect: 'none',
  }, 200, 'PUT');
  assert.equal(preferences.profileFrame, 'classic');
  assert.equal(preferences.usernameColor, 'default');
  const freeStyle = await api('/premium/preferences', user.token, {
    profileFrame: 'gold',
    profileBackground: 'wine',
    chatEffect: 'rose',
    storeDesign: 'night',
    usernameColor: 'gold',
    usernameEffect: 'rose',
  }, 200, 'PUT');
  assert.equal(freeStyle.profileFrame, 'gold');
  const profile = await api(`/profiles/${userId}`, user.token);
  assert.equal(profile.premium, false, 'Free access must not fabricate a paid Premium badge');
  assert.equal(profile.premiumNameColor, 'gold', 'Free appearance choices remain visible without a paid Premium badge');

  await api('/premium/applications', user.token, {
    packageIdentifier: 'unused',
    productIdentifier: 'unused',
    platform: 'android',
  }, 410);
  await api('/premium/feature-requests', user.token, {
    featureIds: ['username_color'],
    packageIdentifier: 'unused',
    productIdentifier: 'unused',
    platform: 'android',
  }, 503);
  await api('/premium/restore', user.token, {}, 503);
  await api('/premium/feature-entitlements/username_color', user.token, { enabled: false }, 503, 'PUT');
  await api('/account-appeals/verify', user.token, {
    productIdentifier: 'unused',
    packageIdentifier: 'unused',
    platform: 'android',
    transactionId: 'unused',
  }, 503);

  await pool.query('UPDATE afilli_auth_accounts SET disabled=true WHERE user_id=$1', [userId]);
  const blockedLogin = await api('/auth/login', null, { email, password });
  assert.equal(blockedLogin.user.accessMode, 'appeal');
  const appeal = await api('/account-appeals/free', blockedLogin.token, {}, 201);
  assert.equal(appeal.status, 'pending');
  assert.equal(appeal.paymentStatus, 'not_required');
  assert.equal(appeal.productIdentifier, null);
  assert.equal(appeal.transactionId, null);
  assert.equal(appeal.paymentVerifiedAt, null);
  await api('/account-appeals/free', blockedLogin.token, {}, 409);

  const queue = await api('/admin/account-appeals', admin.token);
  const queued = queue.items.find(item => item.id === appeal.id);
  assert.ok(queued);
  assert.equal(queued.paymentStatus, 'not_required');
  const approved = await api(`/admin/account-appeals/${appeal.id}/decision`, admin.token,
    { decision: 'approve', reason: 'Test: ücretsiz başvuru onayı' });
  assert.equal(approved.status, 'approved');
  assert.equal(approved.paymentStatus, 'not_required');
  const account = await pool.query('SELECT disabled FROM afilli_auth_accounts WHERE user_id=$1', [userId]);
  assert.equal(account.rows[0]?.disabled, false);

  console.log(`Free billing and appeal workflow passed (${checks} API checks).`);
} finally {
  await pool.query('DELETE FROM social_notifications WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])', [ids]);
  await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[]) OR target_id=ANY($1::text[])', [ids]);
  await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [ids]);
  await pool.query('DELETE FROM afilli_auth_codes WHERE user_id=ANY($1::text[])', [ids]);
  await pool.query('DELETE FROM account_appeals WHERE user_id=ANY($1::text[])', [ids]);
  await pool.query('DELETE FROM afilli_wallet_owned_items WHERE user_id=ANY($1::text[])', [ids]);
  await pool.query('DELETE FROM afilli_wallet_ledger WHERE user_id=ANY($1::text[])', [ids]);
  await pool.query('DELETE FROM afilli_wallets WHERE user_id=ANY($1::text[])', [ids]);
  await pool.query('DELETE FROM premium_style_preferences WHERE user_id=ANY($1::text[])', [ids]);
  await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [ids]);
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [ids]);
  await pool.end();
}
