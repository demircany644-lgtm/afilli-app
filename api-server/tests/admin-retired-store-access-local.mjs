import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';

if (process.env.NODE_ENV === 'production') throw new Error('Development tests only');
const base = 'http://localhost:80/api';
const marker = randomUUID().replaceAll('-', '');
const password = `Retired store access ${randomUUID()}`;
const users = [];
const applicationIds = [];
const paymentRequestIds = [];
let checks = 0;

async function api(path, token, expected = 200) {
  const response = await fetch(base + path, {
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  assert.equal(response.status, expected, `GET ${path}: ${response.status} ${data?.error ?? ''}`);
  checks++;
  return { data, headers: response.headers };
}

async function login(role, suffix) {
  const id = `retired_${marker}_${suffix}`;
  const email = `retired-${marker}-${suffix}@example.com`;
  users.push(id);
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, `Retired${suffix}`]);
  await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified)
    VALUES($1,$2,$3,$4,true)`, [id, email, await hashPassword(password), role]);
  const response = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Afilli-Client': 'native' },
    body: JSON.stringify({ email, password }),
  });
  const data = await response.json();
  assert.equal(response.status, 200, data?.error ?? 'synthetic login failed');
  checks++;
  return { id, email, token: data.token };
}

try {
  const admin = await login('admin', 'admin');
  const regular = await login('user', 'user');
  const retiredUser = await login('user', 'store');
  const webIbanUser = await login('user', 'iban');

  const revokedApplicationId = randomUUID();
  applicationIds.push(revokedApplicationId);
  const storeProductId = `retired-product-${marker}`;
  const storeProductIdentifier = `retired.sku.${marker}`;
  const storeTransactionId = `retired-transaction-${marker}`;
  const storeOriginalTransactionId = `retired-original-${marker}`;
  const lastStoreEventId = `retired-event-${marker}`;
  const recordedAt = new Date('2099-01-02T03:04:05.000Z');
  await pool.query(`INSERT INTO premium_applications
    (id,user_id,package_id,package_identifier,product_id,product_identifier,plan_name,status)
    VALUES($1,$2,'old-package','$rc_monthly',$3,$4,'Retired store Premium','expired')`,
  [revokedApplicationId, retiredUser.id, storeProductId, storeProductIdentifier]);
  await pool.query(`INSERT INTO premium_memberships
    (user_id,application_id,source,status,product_id,product_identifier,expires_at,
      store_transaction_id,store_original_transaction_id,last_store_event_id,last_store_event_at,revoked_at)
    VALUES($1,$2,'paid','revoked',$3,$4,$5,$6,$7,$8,$5,$5)`,
  [retiredUser.id, revokedApplicationId, storeProductId, storeProductIdentifier, recordedAt,
    storeTransactionId, storeOriginalTransactionId, lastStoreEventId]);

  const webApplicationId = randomUUID();
  applicationIds.push(webApplicationId);
  await pool.query(`INSERT INTO premium_applications(id,user_id,plan_name,status,decision,decided_at)
    VALUES($1,$2,'Web IBAN Premium','active','paid',$3)`, [webApplicationId, webIbanUser.id, recordedAt]);
  await pool.query(`INSERT INTO premium_memberships(user_id,application_id,source,status,expires_at,verified_at)
    VALUES($1,$2,'paid','active',$3,$4)`,
  [webIbanUser.id, webApplicationId, new Date('2099-02-01T00:00:00.000Z'), recordedAt]);

  const paymentRequestId = randomUUID();
  paymentRequestIds.push(paymentRequestId);
  await pool.query(`INSERT INTO community_chat_payment_requests
    (id,user_id,client_id,purpose,profile_product_key,plan_name,amount_try,amount_kurus,duration_days,
      bank_name,iban,payee_name,payment_description,status,reference_code,decided_at,result_id)
    VALUES($1,$2,$3,'profile_product','afilli_premium','Web IBAN Premium',100,10000,30,
      'Synthetic Bank','TR000000000000000000000000','Afilli Test','Synthetic test payment',
      'approved',$4,$5,$6)`,
  [paymentRequestId, webIbanUser.id, randomUUID(), `RETIRED-${marker.slice(0, 12)}`,
    recordedAt, webApplicationId]);

  const historyBefore = (await pool.query(`SELECT status,amount_try,result_id,receipt_sha256
    FROM community_chat_payment_requests WHERE id=$1`, [paymentRequestId])).rows[0];

  await api('/admin/retired-store-access', null, 401);
  await api('/admin/retired-store-access', regular.token, 403);
  const { data: userPremium } = await api('/premium/me', retiredUser.token);
  assert.equal(JSON.stringify(userPremium).includes(storeTransactionId), false,
    'regular user Premium data must not expose store transaction identifiers');
  checks++;

  const { data: report, headers } = await api('/admin/retired-store-access?offset=0', admin.token);
  assert.equal(headers.get('cache-control'), 'private, no-store');
  assert.ok(report.affectedAccountCount >= 1);
  assert.ok(report.webIbanGrantAccountCount >= 1);
  const storeRecord = report.items.find((item) => item.userId === retiredUser.id);
  assert.equal(storeRecord?.accessType, 'store_revoked');
  assert.equal(storeRecord?.status, 'revoked');
  assert.equal(storeRecord?.storeTransactionId, storeTransactionId);
  assert.equal(storeRecord?.storeOriginalTransactionId, storeOriginalTransactionId);
  assert.equal(storeRecord?.lastStoreEventId, lastStoreEventId);
  const webIbanRecord = report.items.find((item) => item.userId === webIbanUser.id);
  assert.equal(webIbanRecord?.accessType, 'web_iban');
  assert.equal(webIbanRecord?.status, 'approved');
  assert.equal(webIbanRecord?.storeTransactionId, null);
  assert.equal(webIbanRecord?.storeOriginalTransactionId, null);
  checks += 12;

  const historyAfter = (await pool.query(`SELECT status,amount_try,result_id,receipt_sha256
    FROM community_chat_payment_requests WHERE id=$1`, [paymentRequestId])).rows[0];
  assert.deepEqual(historyAfter, historyBefore,
    'reading the retirement report must not change the existing Web IBAN payment history');
  checks++;

  console.log(`PASS ${checks} retired-store access checks: admin privacy, transaction history, Web IBAN distinction, and unchanged payment records.`);
} finally {
  await pool.query('DELETE FROM community_chat_payment_requests WHERE id=ANY($1::uuid[])', [paymentRequestIds]);
  await pool.query('DELETE FROM social_notifications WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM premium_applications WHERE id=ANY($1::uuid[])', [applicationIds]);
  await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM afilli_auth_codes WHERE user_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
  await pool.end();
}
