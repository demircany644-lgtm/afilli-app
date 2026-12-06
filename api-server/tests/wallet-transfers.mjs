import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { audit } from '../src/lib/admin.ts';
import { correctWalletTransferInTransaction, transferWalletInTransaction } from '../src/lib/wallet-transfers.ts';
import { digest, sessionSecret } from '../src/lib/auth-crypto.ts';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Synthetic wallet-transfer integration tests are restricted to the development database.');
}

const tag = randomUUID().replaceAll('-', '');
const base = 'http://localhost:80/api';
const streamBase = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;
const totalRecipientKeys = Array.from({ length: 11 }, (_, index) => `totalrecipient${index}`);
const fixtures = [
  { key: 'admin', role: 'admin', handle: `wtadmin_${tag.slice(0, 8)}` },
  { key: 'operator', role: 'operator', handle: `woperator_${tag.slice(0, 8)}` },
  { key: 'sender', role: 'user', handle: `wtsender_${tag.slice(0, 8)}` },
  { key: 'recipient', role: 'user', handle: `wtreceiver_${tag.slice(0, 8)}` },
  { key: 'stranger', role: 'user', handle: `wtstranger_${tag.slice(0, 8)}` },
  { key: 'overflow', role: 'user', handle: `wtoverflow_${tag.slice(0, 8)}` },
  { key: 'ratesender', role: 'user', handle: `wtrate_sender_${tag.slice(0, 8)}` },
  { key: 'raterecipient', role: 'user', handle: `wtrate_recipient_${tag.slice(0, 8)}` },
  { key: 'totalsender', role: 'user', handle: `wttotal_sender_${tag.slice(0, 8)}` },
  ...totalRecipientKeys.map((key, index) => ({
    key, role: 'user', handle: `wttotalr${index}_${tag.slice(0, 8)}`,
  })),
].map((entry) => ({
  ...entry,
  id: `af_wt_${tag}_${entry.key}`,
  email: `wallet-transfer-${entry.key}-${tag}@example.com`,
  nickname: `Synthetic${entry.key}${tag.slice(0, 5)}`,
}));
const byKey = Object.fromEntries(fixtures.map((fixture) => [fixture.key, fixture]));
const streams = [];
let checks = 0;

async function request(path, token, body, method = body === undefined ? 'GET' : 'POST', headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : null };
}

async function api(path, token, body, expected = 200, method = body === undefined ? 'GET' : 'POST', headers = {}) {
  const result = await request(path, token, body, method, headers);
  assert.equal(result.status, expected, `${method} ${path}: ${result.status} ${result.data?.error ?? ''}`);
  checks += 1;
  return result.data;
}

