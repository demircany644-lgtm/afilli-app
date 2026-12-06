import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { hasPremiumFeatureAccess } from '../src/lib/premium-features.ts';
import { premiumFeatureAvailabilitySql } from '../src/lib/premium-features.ts';

if (process.env.NODE_ENV === 'production') throw new Error('Development tests only');
const base = 'http://localhost:80/api';
const marker = randomUUID().replaceAll('-', '');
const password = `Coin Premium test ${randomUUID()}`;
const users = [];
let checks = 0;

async function request(path, token, body, expected) {
  const response = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  assert.equal(response.status, expected, `${path}: ${response.status} ${data?.error ?? ''}`);
  checks++;
  return { data, status: response.status };
}

async function seed(role, index, balance) {
  const id = `coinpass_${marker}_${index}`;
  const email = `coinpass-${marker}-${index}@example.com`;
  users.push(id);
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, `CoinPass${index}`]);
  await pool.query(
    'INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified) VALUES($1,$2,$3,$4,true)',
    [id, email, await hashPassword(password), role],
  );
  await pool.query('INSERT INTO afilli_wallets(user_id,balance) VALUES($1,$2)', [id, balance]);
  const login = await request('/auth/login', null, { email, password }, 200);
  return { id, email, token: login.data.token };
}

async function wallet(userId, token) {
  return (await request('/wallet/me?offset=0', token, undefined, 200)).data;
}

