import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { digest, sessionSecret } from '../src/lib/auth-crypto.ts';
import { register } from '../src/lib/accounts.ts';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Afilli wallet integration tests are restricted to the development database.');
}

const base = 'http://localhost:80/api';
const marker = randomUUID().replaceAll('-', '');
const password = `Wallet synthetic ${randomUUID()}`;
const userIds = [];
const testEmails = [];
const mainId = `wallet_${marker}_main`;
const otherId = `wallet_${marker}_other`;
const adminId = `wallet_${marker}_admin`;
const mainEmail = `wallet-main-${marker}@example.com`;
const otherEmail = `wallet-other-${marker}@example.com`;
const adminEmail = `wallet-admin-${marker}@example.com`;
let checks = 0;

async function createTestSession(userId) {
  const token = sessionSecret();
  await pool.query(`INSERT INTO afilli_auth_sessions(token_hash,user_id,expires_at)
    VALUES($1,$2,now()+interval '1 hour')`, [digest(token), userId]);
  return token;
}

async function api(path, token, body, expected = 200, method = body === undefined ? 'GET' : 'POST', extra = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  assert.equal(response.status, expected, `${method} ${path}: ${response.status} ${data?.error ?? ''}`);
  checks++;
  return data;
}

async function seed(id, email, nickname, role = 'user') {
  userIds.push(id);
  testEmails.push(email);
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, nickname]);
  await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,role,email_verified)
    VALUES($1,$2,$3,true)`, [id, email, role]);
  return { id, email, token: await createTestSession(id) };
}

try {
  const admin = await seed(adminId, adminEmail, `WalletAdmin${marker.slice(0, 4)}`, 'admin');
  const main = await seed(mainId, mainEmail, `WalletMain${marker.slice(0, 4)}`);
  const other = await seed(otherId, otherEmail, `WalletOther${marker.slice(0, 4)}`);

  // A genuinely registered account receives its wallet inside the registration transaction.
  const registeredEmail = `wallet-new-${marker}@example.com`;
  testEmails.push(registeredEmail);
  const registered = await register(registeredEmail, `WalletNew${marker.slice(0, 6)}`, password);
  userIds.push(registered.id);
  assert.equal((await pool.query('SELECT balance FROM afilli_wallets WHERE user_id=$1', [registered.id])).rows[0]?.balance, 0);

  await api('/wallet/me', null, undefined, 401);
  const catalog = await api('/wallet/catalog', main.token);
  const prices = new Map(catalog.items.map((item) => [item.id, item.price]));
  assert.equal(prices.get('writer_badge_writer'), 100);
  assert.equal(prices.get('writer_badge_master'), 300);
  assert.equal(prices.get('writer_badge_popular'), 500);
  assert.equal(prices.get('profile_frame_classic'), 0);
  assert.equal(prices.get('profile_frame_gold'), 1);
  assert.equal(prices.get('profile_frame_rose'), 5);
  assert.equal(prices.get('profile_frame_midnight'), 10);
  assert.equal(prices.get('profile_background_classic'), 0);
  assert.equal(prices.get('profile_background_linen'), 5);
  assert.equal(prices.get('profile_background_wine'), 10);
  assert.equal(prices.get('profile_background_starlight'), 15);
  assert.equal(prices.get('chat_effect_none'), 0);
  assert.equal(prices.get('chat_effect_gold'), 5);
  assert.equal(prices.get('chat_effect_rose'), 10);
  assert.equal(prices.get('chat_effect_violet'), 15);
  assert.equal(prices.get('store_design_classic'), 0);
  assert.equal(prices.get('store_design_gold'), 5);
  assert.equal(prices.get('store_design_wine'), 10);
  assert.equal(prices.get('store_design_midnight'), 15);
  assert.equal(prices.get('username_color_default'), 0);
  assert.equal(prices.get('username_color_gold'), 5);
  assert.equal(prices.get('username_color_wine'), 5);
  assert.equal(prices.get('username_color_rose'), 10);
  assert.equal(prices.get('username_color_violet'), 15);
  assert.equal(prices.get('username_effect_none'), 0);
  assert.equal(prices.get('username_effect_gold'), 5);
  assert.equal(prices.get('username_effect_rose'), 10);
  assert.equal(prices.get('username_effect_violet'), 15);

  // Existing accounts get one wallet lazily; no existing account/content data is rewritten.
  assert.equal((await pool.query('SELECT 1 FROM afilli_wallets WHERE user_id=$1', [mainId])).rowCount, 0);
  const firstWallet = await api('/wallet/me?offset=0', main.token);
  assert.equal(firstWallet.balance, 0);
  assert.deepEqual(firstWallet.ownedItems, []);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM afilli_wallets WHERE user_id=$1', [mainId])).rows[0].n, 1);
  const otherWallet = await api('/wallet/me', other.token);
  assert.equal(otherWallet.balance, 0);

  // A separate login for the same account starts with its own stale wallet snapshot.
  const secondMainSession = await createTestSession(main.id);
  const secondDeviceBeforeClaim = await api('/wallet/me', secondMainSession);
  assert.equal(secondDeviceBeforeClaim.balance, 0);
  assert.equal(secondDeviceBeforeClaim.dailyRewardClaimed, false);

  // Concurrent claims on real PostgreSQL yield exactly one daily Afilli.
  const claims = await Promise.all(Array.from({ length: 16 }, (_, index) => index === 0
    ? api('/wallet/daily-reward', main.token, { clientDate: '2099-12-31' }, 200, 'POST')
    : api('/wallet/daily-reward', main.token, undefined, 200, 'POST')));
  assert.equal(claims.reduce((sum, result) => sum + result.awarded, 0), 1);
  assert.ok(claims.every((result) => result.claimedToday));
  const claimedWallet = await api('/wallet/me', main.token);
  assert.equal(claimedWallet.balance, 1);
  assert.equal(claimedWallet.dailyRewardClaimed, true);
  assert.equal((await pool.query(`SELECT to_char(local_day,'YYYY-MM-DD') AS day FROM afilli_wallet_ledger
    WHERE user_id=$1 AND entry_type='daily_reward'`, [mainId])).rows[0].day, claimedWallet.dailyRewardDay.slice(0, 10));
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM afilli_wallet_ledger
    WHERE user_id=$1 AND entry_type='daily_reward' AND local_day=(clock_timestamp() AT TIME ZONE 'Europe/Istanbul')::date`, [mainId])).rows[0].n, 1);
  const secondDeviceRefreshed = await api('/wallet/me', secondMainSession);
  assert.equal(secondDeviceRefreshed.balance, 1);
  assert.equal(secondDeviceRefreshed.dailyRewardClaimed, true);
  const secondDeviceRepeatedClaim = await api('/wallet/daily-reward', secondMainSession, undefined, 200, 'POST');
  assert.equal(secondDeviceRepeatedClaim.awarded, 0);
  assert.equal(secondDeviceRepeatedClaim.balance, 1);
  const repeatedClaim = await api('/wallet/daily-reward', main.token, undefined, 200, 'POST');
  assert.equal(repeatedClaim.awarded, 0);
  assert.equal(repeatedClaim.balance, 1);
  assert.equal((await api('/wallet/me', other.token)).balance, 0);
  await api('/wallet/me', main.token, undefined, 401, 'GET', { 'X-Afilli-Actor': otherId });

  // A transaction arriving while the user is on an older page is discoverable from the newest page.
  for (let index = 0; index < 26; index += 1) {
    await api(`/admin/wallets/${otherId}/adjust`, admin.token, {
      amount: 1,
      reason: 'Sayfalama testi başlangıç işlemi',
      idempotencyKey: randomUUID(),
    });
  }
  const olderPageBeforeTransaction = await api('/wallet/me?offset=25', other.token);
  assert.equal(olderPageBeforeTransaction.total, 26);
  assert.equal(olderPageBeforeTransaction.items.length, 1);
  const incomingReason = 'Eski geçmiş açıkken yeni işlem testi';
  await api(`/admin/wallets/${otherId}/adjust`, admin.token, {
    amount: 1,
    reason: incomingReason,
    idempotencyKey: randomUUID(),
  });
  const olderPageAfterTransaction = await api('/wallet/me?offset=25', other.token);
  assert.equal(olderPageAfterTransaction.total, 27);
  assert.ok(!olderPageAfterTransaction.items.some((entry) => entry.reason === incomingReason));
  const newestPageAfterTransaction = await api('/wallet/me?offset=0', other.token);
  assert.equal(newestPageAfterTransaction.items[0].reason, incomingReason);

  await api('/wallet/purchase', other.token, { itemId: 'writer_badge_writer', idempotencyKey: randomUUID() }, 409);
  await api('/admin/wallets', other.token, undefined, 403);
  await api(`/admin/wallets/${mainId}/ledger`, other.token, undefined, 403);
  await api(`/admin/wallets/${mainId}/adjust`, other.token, { amount: 100, reason: 'Yetkisiz test', idempotencyKey: randomUUID() }, 403);

  // Administrative credits are reasoned, audited, and idempotent; debits cannot underflow.
  const creditKey = randomUUID();
  const creditInput = { amount: 1000, reason: 'Sentetik cüzdan testi için kredi', idempotencyKey: creditKey };
  const credited = await api(`/admin/wallets/${mainId}/adjust`, admin.token, creditInput);
  assert.equal(credited.balance, 1001);
  assert.equal(credited.amount, 1000);
  assert.equal((await api(`/admin/wallets/${mainId}/adjust`, admin.token, creditInput)).replayed, true);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM afilli_wallet_ledger WHERE user_id=$1 AND idempotency_key=$2', [mainId, creditKey])).rows[0].n, 1);
  const debitKey = randomUUID();
  const debited = await api(`/admin/wallets/${mainId}/adjust`, admin.token, {
    amount: -10, reason: 'Sentetik düşüş denetimi', idempotencyKey: debitKey,
  });
  assert.equal(debited.balance, 991);
  await api(`/admin/wallets/${mainId}/adjust`, admin.token, {
    amount: -1000, reason: 'Yetersiz bakiye testi', idempotencyKey: randomUUID(),
  }, 409);
  await api(`/admin/wallets/${mainId}/adjust`, admin.token, {
    amount: 0, reason: 'Sıfır geçersiz', idempotencyKey: randomUUID(),
  }, 400);
  await api(`/admin/wallets/${mainId}/adjust`, admin.token, {
    amount: 1, reason: '  ', idempotencyKey: randomUUID(),
  }, 400);

  // The product owner prices control the debit. Replay does not charge or grant again.
  const writerKey = randomUUID();
  const parallelWriters = await Promise.all([
    api('/wallet/purchase', main.token, { itemId: 'writer_badge_writer', idempotencyKey: writerKey }),
    api('/wallet/purchase', main.token, { itemId: 'writer_badge_writer', idempotencyKey: writerKey }),
  ]);
  const writer = parallelWriters.find((result) => !result.replayed) ?? parallelWriters[0];
  assert.equal(parallelWriters.filter((result) => result.replayed).length, 1);
  assert.equal(writer.price, 100);
  assert.equal(writer.balance, 891);
  const concurrentWriterState = await pool.query(`SELECT
      (SELECT count(*)::int FROM afilli_wallet_ledger
        WHERE user_id=$1 AND entry_type='purchase' AND item_id='writer_badge_writer' AND idempotency_key=$2) AS ledger_count,
      (SELECT count(*)::int FROM afilli_wallet_owned_items
        WHERE user_id=$1 AND item_id='writer_badge_writer') AS ownership_count,
      (SELECT count(*)::int FROM afilli_wallet_owned_items o
        JOIN afilli_wallet_ledger l ON l.id=o.source_ledger_id
        WHERE o.user_id=$1 AND o.item_id='writer_badge_writer' AND l.idempotency_key=$2) AS linked_count`,
  [mainId, writerKey]);
  assert.deepEqual(concurrentWriterState.rows[0], {
    ledger_count: 1,
    ownership_count: 1,
    linked_count: 1,
  }, 'Concurrent API retries must leave one charge ledger and one linked ownership record.');
  await api('/wallet/purchase', main.token, { itemId: 'writer_badge_master', idempotencyKey: randomUUID() });
  await api('/wallet/purchase', main.token, { itemId: 'writer_badge_popular', idempotencyKey: randomUUID() });
  const afterBadges = await api('/wallet/me', main.token);
  assert.equal(afterBadges.balance, 91);
  const replayedWriter = await api('/wallet/purchase', main.token, { itemId: 'writer_badge_writer', idempotencyKey: writerKey });
  assert.equal(replayedWriter.replayed, true);
  assert.equal(replayedWriter.balance, 91);
  await api('/wallet/purchase', main.token, { itemId: 'writer_badge_writer', idempotencyKey: randomUUID() }, 409);
  await api('/wallet/purchase', main.token, { itemId: 'writer_badge_master', idempotencyKey: writerKey }, 409);
  assert.equal((await api('/wallet/me', main.token)).balance, 91);

  const frameKey = randomUUID();
  const remoteFramePurchase = await api('/wallet/purchase', secondMainSession, { itemId: 'profile_frame_gold', idempotencyKey: frameKey });
  assert.equal(remoteFramePurchase.balance, 90);
  const firstDeviceAfterRemotePurchase = await api('/wallet/me', main.token);
  assert.equal(firstDeviceAfterRemotePurchase.balance, 90);
  assert.ok(firstDeviceAfterRemotePurchase.ownedItems.includes('profile_frame_gold'),
    'A second device purchase must appear in the first device wallet snapshot.');
  const linenKey = randomUUID();
  await api('/wallet/purchase', main.token, { itemId: 'profile_background_linen', idempotencyKey: linenKey });
  const changedPreferences = await api('/premium/preferences', main.token, {
    profileFrame: 'gold',
    profileBackground: 'linen',
    chatEffect: 'none',
    storeDesign: 'classic',
    usernameColor: 'default',
    usernameEffect: 'none',
  }, 200, 'PUT');
  assert.equal(changedPreferences.profileFrame, 'gold');
  assert.equal(changedPreferences.profileBackground, 'linen');
  await api('/premium/preferences', main.token, {
    profileFrame: 'gold',
    profileBackground: 'starlight',
    chatEffect: 'none',
    storeDesign: 'classic',
    usernameColor: 'default',
    usernameEffect: 'none',
  }, 403, 'PUT');

  const ownProfile = await api('/my-profile', main.token);
  assert.equal(ownProfile.premium, false, 'Coin purchases must not fabricate a paid Premium membership.');
  assert.equal(ownProfile.premiumPreferences.profileFrame, 'gold');
  assert.equal(ownProfile.premiumPreferences.profileBackground, 'linen');
  assert.deepEqual(new Set(ownProfile.purchasedWriterBadges), new Set(['writer', 'master', 'popular']));
  assert.deepEqual(ownProfile.writerBadges, [], 'Purchased writer badges remain separate from automatic achievements.');
  const publicProfile = await api(`/profiles/${mainId}`, other.token);
  assert.deepEqual(new Set(publicProfile.purchasedWriterBadges), new Set(['writer', 'master', 'popular']));
  const walletAfterPurchase = await api('/wallet/me', main.token);
  assert.ok(walletAfterPurchase.ownedItems.includes('writer_badge_writer'));
  assert.ok(walletAfterPurchase.ownedItems.includes('profile_frame_gold'));
  assert.equal(walletAfterPurchase.balance, 85);

  // The admin's search and detail view expose synthetic data; each manual write has one audit event.
  const adminList = await api(`/admin/wallets?q=${marker}`, admin.token);
  assert.ok(adminList.items.some((item) => item.id === mainId && item.balance === 85));
  const adminLedger = await api(`/admin/wallets/${mainId}/ledger`, admin.token);
  assert.equal(adminLedger.user.balance, 85);
  assert.ok(adminLedger.ownedItems.includes('writer_badge_popular'));
  assert.ok(adminLedger.items.some((item) => item.entryType === 'daily_reward'));
  assert.ok(adminLedger.items.some((item) => item.entryType === 'admin_credit' && item.reason === creditInput.reason));
  assert.ok(adminLedger.items.some((item) => item.entryType === 'admin_debit' && item.reason === 'Sentetik düşüş denetimi'));
  const audit = await pool.query(`SELECT count(*)::int AS n FROM admin_audit
    WHERE actor_id=$1 AND target_id=$2 AND action='wallet.credit'`, [adminId, mainId]);
  assert.equal(audit.rows[0].n, 1);

  console.log(`PASS ${checks} real-PostgreSQL API checks plus assertions: registration/lazy wallets, Turkey-day reward concurrency, ownership isolation, idempotency, prices, durable badges/styles, insufficient funds, administrator permissions, audit, and history. Synthetic fixtures only.`);
} finally {
  // Cleanup is constrained to the unique synthetic test accounts and their dependent wallet rows.
  const registeredAccounts = (await pool.query('SELECT user_id FROM afilli_auth_accounts WHERE email=ANY($1::text[])', [testEmails])).rows.map((row) => row.user_id);
  const cleanupIds = [...new Set([...userIds, ...registeredAccounts])];
  if (cleanupIds.length) {
    await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[]) OR target_id=ANY($1::text[])', [cleanupIds]);
    await pool.query('DELETE FROM afilli_wallet_owned_items WHERE user_id=ANY($1::text[])', [cleanupIds]);
    await pool.query('DELETE FROM afilli_wallet_ledger WHERE user_id=ANY($1::text[])', [cleanupIds]);
    await pool.query('DELETE FROM afilli_wallets WHERE user_id=ANY($1::text[])', [cleanupIds]);
    await pool.query('DELETE FROM premium_style_preferences WHERE user_id=ANY($1::text[])', [cleanupIds]);
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [cleanupIds]);
    await pool.query('DELETE FROM afilli_auth_codes WHERE user_id=ANY($1::text[])', [cleanupIds]);
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [cleanupIds]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [cleanupIds]);
  }
  await pool.end();
}