async function seed(fixture) {
  await pool.query('INSERT INTO community_users(id,nickname,handle) VALUES($1,$2,$3)',
    [fixture.id, fixture.nickname, fixture.handle]);
  await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified)
    VALUES($1,$2,NULL,$3,true)`, [fixture.id, fixture.email, fixture.role]);
  // Match the bearer session shape consumed by auth middleware without
  // consuming login-rate quota on repeated synthetic suite runs.
  const token = sessionSecret();
  await pool.query(`INSERT INTO afilli_auth_sessions(token_hash,user_id,access_mode,expires_at)
    VALUES($1,$2,'normal',now()+interval '1 hour')`, [digest(token), fixture.id]);
  return { token };
}

async function stream(token) {
  const controller = new AbortController();
  const events = [];
  const response = await fetch(streamBase + '/message-events', {
    signal: controller.signal,
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const task = (async () => {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
        let end;
        while ((end = text.indexOf('\n\n')) >= 0) {
          const frame = text.slice(0, end);
          text = text.slice(end + 2);
          for (const line of frame.split('\n')) {
            if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)));
          }
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    }
  })();
  const result = { events, close: async () => { controller.abort(); await task; } };
  streams.push(result);
  await until(() => events.some((event) => event.kind === 'ready'));
  return result;
}

async function until(predicate, timeoutMs = 7000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Afilli wallet event did not arrive through the development proxy.');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function transferInput(recipientId, amount, expectedBalance, idempotencyKey = randomUUID()) {
  return { recipientId, amount, expectedBalance, idempotencyKey };
}

async function walletBalance(userId, token) {
  return (await api('/wallet/me?offset=0', token)).balance;
}

async function walletPairSnapshot(senderId, recipientId) {
  return (await pool.query(`SELECT
      (SELECT balance FROM afilli_wallets WHERE user_id=$1) AS sender_balance,
      (SELECT balance FROM afilli_wallets WHERE user_id=$2) AS recipient_balance,
      (SELECT count(*)::int FROM afilli_wallet_ledger WHERE user_id=ANY($3::text[])) AS ledger_count,
      (SELECT count(*)::int FROM afilli_wallet_transfers WHERE sender_id=$1) AS transfer_count,
      (SELECT count(*)::int FROM social_notifications WHERE recipient_id=ANY($3::text[])
        AND kind IN ('wallet_transfer','wallet_transfer_correction')) AS notice_count`,
  [senderId, recipientId, [senderId, recipientId]])).rows[0];
}

try {
  const sessions = {};
  for (const fixture of fixtures) sessions[fixture.key] = await seed(fixture);
  const { admin, operator, sender, recipient, stranger, overflow, ratesender, raterecipient } = sessions;

  for (const key of ['sender', 'recipient', 'stranger', 'overflow', 'ratesender', 'raterecipient']) {
    await api('/wallet/me?offset=0', sessions[key].token);
  }
  await api(`/admin/wallets/${byKey.sender.id}/adjust`, admin.token,
    { amount: 500, reason: 'Sentetik transfer başlangıç bakiyesi', idempotencyKey: randomUUID() });
  await api(`/admin/wallets/${byKey.recipient.id}/adjust`, admin.token,
    { amount: 20, reason: 'Sentetik alıcı bakiyesi', idempotencyKey: randomUUID() });
  await api(`/admin/wallets/${byKey.ratesender.id}/adjust`, admin.token,
    { amount: 100, reason: 'Sentetik hız sınırı başlangıç bakiyesi', idempotencyKey: randomUUID() });
  await api(`/admin/wallets/${byKey.totalsender.id}/adjust`, admin.token,
    { amount: 11, reason: 'Sentetik toplam hız sınırı bakiyesi', idempotencyKey: randomUUID() });

  await api('/wallet/transfers/recipient', null, { username: byKey.recipient.handle }, 401);
  await api('/wallet/transfers/recipient', sender.token, { username: byKey.recipient.handle.toUpperCase() });
  const resolved = await api('/wallet/transfers/recipient', sender.token, { username: `@${byKey.recipient.handle}` });
  assert.equal(resolved.id, byKey.recipient.id);
  assert.equal(resolved.username, byKey.recipient.handle);
  assert.equal(resolved.avatar, null);
  await api('/wallet/transfers/recipient', sender.token, { username: byKey.sender.handle }, 400);
  await api('/wallet/transfers/recipient', sender.token, { username: `missing_${tag.slice(0, 7)}` }, 404);
  await api('/wallet/transfers/recipient', sender.token, { username: 'a!' }, 400);
  await api(`/wallet/transfers/allowance?recipientId=${encodeURIComponent(byKey.recipient.id)}`, null, undefined, 401);
  const initialAllowance = await api(
    `/wallet/transfers/allowance?recipientId=${encodeURIComponent(byKey.recipient.id)}`, sender.token,
  );
  assert.deepEqual(initialAllowance, {
    senderId: byKey.sender.id, recipientId: byKey.recipient.id, limit: 5, remaining: 5, nextSlotOpensAt: null,
    totalLimit: 10, totalRemaining: 10, totalNextSlotOpensAt: null,
  });
  await api(`/wallet/transfers/allowance?recipientId=${encodeURIComponent(byKey.sender.id)}`, sender.token, undefined, 400);
  await api(`/wallet/transfers/allowance?recipientId=missing_${tag.slice(0, 7)}`, sender.token, undefined, 404);
  await api(`/admin/wallet-transfers?offset=0`, sender.token, undefined, 403);

  await api('/wallet/transfers', sender.token, { ...transferInput(byKey.recipient.id, 1, 500), recipientId: '' }, 400);
  await api('/wallet/transfers', sender.token, transferInput(byKey.recipient.id, 0, 500), 400);
  await api('/wallet/transfers', sender.token, transferInput(byKey.recipient.id, 1.5, 500), 400);
  const missingBalance = transferInput(byKey.recipient.id, 10, 500);
  delete missingBalance.expectedBalance;
  await api('/wallet/transfers', sender.token, missingBalance, 400);
  await api('/wallet/transfers', sender.token, transferInput(byKey.recipient.id, 501, 500), 409);
  await api('/wallet/transfers', sender.token, {
    recipientId: byKey.sender.id, amount: 1, expectedBalance: 500, idempotencyKey: randomUUID(),
  }, 400);
  await api('/wallet/transfers', sender.token, transferInput(byKey.recipient.id, 1, 500), 401, 'POST', { 'X-Afilli-Actor': byKey.recipient.id });
  assert.equal(await walletBalance(byKey.sender.id, sender.token), 500);
  assert.equal(await walletBalance(byKey.recipient.id, recipient.token), 20);

  const [senderStream, recipientStream, strangerStream] = await Promise.all([
    stream(sender.token), stream(recipient.token), stream(stranger.token),
  ]);
  const firstInput = transferInput(byKey.recipient.id, 25, 500);
  const first = await api('/wallet/transfers', sender.token, firstInput, 201);
  assert.equal(first.amount, 25);
  assert.equal(first.balance, 475);
  assert.equal(first.recipientUsername, byKey.recipient.handle);
  assert.equal(first.replayed, false);
  await until(() => senderStream.events.some((event) => event.kind === 'wallet'));
  await until(() => recipientStream.events.some((event) => event.kind === 'wallet'));
  assert.deepEqual(senderStream.events.filter((event) => event.kind === 'wallet'), [{ kind: 'wallet' }]);
  assert.deepEqual(recipientStream.events.filter((event) => event.kind === 'wallet'), [{ kind: 'wallet' }]);
  assert.equal(strangerStream.events.filter((event) => event.kind === 'wallet').length, 0);
  assert.equal(JSON.stringify(senderStream.events.filter((event) => event.kind === 'wallet')).includes('25'), false);
  assert.equal(await walletBalance(byKey.sender.id, sender.token), 475);
  assert.equal(await walletBalance(byKey.recipient.id, recipient.token), 45);
  const afterFirstAllowance = await api(
    `/wallet/transfers/allowance?recipientId=${encodeURIComponent(byKey.recipient.id)}`, sender.token,
  );
  assert.equal(afterFirstAllowance.remaining, 4);
  assert.equal(afterFirstAllowance.senderId, byKey.sender.id);

  const transferId = first.transferId;
  const linked = await pool.query(`SELECT t.amount,t.sender_id,t.recipient_id,
      sender.entry_type AS sender_type,sender.delta AS sender_delta,sender.balance_after AS sender_after,
      recipient.entry_type AS recipient_type,recipient.delta AS recipient_delta,recipient.balance_after AS recipient_after
    FROM afilli_wallet_transfers t
    JOIN afilli_wallet_ledger sender ON sender.id=t.sender_ledger_id
    JOIN afilli_wallet_ledger recipient ON recipient.id=t.recipient_ledger_id
    WHERE t.id=$1`, [transferId]);
  assert.equal(linked.rowCount, 1);
  assert.deepEqual(linked.rows[0], {
    amount: 25, sender_id: byKey.sender.id, recipient_id: byKey.recipient.id,
    sender_type: 'wallet_transfer_out', sender_delta: -25, sender_after: 475,
    recipient_type: 'wallet_transfer_in', recipient_delta: 25, recipient_after: 45,
  });
  assert.equal((await pool.query(`SELECT count(*)::int AS count FROM afilli_wallet_transfers
    WHERE sender_id=$1 AND idempotency_key=$2`, [byKey.sender.id, firstInput.idempotencyKey])).rows[0].count, 1);

  const senderNotices = await api('/wallet/transfers/notifications', sender.token);
  const recipientNotices = await api('/wallet/transfers/notifications', recipient.token);
  const strangerNotices = await api('/wallet/transfers/notifications', stranger.token);
  assert.equal(senderNotices.items.length, 1);
  assert.equal(senderNotices.items[0].direction, 'sent');
  assert.equal(senderNotices.items[0].username, byKey.recipient.handle);
  assert.equal(recipientNotices.items.length, 1);
  assert.equal(recipientNotices.items[0].direction, 'received');
  assert.equal(recipientNotices.items[0].username, byKey.sender.handle);
  assert.equal(strangerNotices.items.length, 0);
  assert.equal(senderNotices.unreadCount, 1);
  await api(`/wallet/transfers/notifications/${recipientNotices.items[0].id}/read`, sender.token, undefined, 404, 'PATCH');
  await api(`/wallet/transfers/notifications/${recipientNotices.items[0].id}/read`, recipient.token, undefined, 204, 'PATCH');
  assert.equal((await api('/wallet/transfers/notifications', recipient.token)).unreadCount, 0);
  const bookInbox = await api('/book-notifications', sender.token);
  assert.ok(!bookInbox.items.some((item) => item.kind === 'wallet_transfer'));

  const replay = await api('/wallet/transfers', sender.token, firstInput, 200);
  assert.equal(replay.replayed, true);
  assert.equal(replay.transferId, first.transferId);
  assert.equal(await walletBalance(byKey.sender.id, sender.token), 475);
  assert.equal((await api('/wallet/transfers/notifications', recipient.token)).items.length, 1);
  assert.equal(senderStream.events.filter((event) => event.kind === 'wallet').length, 1);
  await api('/wallet/transfers', sender.token, { ...firstInput, amount: 24 }, 409);

  // Roll back after all transfer writes have been staged: no balances, ledger,
  // transfer rows, notifications or PostgreSQL NOTIFY event may escape.
  const rollbackKey = randomUUID();
  const beforeRollback = await pool.query(`SELECT
      (SELECT balance FROM afilli_wallets WHERE user_id=$1) AS sender_balance,
      (SELECT balance FROM afilli_wallets WHERE user_id=$2) AS recipient_balance,
      (SELECT count(*)::int FROM afilli_wallet_ledger WHERE user_id=ANY($3::text[])) AS ledger_count,
      (SELECT count(*)::int FROM afilli_wallet_transfers WHERE sender_id=ANY($3::text[]) OR recipient_id=ANY($3::text[])) AS transfer_count,
      (SELECT count(*)::int FROM social_notifications WHERE recipient_id=ANY($3::text[]) AND kind='wallet_transfer') AS notice_count`,
  [byKey.sender.id, byKey.recipient.id, [byKey.sender.id, byKey.recipient.id]]);
  const rollbackClient = await pool.connect();
  try {
    await rollbackClient.query('BEGIN');
    const staged = await transferWalletInTransaction(byKey.sender.id, transferInput(byKey.recipient.id, 3, 475, rollbackKey), rollbackClient);
    assert.equal(staged.amount, 3);
    await rollbackClient.query('ROLLBACK');
  } catch (error) {
    await rollbackClient.query('ROLLBACK');
    throw error;
  } finally {
    rollbackClient.release();
  }
  const afterRollback = await pool.query(`SELECT
      (SELECT balance FROM afilli_wallets WHERE user_id=$1) AS sender_balance,
      (SELECT balance FROM afilli_wallets WHERE user_id=$2) AS recipient_balance,
      (SELECT count(*)::int FROM afilli_wallet_ledger WHERE user_id=ANY($3::text[])) AS ledger_count,
      (SELECT count(*)::int FROM afilli_wallet_transfers WHERE sender_id=ANY($3::text[]) OR recipient_id=ANY($3::text[])) AS transfer_count,
      (SELECT count(*)::int FROM social_notifications WHERE recipient_id=ANY($3::text[]) AND kind='wallet_transfer') AS notice_count`,
  [byKey.sender.id, byKey.recipient.id, [byKey.sender.id, byKey.recipient.id]]);
  assert.deepEqual(afterRollback.rows[0], beforeRollback.rows[0]);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(senderStream.events.filter((event) => event.kind === 'wallet').length, 1);

  // Same-key concurrent retries commit only one debit/credit pair.
  const concurrentKey = randomUUID();
  const concurrentInput = transferInput(byKey.recipient.id, 35, 475, concurrentKey);
  const concurrent = await Promise.all([
    request('/wallet/transfers', sender.token, concurrentInput),
    request('/wallet/transfers', sender.token, concurrentInput),
  ]);
  assert.deepEqual(concurrent.map((item) => item.status).sort(), [200, 201]);
  assert.equal(concurrent.filter((item) => item.data.replayed).length, 1);
  assert.equal(concurrent[0].data.transferId, concurrent[1].data.transferId);
  assert.equal(await walletBalance(byKey.sender.id, sender.token), 440);
  assert.equal(await walletBalance(byKey.recipient.id, recipient.token), 80);
  assert.equal((await pool.query(`SELECT count(*)::int AS count FROM afilli_wallet_ledger
    WHERE user_id=$1 AND reason=$2`, [byKey.sender.id, concurrent[0].data.transferId])).rows[0].count, 1);

  // Receiver overflow is rejected before any side of the pair is changed.
  await pool.query('UPDATE afilli_wallets SET balance=2147483640 WHERE user_id=$1', [byKey.overflow.id]);
  const overflowInput = transferInput(byKey.overflow.id, 10, 440);
  await api('/wallet/transfers', sender.token, overflowInput, 409);
  assert.equal(await walletBalance(byKey.sender.id, sender.token), 440);
  assert.equal(await walletBalance(byKey.overflow.id, overflow.token), 2147483640);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM afilli_wallet_transfers WHERE idempotency_key=$1', [overflowInput.idempotencyKey])).rows[0].count, 0);
  await pool.query('UPDATE afilli_wallets SET balance=0 WHERE user_id=$1', [byKey.overflow.id]);

  // Wallet lock contention across opposite directions must not deadlock. The
  // loser detects its stale confirmation balance and can safely retry.
  const directionKeys = [randomUUID(), randomUUID()];
  let oppositeTimer;
  const oppositeTimeout = new Promise((_, reject) => {
    oppositeTimer = setTimeout(() => reject(new Error('Opposite wallet transfers deadlocked or exceeded the test timeout.')), 10_000);
    oppositeTimer.unref();
  });
  const oppositeRequests = await Promise.race([
    Promise.all([
      request('/wallet/transfers', sender.token, transferInput(byKey.recipient.id, 5, 440, directionKeys[0])),
      request('/wallet/transfers', recipient.token, transferInput(byKey.sender.id, 7, 80, directionKeys[1])),
    ]),
    oppositeTimeout,
  ]).finally(() => clearTimeout(oppositeTimer));
  assert.equal(oppositeRequests.filter((item) => item.status === 201).length, 1);
  assert.equal(oppositeRequests.filter((item) => item.status === 409).length, 1);
  const retryIndex = oppositeRequests[0].status === 409 ? 0 : 1;
  const retrySender = retryIndex === 0 ? sender : recipient;
  const retryRecipient = retryIndex === 0 ? byKey.recipient : byKey.sender;
  const retryAmount = retryIndex === 0 ? 5 : 7;
  const retryBalance = await walletBalance(retrySender === sender ? byKey.sender.id : byKey.recipient.id, retrySender.token);
  const contentionRetry = await api('/wallet/transfers', retrySender.token, transferInput(
    retryRecipient.id, retryAmount, retryBalance, directionKeys[retryIndex],
  ), 201);
  assert.equal(contentionRetry.amount, retryAmount);

  // Fresh send-all and stale expected-balance checks are based on locked data.
  const beforeSendAll = await walletBalance(byKey.sender.id, sender.token);
  const sendAll = await api('/wallet/transfers', sender.token, {
    recipientId: byKey.recipient.id, sendAll: true, expectedBalance: beforeSendAll, idempotencyKey: randomUUID(),
  }, 201);
  assert.equal(sendAll.amount, beforeSendAll);
  assert.equal(sendAll.balance, 0);
  await api(`/admin/wallets/${byKey.sender.id}/adjust`, admin.token,
    { amount: 50, reason: 'Sentetik stale-onay denetimi', idempotencyKey: randomUUID() });
  await api('/wallet/transfers', sender.token, transferInput(byKey.recipient.id, 10, 40), 409);
  assert.equal(await walletBalance(byKey.sender.id, sender.token), 50);
  await api('/wallet/transfers', sender.token, transferInput(byKey.recipient.id, 10, 50), 201);
  assert.equal(await walletBalance(byKey.sender.id, sender.token), 40);

  const correctionPath = `/admin/wallet-transfers/${first.transferId}/correct`;
  const correctionReason = 'Sentetik yanlış alıcı seçimi';
  const originalTransferBefore = await pool.query(`SELECT id,sender_id,recipient_id,amount,idempotency_key,
      sender_ledger_id,recipient_ledger_id,outcome,created_at
    FROM afilli_wallet_transfers WHERE id=$1`, [first.transferId]);
  const originalLedgersBefore = await pool.query(`SELECT id,user_id,entry_type,delta,balance_after,idempotency_key,reason,actor_id
    FROM afilli_wallet_ledger WHERE id=ANY($1::uuid[]) ORDER BY id`,
  [[originalTransferBefore.rows[0].sender_ledger_id, originalTransferBefore.rows[0].recipient_ledger_id]]);
  const beforeCorrectionBalances = {
    sender: await walletBalance(byKey.sender.id, sender.token),
    recipient: await walletBalance(byKey.recipient.id, recipient.token),
  };
  const correctionInput = { reason: correctionReason };
  await api(correctionPath, null, correctionInput, 401);
  await api(correctionPath, sender.token, correctionInput, 403);
  await api(correctionPath, operator.token, correctionInput, 403);
  await api(correctionPath, admin.token, {}, 400);
  await api(correctionPath, admin.token, { reason: '   ' }, 400);
  assert.equal(await walletBalance(byKey.sender.id, sender.token), beforeCorrectionBalances.sender);
  assert.equal(await walletBalance(byKey.recipient.id, recipient.token), beforeCorrectionBalances.recipient);

  const correction = await api(correctionPath, admin.token, correctionInput, 200);
  assert.equal(correction.transferId, first.transferId);
  assert.equal(correction.amount, first.amount);
  assert.equal(correction.senderBalance, beforeCorrectionBalances.sender + first.amount);
  assert.equal(correction.recipientBalance, beforeCorrectionBalances.recipient - first.amount);
  assert.equal(correction.replayed, false);
  const originalTransferAfter = await pool.query(`SELECT id,sender_id,recipient_id,amount,idempotency_key,
      sender_ledger_id,recipient_ledger_id,outcome,created_at
    FROM afilli_wallet_transfers WHERE id=$1`, [first.transferId]);
  const originalLedgersAfter = await pool.query(`SELECT id,user_id,entry_type,delta,balance_after,idempotency_key,reason,actor_id
    FROM afilli_wallet_ledger WHERE id=ANY($1::uuid[]) ORDER BY id`,
  [[originalTransferBefore.rows[0].sender_ledger_id, originalTransferBefore.rows[0].recipient_ledger_id]]);
  assert.deepEqual(originalTransferAfter.rows, originalTransferBefore.rows);
  assert.deepEqual(originalLedgersAfter.rows, originalLedgersBefore.rows);
  const correctionLedger = await pool.query(`SELECT c.id,c.transfer_id,c.admin_id,c.reason,
      sender.user_id AS sender_user,sender.entry_type AS sender_type,sender.delta AS sender_delta,
      sender.balance_after AS sender_after,sender.actor_id AS sender_actor,
      recipient.user_id AS recipient_user,recipient.entry_type AS recipient_type,
      recipient.delta AS recipient_delta,recipient.balance_after AS recipient_after,
      recipient.actor_id AS recipient_actor
    FROM afilli_wallet_transfer_corrections c
    JOIN afilli_wallet_ledger sender ON sender.id=c.sender_ledger_id
    JOIN afilli_wallet_ledger recipient ON recipient.id=c.recipient_ledger_id
    WHERE c.transfer_id=$1`, [first.transferId]);
  assert.equal(correctionLedger.rowCount, 1);
  assert.deepEqual(correctionLedger.rows[0], {
    id: correction.correctionId, transfer_id: first.transferId, admin_id: byKey.admin.id,
    reason: correctionReason, sender_user: byKey.sender.id, sender_type: 'wallet_transfer_correction_in',
    sender_delta: first.amount, sender_after: correction.senderBalance, sender_actor: byKey.admin.id,
    recipient_user: byKey.recipient.id, recipient_type: 'wallet_transfer_correction_out',
    recipient_delta: -first.amount, recipient_after: correction.recipientBalance, recipient_actor: byKey.admin.id,
  });
  const correctionAudit = await pool.query(`SELECT count(*)::int AS count FROM admin_audit
    WHERE actor_id=$1 AND action='wallet.transfer.correct' AND target_type='wallet_transfer' AND target_id=$2`,
  [byKey.admin.id, first.transferId]);
  assert.equal(correctionAudit.rows[0].count, 1);

  const senderCorrectionNotices = await api('/wallet/transfers/notifications', sender.token);
  const recipientCorrectionNotices = await api('/wallet/transfers/notifications', recipient.token);
  const senderCorrectionNotice = senderCorrectionNotices.items.find((item) => item.correction && item.transferId === first.transferId);
  const recipientCorrectionNotice = recipientCorrectionNotices.items.find((item) => item.correction && item.transferId === first.transferId);
  assert.ok(senderCorrectionNotice);
  assert.ok(recipientCorrectionNotice);
  assert.equal(senderCorrectionNotice.direction, 'sent');
  assert.equal(senderCorrectionNotice.username, byKey.recipient.handle);
  assert.equal(recipientCorrectionNotice.direction, 'received');
  assert.equal(recipientCorrectionNotice.username, byKey.sender.handle);
  assert.equal(senderCorrectionNotice.read, false);
  assert.equal(recipientCorrectionNotice.read, false);

  const correctionReplay = await api(correctionPath, admin.token, correctionInput, 200);
  assert.equal(correctionReplay.replayed, true);
  assert.equal(correctionReplay.correctionId, correction.correctionId);
  await api(correctionPath, admin.token, { reason: 'Farklı bir gerekçe' }, 409);
  assert.equal((await pool.query(`SELECT count(*)::int AS count FROM afilli_wallet_transfer_corrections
    WHERE transfer_id=$1`, [first.transferId])).rows[0].count, 1);
  assert.equal((await pool.query(`SELECT count(*)::int AS count FROM afilli_wallet_ledger
    WHERE idempotency_key LIKE $1`, [`wallet-transfer-correction:${correction.correctionId}:%`])).rows[0].count, 2);
  assert.equal((await pool.query(`SELECT count(*)::int AS count FROM admin_audit
    WHERE action='wallet.transfer.correct' AND target_id=$1`, [first.transferId])).rows[0].count, 1);

  // A spent recipient balance prevents correction; an overflowing sender
  // balance is rejected too. Neither path may partially change the pair.
  const beforeStrangerTransfer = await walletBalance(byKey.sender.id, sender.token);
  const strangerTransfer = await api('/wallet/transfers', sender.token,
    transferInput(byKey.stranger.id, 10, beforeStrangerTransfer), 201);
  await api(`/admin/wallets/${byKey.stranger.id}/adjust`, admin.token,
    { amount: -10, reason: 'Sentetik alıcı harcaması', idempotencyKey: randomUUID() });
  const insufficientBefore = {
    sender: await walletBalance(byKey.sender.id, sender.token),
    stranger: await walletBalance(byKey.stranger.id, stranger.token),
  };
  const insufficient = await request(`/admin/wallet-transfers/${strangerTransfer.transferId}/correct`, admin.token,
    { reason: 'Yetersiz bakiye testi' });
  assert.equal(insufficient.status, 409);
  assert.equal(insufficient.data.code, 'WALLET_TRANSFER_CORRECTION_INSUFFICIENT');
  assert.equal(await walletBalance(byKey.sender.id, sender.token), insufficientBefore.sender);
  assert.equal(await walletBalance(byKey.stranger.id, stranger.token), insufficientBefore.stranger);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM afilli_wallet_transfer_corrections WHERE transfer_id=$1',
    [strangerTransfer.transferId])).rows[0].count, 0);

  await api(`/admin/wallets/${byKey.stranger.id}/adjust`, admin.token,
    { amount: 10, reason: 'Sentetik taşma denetimi için bakiye', idempotencyKey: randomUUID() });
  await pool.query('UPDATE afilli_wallets SET balance=2147483647 WHERE user_id=$1', [byKey.sender.id]);
  const overflowBefore = {
    sender: await walletBalance(byKey.sender.id, sender.token),
    stranger: await walletBalance(byKey.stranger.id, stranger.token),
  };
  const overflowCorrection = await request(`/admin/wallet-transfers/${strangerTransfer.transferId}/correct`, admin.token,
    { reason: 'Taşan bakiye testi' });
  assert.equal(overflowCorrection.status, 409);
  assert.equal(overflowCorrection.data.code, 'WALLET_TRANSFER_CORRECTION_OVERFLOW');
  assert.equal(await walletBalance(byKey.sender.id, sender.token), overflowBefore.sender);
  assert.equal(await walletBalance(byKey.stranger.id, stranger.token), overflowBefore.stranger);
  await pool.query('UPDATE afilli_wallets SET balance=$2 WHERE user_id=$1', [byKey.sender.id, insufficientBefore.sender]);
  const strangerCorrection = await api(`/admin/wallet-transfers/${strangerTransfer.transferId}/correct`, admin.token,
    { reason: 'Sentetik yanlış alıcı düzeltmesi' }, 200);
  assert.equal(strangerCorrection.senderBalance, insufficientBefore.sender + strangerTransfer.amount);
  assert.equal(strangerCorrection.recipientBalance, 0);

  // Ten sends per rolling hour across all recipients. Nine completed sends
  // leave one slot, and two distinct-recipient requests race for that slot.
  const totalSender = sessions.totalsender;
  const totalRecipientIds = totalRecipientKeys.map((key) => byKey[key].id);
  let totalBalance = 11;
  for (let index = 0; index < 9; index += 1) {
    const input = transferInput(totalRecipientIds[index], 1, totalBalance);
    await api('/wallet/transfers', totalSender.token, input, 201);
    totalBalance -= 1;
  }
  const totalRaceInputs = [
    transferInput(totalRecipientIds[9], 1, totalBalance),
    transferInput(totalRecipientIds[10], 1, totalBalance),
  ];
  const totalRace = await Promise.all(totalRaceInputs.map((input) => request('/wallet/transfers', totalSender.token, input)));
  assert.deepEqual(totalRace.map((item) => item.status).sort(), [201, 429]);
  const totalWinnerIndex = totalRace.findIndex((item) => item.status === 201);
  const totalLimitedIndex = totalRace.findIndex((item) => item.status === 429);
  const totalWinner = totalRace[totalWinnerIndex].data;
  const totalLimited = totalRace[totalLimitedIndex].data;
  const totalWinnerInput = totalRaceInputs[totalWinnerIndex];
  const totalBlockedInput = totalRaceInputs[totalLimitedIndex];
  const totalBlockedKey = totalRecipientKeys[totalLimitedIndex + 9];
  assert.equal(totalWinner.amount, 1);
  assert.equal(totalWinner.balance, 1);
  assert.equal(totalLimited.code, 'WALLET_TRANSFER_TOTAL_RATE_LIMIT');
  assert.match(totalLimited.error, /toplamda 1 saat içinde en fazla 10/i);
  assert.ok(Number.isFinite(Date.parse(totalLimited.retryAt)));
  assert.ok(Date.parse(totalLimited.retryAt) > Date.now() - 5000);
  const totalAllowance = await api(
    `/wallet/transfers/allowance?recipientId=${encodeURIComponent(totalBlockedInput.recipientId)}`, totalSender.token,
  );
  assert.equal(totalAllowance.remaining, 5);
  assert.equal(totalAllowance.totalRemaining, 0);
  assert.equal(Date.parse(totalAllowance.totalNextSlotOpensAt), Date.parse(totalLimited.retryAt));
  assert.equal(await walletBalance(byKey.totalsender.id, totalSender.token), 1);
  assert.equal((await pool.query(`SELECT count(*)::int AS count FROM afilli_wallet_transfers WHERE sender_id=$1`,
    [byKey.totalsender.id])).rows[0].count, 10);

  const totalBlockedAgain = await request('/wallet/transfers', totalSender.token, totalBlockedInput);
  assert.equal(totalBlockedAgain.status, 429);
  assert.equal(totalBlockedAgain.data.code, 'WALLET_TRANSFER_TOTAL_RATE_LIMIT');
  assert.equal(totalBlockedAgain.data.retryAt, totalLimited.retryAt);
  assert.equal((await api('/wallet/transfers/notifications', sessions[totalBlockedKey].token)).items.length, 0);

  // An idempotent replay is allowed at the cap but cannot write another transfer.
  const totalReplay = await api('/wallet/transfers', totalSender.token, totalWinnerInput, 200);
  assert.equal(totalReplay.replayed, true);
  assert.equal(totalReplay.transferId, totalWinner.transferId);
  assert.equal((await pool.query(`SELECT count(*)::int AS count FROM afilli_wallet_transfers WHERE sender_id=$1`,
    [byKey.totalsender.id])).rows[0].count, 10);

  const totalFixtureIds = [byKey.totalsender.id, ...totalRecipientIds];
  const conservedBeforeRecovery = await pool.query(`SELECT COALESCE(sum(balance),0)::int AS total
    FROM afilli_wallets WHERE user_id=ANY($1::text[])`, [totalFixtureIds]);
  assert.equal(conservedBeforeRecovery.rows[0].total, 11);
  const oldestTotalTransfer = await pool.query(`SELECT id FROM afilli_wallet_transfers
    WHERE sender_id=$1 ORDER BY created_at ASC,id ASC LIMIT 1`, [byKey.totalsender.id]);
  await pool.query(`UPDATE afilli_wallet_transfers
    SET created_at=clock_timestamp()-interval '1 hour'-interval '1 second' WHERE id=$1`,
  [oldestTotalTransfer.rows[0].id]);
  const totalRecovery = await api('/wallet/transfers', totalSender.token,
    transferInput(totalBlockedInput.recipientId, 1, 1), 201);
  assert.equal(totalRecovery.balance, 0);
  assert.equal(await walletBalance(byKey.totalsender.id, totalSender.token), 0);
  assert.equal((await pool.query(`SELECT count(*)::int AS count FROM afilli_wallet_transfers
    WHERE sender_id=$1 AND created_at>clock_timestamp()-interval '1 hour'`, [byKey.totalsender.id])).rows[0].count, 10);
  const conservedAfterRecovery = await pool.query(`SELECT COALESCE(sum(balance),0)::int AS total
    FROM afilli_wallets WHERE user_id=ANY($1::text[])`, [totalFixtureIds]);
  assert.equal(conservedAfterRecovery.rows[0].total, 11);
  assert.equal((await pool.query(`SELECT COALESCE(sum(delta),0)::int AS total
    FROM afilli_wallet_ledger WHERE user_id=ANY($1::text[])
      AND entry_type IN ('wallet_transfer_out','wallet_transfer_in')`, [totalFixtureIds])).rows[0].total, 0);
  assert.equal((await api('/wallet/transfers/notifications', sessions[totalBlockedKey].token)).items.length, 1);

  await api(`/admin/wallets/${byKey.totalsender.id}/adjust`, admin.token,
    { amount: 2, reason: 'Sentetik tam bakiye gönderimi', idempotencyKey: randomUUID() });
  const totalSendAllInput = {
    recipientId: totalRecipientIds[0],
    sendAll: true,
    expectedBalance: 2,
    idempotencyKey: randomUUID(),
  };
  const totalSendAllBefore = await walletPairSnapshot(byKey.totalsender.id, totalSendAllInput.recipientId);
  const totalSendAllBlocked = await request('/wallet/transfers', totalSender.token, totalSendAllInput);
  assert.equal(totalSendAllBlocked.status, 429);
  assert.equal(totalSendAllBlocked.data.code, 'WALLET_TRANSFER_TOTAL_RATE_LIMIT');
  assert.ok(Number.isFinite(Date.parse(totalSendAllBlocked.data.retryAt)));
  assert.deepEqual(await walletPairSnapshot(byKey.totalsender.id, totalSendAllInput.recipientId), totalSendAllBefore);
  const totalSendAllBlockedRetry = await request('/wallet/transfers', totalSender.token, totalSendAllInput);
  assert.equal(totalSendAllBlockedRetry.status, 429);
  assert.equal(totalSendAllBlockedRetry.data.retryAt, totalSendAllBlocked.data.retryAt);
  assert.deepEqual(await walletPairSnapshot(byKey.totalsender.id, totalSendAllInput.recipientId), totalSendAllBefore);

  // Expire one additional synthetic send, then retry the same key. The
  // previously blocked send-all should now succeed as one transfer.
  const nextExpiredTotalTransfer = await pool.query(`SELECT id FROM afilli_wallet_transfers
    WHERE sender_id=$1 AND created_at>clock_timestamp()-interval '1 hour'
    ORDER BY created_at ASC,id ASC LIMIT 1`, [byKey.totalsender.id]);
  assert.equal(nextExpiredTotalTransfer.rowCount, 1);
  await pool.query(`UPDATE afilli_wallet_transfers
    SET created_at=clock_timestamp()-interval '1 hour'-interval '1 second' WHERE id=$1`,
  [nextExpiredTotalTransfer.rows[0].id]);
  const totalSendAll = await api('/wallet/transfers', totalSender.token, totalSendAllInput, 201);
  assert.equal(totalSendAll.amount, 2);
  assert.equal(totalSendAll.balance, 0);
  assert.equal(totalSendAll.replayed, false);
  assert.equal((await pool.query(`SELECT count(*)::int AS count FROM afilli_wallet_transfers
    WHERE sender_id=$1 AND created_at>clock_timestamp()-interval '1 hour'`, [byKey.totalsender.id])).rows[0].count, 10);
  const totalSendAllAfter = await walletPairSnapshot(byKey.totalsender.id, totalSendAllInput.recipientId);
  assert.equal(totalSendAllAfter.sender_balance, 0);
  assert.equal(totalSendAllAfter.recipient_balance, 3);
  const totalSendAllReplay = await api('/wallet/transfers', totalSender.token, totalSendAllInput, 200);
  assert.equal(totalSendAllReplay.replayed, true);
  assert.equal(totalSendAllReplay.transferId, totalSendAll.transferId);
  assert.deepEqual(await walletPairSnapshot(byKey.totalsender.id, totalSendAllInput.recipientId), totalSendAllAfter);
  assert.equal((await api('/wallet/transfers/notifications', sessions[totalRecipientKeys[0]].token)).items.length, 2);
  const conservedAfterSendAll = await pool.query(`SELECT COALESCE(sum(balance),0)::int AS total
    FROM afilli_wallets WHERE user_id=ANY($1::text[])`, [totalFixtureIds]);
  assert.equal(conservedAfterSendAll.rows[0].total, 13);

  // Five transfers to one recipient are allowed in a rolling hour. Two
  // parallel requests racing for the fifth slot must serialize: one succeeds,
  // and the other gets a precise retry time without changing either wallet.
  let rateBalance = 100;
  const rateKeys = [];
  const rateRecipientParam = encodeURIComponent(byKey.raterecipient.id);
  const rateRecipientAllowance = () => api(`/wallet/transfers/allowance?recipientId=${rateRecipientParam}`, ratesender.token);
  assert.equal((await rateRecipientAllowance()).remaining, 5);
  const differentRecipientAllowance = await api(
    `/wallet/transfers/allowance?recipientId=${encodeURIComponent(byKey.stranger.id)}`, ratesender.token,
  );
  assert.equal(differentRecipientAllowance.remaining, 5);
  assert.equal(differentRecipientAllowance.senderId, byKey.ratesender.id);
  for (let i = 0; i < 4; i += 1) {
    const input = transferInput(byKey.raterecipient.id, 1, rateBalance);
    rateKeys.push(input.idempotencyKey);
    const sent = await api('/wallet/transfers', ratesender.token, input, 201);
    assert.equal(sent.amount, 1);
    rateBalance -= 1;
  }
  assert.equal((await rateRecipientAllowance()).remaining, 1);
  const beforeRateRace = {
    sender: await walletBalance(byKey.ratesender.id, ratesender.token),
    recipient: await walletBalance(byKey.raterecipient.id, raterecipient.token),
  };
  const rateRaceInputs = [
    transferInput(byKey.raterecipient.id, 1, rateBalance),
    transferInput(byKey.raterecipient.id, 1, rateBalance),
  ];
  rateKeys.push(...rateRaceInputs.map((input) => input.idempotencyKey));
  const rateRace = await Promise.all(rateRaceInputs.map((input) => request('/wallet/transfers', ratesender.token, input)));
  assert.deepEqual(rateRace.map((item) => item.status).sort(), [201, 429]);
  const rateWinner = rateRace.find((item) => item.status === 201);
  const rateLimited = rateRace.find((item) => item.status === 429);
  assert.ok(rateWinner);
  assert.ok(rateLimited);
  assert.equal(rateWinner.data.amount, 1);
  assert.equal(rateWinner.data.balance, 95);
  assert.equal(rateLimited.data.code, 'WALLET_TRANSFER_RATE_LIMIT');
  assert.match(rateLimited.data.error, /1 saat içinde en fazla 5/);
  assert.ok(Number.isFinite(Date.parse(rateLimited.data.retryAt)));
  assert.ok(Date.parse(rateLimited.data.retryAt) > Date.now() - 5000);
  const fullAllowance = await rateRecipientAllowance();
  assert.equal(fullAllowance.remaining, 0);
  assert.equal(fullAllowance.senderId, byKey.ratesender.id);
  assert.equal(Date.parse(fullAllowance.nextSlotOpensAt), Date.parse(rateLimited.data.retryAt));
  assert.equal(await walletBalance(byKey.ratesender.id, ratesender.token), 95);
  assert.equal(await walletBalance(byKey.raterecipient.id, raterecipient.token), 5);

  const atLimit = transferInput(byKey.raterecipient.id, 1, 95);
  const blocked = await request('/wallet/transfers', ratesender.token, atLimit);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.data.retryAt, rateLimited.data.retryAt);
  assert.equal(await walletBalance(byKey.ratesender.id, ratesender.token), beforeRateRace.sender - 1);
  assert.equal(await walletBalance(byKey.raterecipient.id, raterecipient.token), beforeRateRace.recipient + 1);
  assert.equal((await pool.query(`SELECT count(*)::int AS count FROM afilli_wallet_transfers
    WHERE sender_id=$1 AND recipient_id=$2`, [byKey.ratesender.id, byKey.raterecipient.id])).rows[0].count, 5);
  assert.equal((await api('/wallet/transfers/notifications', raterecipient.token)).items.length, 5);

  // Replaying a committed request remains idempotent even at the rate limit.
  const replayInput = transferInput(byKey.raterecipient.id, 1, 100, rateKeys[0]);
  const rateReplay = await api('/wallet/transfers', ratesender.token, replayInput, 200);
  assert.equal(rateReplay.replayed, true);
  assert.equal((await api('/wallet/transfers/notifications', raterecipient.token)).items.length, 5);

  // Move only a synthetic transfer just outside the rolling window to avoid a
  // real-time sleep; the first expired slot permits one more completed send.
  await pool.query(`UPDATE afilli_wallet_transfers
    SET created_at=clock_timestamp()-interval '1 hour'-interval '1 second'
    WHERE id=(SELECT id FROM afilli_wallet_transfers WHERE sender_id=$1 AND recipient_id=$2
    ORDER BY created_at ASC,id ASC LIMIT 1)`, [byKey.ratesender.id, byKey.raterecipient.id]);
  const allowanceAfterSlotOpens = await rateRecipientAllowance();
  assert.equal(allowanceAfterSlotOpens.remaining, 1);
  assert.equal(allowanceAfterSlotOpens.nextSlotOpensAt, null);
  const recovered = await api('/wallet/transfers', ratesender.token,
    transferInput(byKey.raterecipient.id, 1, 95), 201);
  assert.equal(recovered.balance, 94);
  const refreshedAllowance = await rateRecipientAllowance();
  assert.equal(refreshedAllowance.remaining, 0);
  assert.ok(Number.isFinite(Date.parse(refreshedAllowance.nextSlotOpensAt)));
  assert.equal(await walletBalance(byKey.raterecipient.id, raterecipient.token), 6);
  assert.equal((await api('/wallet/transfers/notifications', raterecipient.token)).items.length, 6);

  const recipientSendAllInput = {
    recipientId: byKey.raterecipient.id,
    sendAll: true,
    expectedBalance: 94,
    idempotencyKey: randomUUID(),
  };
  const recipientSendAllBefore = await walletPairSnapshot(byKey.ratesender.id, byKey.raterecipient.id);
  const recipientSendAllBlocked = await request('/wallet/transfers', ratesender.token, recipientSendAllInput);
  assert.equal(recipientSendAllBlocked.status, 429);
  assert.equal(recipientSendAllBlocked.data.code, 'WALLET_TRANSFER_RATE_LIMIT');
  assert.ok(Number.isFinite(Date.parse(recipientSendAllBlocked.data.retryAt)));
  assert.deepEqual(await walletPairSnapshot(byKey.ratesender.id, byKey.raterecipient.id), recipientSendAllBefore);

  const strangerWalletEventsBeforeTransfer = strangerStream.events.filter((event) => event.kind === 'wallet').length;
  const rollbackTransfer = await api('/wallet/transfers', ratesender.token,
    transferInput(byKey.stranger.id, 2, 94), 201);
  await until(() => strangerStream.events.filter((event) => event.kind === 'wallet').length
    > strangerWalletEventsBeforeTransfer);
  const beforeCorrectionRollback = await pool.query(`SELECT
      (SELECT balance FROM afilli_wallets WHERE user_id=$1) AS sender_balance,
      (SELECT balance FROM afilli_wallets WHERE user_id=$2) AS recipient_balance,
      (SELECT count(*)::int FROM afilli_wallet_ledger WHERE user_id=ANY($3::text[])) AS ledger_count,
      (SELECT count(*)::int FROM afilli_wallet_transfer_corrections WHERE transfer_id=$4::uuid) AS correction_count,
      (SELECT count(*)::int FROM admin_audit WHERE action='wallet.transfer.correct' AND target_id=$4::text) AS audit_count,
      (SELECT count(*)::int FROM social_notifications WHERE recipient_id=ANY($3::text[])
        AND kind='wallet_transfer_correction') AS notice_count`,
  [byKey.ratesender.id, byKey.stranger.id, [byKey.ratesender.id, byKey.stranger.id], rollbackTransfer.transferId]);
  const strangerWalletEventsBeforeRollback = strangerStream.events.filter((event) => event.kind === 'wallet').length;
  const correctionRollbackClient = await pool.connect();
  try {
    await correctionRollbackClient.query('BEGIN');
    const staged = await correctWalletTransferInTransaction(
      rollbackTransfer.transferId, byKey.admin.id, 'Sentetik düzeltme geri alma testi', correctionRollbackClient,
    );
    assert.equal(staged.replayed, false);
    await audit(correctionRollbackClient, byKey.admin.id, 'wallet.transfer.correct', 'wallet_transfer',
      rollbackTransfer.transferId, 'Sentetik düzeltme geri alma testi', { correctionId: staged.correctionId });
    await correctionRollbackClient.query('ROLLBACK');
  } catch (error) {
    await correctionRollbackClient.query('ROLLBACK');
    throw error;
  } finally {
    correctionRollbackClient.release();
  }
  const afterCorrectionRollback = await pool.query(`SELECT
      (SELECT balance FROM afilli_wallets WHERE user_id=$1) AS sender_balance,
      (SELECT balance FROM afilli_wallets WHERE user_id=$2) AS recipient_balance,
      (SELECT count(*)::int FROM afilli_wallet_ledger WHERE user_id=ANY($3::text[])) AS ledger_count,
      (SELECT count(*)::int FROM afilli_wallet_transfer_corrections WHERE transfer_id=$4::uuid) AS correction_count,
      (SELECT count(*)::int FROM admin_audit WHERE action='wallet.transfer.correct' AND target_id=$4::text) AS audit_count,
      (SELECT count(*)::int FROM social_notifications WHERE recipient_id=ANY($3::text[])
        AND kind='wallet_transfer_correction') AS notice_count`,
  [byKey.ratesender.id, byKey.stranger.id, [byKey.ratesender.id, byKey.stranger.id], rollbackTransfer.transferId]);
  assert.deepEqual(afterCorrectionRollback.rows[0], beforeCorrectionRollback.rows[0]);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(strangerStream.events.filter((event) => event.kind === 'wallet').length, strangerWalletEventsBeforeRollback);
  const committedRollbackRetry = await api(`/admin/wallet-transfers/${rollbackTransfer.transferId}/correct`, admin.token,
    { reason: 'Sentetik düzeltme geri alma testi' }, 200);
  assert.equal(committedRollbackRetry.replayed, false);
  assert.equal(committedRollbackRetry.senderBalance, 94);
  assert.equal(committedRollbackRetry.recipientBalance, 0);

  const finalWallets = await pool.query('SELECT user_id,balance FROM afilli_wallets WHERE user_id=ANY($1::text[]) ORDER BY user_id',
    [[byKey.sender.id, byKey.recipient.id, byKey.stranger.id, byKey.overflow.id,
      byKey.ratesender.id, byKey.raterecipient.id, ...totalFixtureIds]]);
  assert.equal(finalWallets.rows.reduce((sum, row) => sum + row.balance, 0), 683);

  const adminHistory = await api('/admin/wallet-transfers?offset=0', admin.token);
  assert.ok(adminHistory.items.some((item) => item.transferId === first.transferId
    && item.senderId === byKey.sender.id && item.recipientId === byKey.recipient.id));
  const correctedHistoryItem = adminHistory.items.find((item) => item.transferId === first.transferId);
  assert.equal(correctedHistoryItem.outcome, 'completed');
  assert.equal(correctedHistoryItem.correctionId, correction.correctionId);
  assert.equal(correctedHistoryItem.correctionReason, correctionReason);
  assert.ok(correctedHistoryItem.correctedAt);
  assert.ok(adminHistory.items.every((item) => item.outcome === 'completed'));
  await api(`/admin/wallets/${byKey.sender.id}/ledger`, sender.token, undefined, 403);

  console.log(`PASS ${checks} development API checks: case-insensitive recipient lookup, authorization, paired ledger and balance integrity, idempotent/concurrent retries, atomic per-recipient and total outgoing rate limits/recovery, rollback, overflow safety, lock contention, send-all confirmation, private SSE refresh, durable owner-only notices, inbox isolation, and admin-only history. Synthetic accounts only.`);
} finally {
  await Promise.allSettled(streams.map((connected) => connected.close()));
  const ids = fixtures.map((fixture) => fixture.id);
  if (ids.length) {
    await pool.query('DELETE FROM social_notifications WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM afilli_wallet_transfers WHERE sender_id=ANY($1::text[]) OR recipient_id=ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[]) OR target_id=ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM afilli_wallet_owned_items WHERE user_id=ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM afilli_wallet_ledger WHERE user_id=ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM afilli_wallets WHERE user_id=ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM afilli_auth_codes WHERE user_id=ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [ids]);
  }
  await pool.end();
}