async function run() {
  const admin = await seed('admin', 0, 0);
  const buyer = await seed('user', 1, 1_400);
  const insufficient = await seed('user', 3, 699);
  const sameKey = await seed('user', 4, 1_400);
  const expiry = await seed('user', 5, 700);

  const unauthorized = await request('/admin/coin-premium-purchases', null, undefined, 401);
  assert.ok(unauthorized.data.error);
  const forbidden = await request('/admin/coin-premium-purchases', insufficient.token, undefined, 403);
  assert.ok(forbidden.data.error);

  const config = (await request('/premium/config', buyer.token, undefined, 200)).data;
  assert.equal(config.coinPassPrice, 700);
  assert.equal(config.coinPassDurationDays, 30);
  const initial = (await request('/premium/me', buyer.token, undefined, 200)).data;
  assert.equal(initial.coinPass.active, false);
  assert.deepEqual(initial.coinPass.purchases, []);

  const tooPoor = await request('/premium/coin-pass/purchase', insufficient.token,
    { idempotencyKey: `insufficient-${marker}` }, 409);
  assert.equal(tooPoor.data.code, 'INSUFFICIENT_AFFILLI');
  assert.equal((await wallet(insufficient.id, insufficient.token)).balance, 699);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM coin_premium_passes WHERE user_id=$1', [insufficient.id])).rows[0].n, 0);

  const firstKey = `pass-${marker}-buyer-1`;
  const first = (await request('/premium/coin-pass/purchase', buyer.token, { idempotencyKey: firstKey }, 200)).data;
  assert.equal(first.purchase.price, 700);
  assert.equal(first.purchase.status, 'active');
  assert.equal(first.balance, 700);
  assert.equal(first.replayed, false);
  const firstDuration = new Date(first.purchase.expiresAt).getTime() - new Date(first.purchase.startedAt).getTime();
  assert.ok(Math.abs(firstDuration - 30 * 24 * 60 * 60 * 1000) < 2_000);

  const firstLedgerId = (await pool.query(
    'SELECT wallet_ledger_id FROM coin_premium_passes WHERE id=$1', [first.purchase.id],
  )).rows[0].wallet_ledger_id;
  const beforeDuplicateLedger = (await pool.query(`SELECT
      (SELECT balance FROM afilli_wallets WHERE user_id=$1) AS balance,
      (SELECT count(*)::int FROM afilli_wallet_ledger WHERE user_id=$1) AS ledger_count,
      (SELECT count(*)::int FROM coin_premium_passes WHERE user_id=$1) AS pass_count`,
  [buyer.id])).rows[0];
  await assert.rejects(
    pool.query(`INSERT INTO coin_premium_passes
      (user_id,price,idempotency_key,wallet_ledger_id,started_at,expires_at)
      VALUES($1,700,$2,$3,clock_timestamp(),clock_timestamp()+interval '30 days')`,
    [buyer.id, `pass-${marker}-duplicate-ledger`, firstLedgerId]),
    (error) => error?.code === '23505' && error.constraint === 'coin_premium_passes_wallet_ledger_id_key',
    'PostgreSQL must reject a second pass linked to the same wallet ledger entry.',
  );
  const afterDuplicateLedger = (await pool.query(`SELECT
      (SELECT balance FROM afilli_wallets WHERE user_id=$1) AS balance,
      (SELECT count(*)::int FROM afilli_wallet_ledger WHERE user_id=$1) AS ledger_count,
      (SELECT count(*)::int FROM coin_premium_passes WHERE user_id=$1) AS pass_count`,
  [buyer.id])).rows[0];
  assert.deepEqual(afterDuplicateLedger, beforeDuplicateLedger,
    'A rejected duplicate pass must not change the wallet, ledger, or existing Premium Pass.');

  const replay = (await request('/premium/coin-pass/purchase', buyer.token, { idempotencyKey: firstKey }, 200)).data;
  assert.equal(replay.purchase.id, first.purchase.id);
  assert.equal(replay.replayed, true);
  assert.equal(replay.balance, 700);
  const afterFirst = await wallet(buyer.id, buyer.token);
  assert.equal(afterFirst.balance, 700);
  assert.equal(afterFirst.items[0].entryType, 'coin_premium_purchase');
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM afilli_wallet_ledger
    WHERE user_id=$1 AND entry_type='coin_premium_purchase'`, [buyer.id])).rows[0].n, 1);

  const accountAfterFirst = (await request('/premium/me', buyer.token, undefined, 200)).data;
  assert.equal(accountAfterFirst.coinPass.active, true);
  assert.equal(accountAfterFirst.coinPass.purchases.length, 1);
  assert.equal(accountAfterFirst.coinPass.purchases[0].id, first.purchase.id);
  const expectedSource = config.billingEnabled ? 'coin' : 'free';
  assert.equal(accountAfterFirst.source, expectedSource);
  const profile = (await request(`/profiles/${buyer.id}`, buyer.token, undefined, 200)).data;
  assert.equal(profile.premium, true);

  const second = (await request('/premium/coin-pass/purchase', buyer.token,
    { idempotencyKey: `pass-${marker}-buyer-2` }, 200)).data;
  assert.equal(second.balance, 0);
  assert.equal(second.purchase.status, 'active');
  assert.ok(new Date(second.purchase.startedAt).getTime() >= new Date(first.purchase.expiresAt).getTime() - 1_000);
  assert.equal((await wallet(buyer.id, buyer.token)).balance, 0);
  assert.equal((await request('/premium/me', buyer.token, undefined, 200)).data.coinPass.purchases.length, 2);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM premium_memberships WHERE user_id=$1', [buyer.id])).rows[0].n, 0,
    'Coin Pass must not write into RevenueCat membership records');

  const sameKeyValue = `pass-${marker}-same-key`;
  const sameKeyResults = await Promise.all([
    request('/premium/coin-pass/purchase', sameKey.token, { idempotencyKey: sameKeyValue }, 200),
    request('/premium/coin-pass/purchase', sameKey.token, { idempotencyKey: sameKeyValue }, 200),
  ]);
  assert.deepEqual(sameKeyResults.map((result) => result.data.replayed).sort(), [false, true]);
  assert.equal((await wallet(sameKey.id, sameKey.token)).balance, 700);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM coin_premium_passes WHERE user_id=$1', [sameKey.id])).rows[0].n, 1);

  const raceUser = await seed('user', 6, 700);
  const raceResults = await Promise.all([
    fetch(base + '/premium/coin-pass/purchase', { method: 'POST', headers: {
      'Content-Type': 'application/json', Authorization: `Bearer ${raceUser.token}`, 'X-Afilli-Client': 'native',
    }, body: JSON.stringify({ idempotencyKey: `pass-${marker}-lock-a` }) }),
    fetch(base + '/premium/coin-pass/purchase', { method: 'POST', headers: {
      'Content-Type': 'application/json', Authorization: `Bearer ${raceUser.token}`, 'X-Afilli-Client': 'native',
    }, body: JSON.stringify({ idempotencyKey: `pass-${marker}-lock-b` }) }),
  ]);
  const raceBodies = await Promise.all(raceResults.map(async (response) => ({
    status: response.status,
    data: await response.json(),
  })));
  checks += 2;
  assert.deepEqual(raceBodies.map((result) => result.status).sort(), [200, 409]);
  assert.equal((await wallet(raceUser.id, raceUser.token)).balance, 0);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM coin_premium_passes WHERE user_id=$1', [raceUser.id])).rows[0].n, 1);
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM afilli_wallet_ledger
    WHERE user_id=$1 AND entry_type='coin_premium_purchase'`, [raceUser.id])).rows[0].n, 1);

  const expiryPurchase = (await request('/premium/coin-pass/purchase', expiry.token,
    { idempotencyKey: `pass-${marker}-expiry` }, 200)).data;
  await pool.query(`UPDATE coin_premium_passes SET started_at=now()-interval '32 days',
    expires_at=now()-interval '2 days' WHERE id=$1`, [expiryPurchase.purchase.id]);
  const expiredAccount = (await request('/premium/me', expiry.token, undefined, 200)).data;
  assert.equal(expiredAccount.coinPass.active, false);
  assert.equal(expiredAccount.coinPass.purchases[0].status, 'expired');

  const previousBillingFlag = process.env.AFILLI_BILLING_ENABLED;
  process.env.AFILLI_BILLING_ENABLED = 'true';
  try {
    assert.equal(await hasPremiumFeatureAccess(buyer.id, 'profile_frame'), true);
    await pool.query(`INSERT INTO premium_style_preferences(user_id,profile_frame)
      VALUES($1,'gold') ON CONFLICT(user_id) DO UPDATE SET profile_frame='gold'`, [buyer.id]);
    const availability = premiumFeatureAvailabilitySql('$1', 'profile_frame');
    const selectedAccess = await pool.query(`SELECT ${availability} AS allowed
      FROM premium_style_preferences p WHERE p.user_id=$1`, [buyer.id]);
    assert.equal(selectedAccess.rows[0]?.allowed, true);
  } finally {
    if (previousBillingFlag === undefined) delete process.env.AFILLI_BILLING_ENABLED;
    else process.env.AFILLI_BILLING_ENABLED = previousBillingFlag;
  }

  const adminHistory = (await request('/admin/coin-premium-purchases?offset=0', admin.token, undefined, 200)).data;
  const listed = adminHistory.items.find((item) => item.id === first.purchase.id);
  assert.ok(listed);
  assert.equal(listed.userId, buyer.id);
  assert.equal(listed.nickname, 'CoinPass1');
  assert.equal(listed.price, 700);
  assert.equal(listed.ledgerId, (await pool.query(
    'SELECT wallet_ledger_id AS id FROM coin_premium_passes WHERE id=$1', [first.purchase.id],
  )).rows[0].id);
  assert.ok(listed.startedAt && listed.expiresAt && listed.status);

  console.log(`Coin Premium pass regression checks passed (${checks} HTTP checks plus concurrency, database, access-gate, and admin-history assertions).`);
}

try {
  await run();
} finally {
  if (users.length) {
    await pool.query('DELETE FROM social_notifications WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[]) OR target_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM afilli_auth_codes WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
  }
  await pool.end();
}
