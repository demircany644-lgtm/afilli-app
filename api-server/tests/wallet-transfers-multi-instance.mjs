import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { digest, sessionSecret } from '../src/lib/auth-crypto.ts';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Multi-instance wallet-transfer tests are restricted to the development database.');
}

const tag = randomUUID().replaceAll('-', '');
const totalRecipientKeys = Array.from({ length: 11 }, (_, index) => `totalr${index}`);
const fixtureKeys = [
  'idempotencysender', 'totalsender', 'pairsender', 'pairrecipient', 'crashsender', 'crashrecipient',
  'cold_sender', 'cold_recipa', 'cold_recipb', 'in_sendera', 'in_senderb', 'in_receiver', ...totalRecipientKeys,
];
const fixtures = fixtureKeys.map((key) => ({
  key,
  id: `af_wtx_${tag}_${key}`,
  email: `wallet-multi-${key}-${tag}@example.com`,
  nickname: `Synthetic ${key} ${tag.slice(0, 6)}`,
  handle: `wtx_${key}_${tag.slice(0, 8)}`,
}));
const byKey = Object.fromEntries(fixtures.map((fixture) => [fixture.key, fixture]));
const apiDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const processServerPath = fileURLToPath(new URL('./wallet-transfer-process-server.mjs', import.meta.url));
const servers = [];

async function availablePort() {
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate a local test port.');
  await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
  return address.port;
}

async function startProcess(label) {
  const port = await availablePort();
  const appName = `wtx_${tag.slice(0, 8)}_${label}`;
  const child = spawn(process.execPath, ['--import', 'tsx', processServerPath], {
    cwd: apiDir,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      WALLET_TRANSFER_TEST_PORT: String(port),
      PGAPPNAME: appName,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const ready = new Promise((resolveReady, rejectReady) => {
    const timeout = setTimeout(() => rejectReady(new Error(`Test API process did not start on ${port}. ${output}`)), 20_000);
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
      if (output.includes(`READY ${port}`)) {
        clearTimeout(timeout);
        resolveReady();
      }
    });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    child.once('error', (error) => {
      clearTimeout(timeout);
      rejectReady(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timeout);
      rejectReady(new Error(`Test API process exited before readiness (${code ?? signal}). ${output}`));
    });
  });
  const instance = { port, appName, base: `http://127.0.0.1:${port}/api`, child };
  servers.push(instance);
  try {
    await ready;
  } catch (error) {
    child.kill('SIGTERM');
    throw error;
  }
  return instance;
}

async function stopProcess(instance) {
  const { child } = instance;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  await Promise.race([exited, sleep(5000)]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await once(child, 'exit');
  }
}

async function request(instance, path, token, body) {
  const response = await fetch(instance.base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : null };
}

async function successfulRequest(instance, path, token, body, expectedStatus = 200) {
  const result = await request(instance, path, token, body);
  assert.equal(result.status, expectedStatus, `${path}: ${result.status} ${result.data?.error ?? ''}`);
  return result.data;
}

async function seedFixture(fixture) {
  await pool.query('INSERT INTO community_users(id,nickname,handle) VALUES($1,$2,$3)',
    [fixture.id, fixture.nickname, fixture.handle]);
  await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified)
    VALUES($1,$2,NULL,'user',true)`, [fixture.id, fixture.email]);
  const token = sessionSecret();
  await pool.query(`INSERT INTO afilli_auth_sessions(token_hash,user_id,access_mode,expires_at)
    VALUES($1,$2,'normal',now()+interval '1 hour')`, [digest(token), fixture.id]);
  return { ...fixture, token };
}

function transferInput(recipientId, expectedBalance) {
  return { recipientId, amount: 1, expectedBalance, idempotencyKey: randomUUID() };
}

async function stateFor(senderId, userIds) {
  const [summary, wallets] = await Promise.all([
    pool.query(`SELECT
        (SELECT balance FROM afilli_wallets WHERE user_id=$1) AS sender_balance,
        (SELECT COALESCE(sum(balance),0)::int FROM afilli_wallets WHERE user_id=ANY($2::text[])) AS total_balance,
        (SELECT count(*)::int FROM afilli_wallet_transfers WHERE sender_id=$1) AS transfer_count,
        (SELECT count(*)::int FROM afilli_wallet_ledger WHERE user_id=ANY($2::text[])) AS ledger_count,
        (SELECT count(*)::int FROM social_notifications WHERE recipient_id=ANY($2::text[])
          AND kind='wallet_transfer') AS notice_count`,
    [senderId, userIds]),
    pool.query(`SELECT u.id,COALESCE(w.balance,0)::int AS balance,(w.user_id IS NOT NULL) AS wallet_exists
      FROM community_users u LEFT JOIN afilli_wallets w ON w.user_id=u.id
      WHERE u.id=ANY($1::text[]) ORDER BY u.id`, [userIds]),
  ]);
  return { ...summary.rows[0], wallets: wallets.rows };
}

async function waitForLockWaiters(appNames, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await pool.query(`SELECT application_name FROM pg_stat_activity
      WHERE application_name=ANY($1::text[]) AND state='active' AND wait_event_type='Lock'`,
    [appNames]);
    const waiting = new Set(result.rows.map((row) => row.application_name));
    if (appNames.every((name) => waiting.has(name))) return;
    await sleep(25);
  }
  throw new Error(`Both API processes did not wait on the shared wallet row lock: ${appNames.join(', ')}`);
}

async function waitForProcessLockWait(appName, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await pool.query(`SELECT pid FROM pg_stat_activity
      WHERE application_name=$1 AND state='active' AND wait_event_type='Lock' LIMIT 1`, [appName]);
    if (result.rows[0]) return result.rows[0].pid;
    await sleep(25);
  }
  throw new Error(`API process ${appName} did not reach a PostgreSQL lock wait.`);
}

async function waitForBackendExit(appName, backendPid, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await pool.query(
      'SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND pid=$2',
      [appName, backendPid],
    );
    if (result.rowCount === 0) return;
    await sleep(25);
  }
  throw new Error(`PostgreSQL backend ${backendPid} for ${appName} did not close after the API process was killed.`);
}

async function raceBehindWalletLock(senderId, expectedBalance, attempts, instances) {
  const lockClient = await pool.connect();
  let lockHeld = false;
  try {
    await lockClient.query('BEGIN');
    lockHeld = true;
    await lockClient.query('SELECT balance FROM afilli_wallets WHERE user_id=$1 FOR UPDATE', [senderId]);
    const results = Promise.allSettled(attempts.map(({ instance, token, input }) =>
      request(instance, '/wallet/transfers', token, input)));
    let lockError = null;
    try {
      await waitForLockWaiters(instances.map((instance) => instance.appName));
    } catch (error) {
      lockError = error;
    }
    await lockClient.query('COMMIT');
    lockHeld = false;
    const settled = await results;
    if (lockError) throw lockError;
    const rejectedRequests = settled.filter((item) => item.status === 'rejected');
    assert.equal(rejectedRequests.length, 0, `Transfer requests failed: ${rejectedRequests.map((item) => String(item.reason)).join('; ')}`);
    const responses = settled.map((item) => item.value);
    assert.ok(responses.every((response) => response.data?.amount === undefined || response.data.amount === 1));
    assert.equal(attempts.every((attempt) => attempt.input.expectedBalance === expectedBalance), true);
    return responses;
  } finally {
    if (lockHeld) {
      try { await lockClient.query('ROLLBACK'); } catch { /* already committed or lost */ }
    }
    lockClient.release();
  }
}

async function raceBehindAccountLock(userId, attempts, instances) {
  const lockClient = await pool.connect();
  let lockHeld = false;
  try {
    await lockClient.query('BEGIN');
    lockHeld = true;
    await lockClient.query('SELECT id FROM community_users WHERE id=$1 FOR UPDATE', [userId]);
    const results = Promise.allSettled(attempts.map(({ instance, token, input }) =>
      request(instance, '/wallet/transfers', token, input)));
    let lockError = null;
    try {
      await waitForLockWaiters(instances.map((instance) => instance.appName));
    } catch (error) {
      lockError = error;
    }
    await lockClient.query('COMMIT');
    lockHeld = false;
    const settled = await results;
    if (lockError) throw lockError;
    const rejectedRequests = settled.filter((item) => item.status === 'rejected');
    assert.equal(rejectedRequests.length, 0,
      `Transfer requests failed: ${rejectedRequests.map((item) => String(item.reason)).join('; ')}`);
    return settled.map((item) => item.value);
  } finally {
    if (lockHeld) {
      try { await lockClient.query('ROLLBACK'); } catch { /* already committed or lost */ }
    }
    lockClient.release();
  }
}

async function retryAtFor(senderId, recipientId = null) {
  const result = await pool.query(`SELECT created_at+interval '1 hour' AS retry_at
    FROM afilli_wallet_transfers
    WHERE sender_id=$1 AND ($2::text IS NULL OR recipient_id=$2)
      AND created_at>clock_timestamp()-interval '1 hour'
    ORDER BY created_at ASC,id ASC LIMIT 1`, [senderId, recipientId]);
  assert.equal(result.rowCount, 1);
  return new Date(result.rows[0].retry_at).toISOString();
}

try {
  const [firstProcess, secondProcess] = await Promise.all([
    startProcess('a'),
    startProcess('b'),
  ]);
  assert.notEqual(firstProcess.child.pid, secondProcess.child.pid);
  const seeded = {};
  for (const fixture of fixtures) seeded[fixture.key] = await seedFixture(fixture);
  const totalSender = seeded.totalsender;
  const pairSender = seeded.pairsender;
  const pairRecipient = seeded.pairrecipient;
  const crashSender = seeded.crashsender;
  const crashRecipient = seeded.crashrecipient;
  const totalRecipients = totalRecipientKeys.map((key) => seeded[key]);
  const idempotencySender = seeded.idempotencysender;
  await pool.query(`INSERT INTO afilli_wallets(user_id,balance)
    VALUES($1,1000),($2,1000),($3,100),($4,100),($5,0),($6,10),($7,10)`,
  [idempotencySender.id, totalSender.id, pairSender.id, crashSender.id, crashRecipient.id,
    seeded.in_sendera.id, seeded.in_senderb.id]);
  await successfulRequest(firstProcess, '/wallet/me?offset=0', totalSender.token, undefined);
  await successfulRequest(secondProcess, '/wallet/me?offset=0', pairSender.token, undefined);
  const pgInstances = await pool.query(`SELECT application_name FROM pg_stat_activity
    WHERE application_name=ANY($1::text[])`, [[firstProcess.appName, secondProcess.appName]]);
  assert.equal(new Set(pgInstances.rows.map((row) => row.application_name)).size, 2,
    'Both independent API processes must open their own PostgreSQL connections');

  const guardNames = await pool.query(`SELECT conname FROM pg_constraint
    WHERE conname=ANY($1::text[])`, [[
    'afilli_wallets_pkey',
    'afilli_wallet_nonnegative_balance',
  ]]);
  assert.deepEqual(new Set(guardNames.rows.map((row) => row.conname)), new Set([
    'afilli_wallets_pkey',
    'afilli_wallet_nonnegative_balance',
  ]), 'Wallet primary-key and nonnegative-balance constraints must exist in PostgreSQL.');
  const uniqueIndexes = await pool.query(`SELECT indexname FROM pg_indexes
    WHERE schemaname=current_schema() AND indexname=ANY($1::text[]) AND indexdef ILIKE '%UNIQUE%'`,
  [['afilli_wallet_transfer_sender_key', 'afilli_wallet_ledger_owner_key']]);
  assert.deepEqual(new Set(uniqueIndexes.rows.map((row) => row.indexname)), new Set([
    'afilli_wallet_transfer_sender_key',
    'afilli_wallet_ledger_owner_key',
  ]), 'Transfer and ledger idempotency must be enforced by unique database indexes.');
  const walletDefault = await pool.query(`SELECT column_default FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='afilli_wallets' AND column_name='balance'`);
  assert.equal(walletDefault.rows[0]?.column_default, '0', 'A newly created wallet must start at zero.');
  const notificationIndex = await pool.query(`SELECT 1 FROM pg_indexes
    WHERE schemaname=current_schema() AND tablename='social_notifications'
      AND indexname='social_notification_event' AND indexdef ILIKE '%UNIQUE%'`);
  assert.equal(notificationIndex.rowCount, 1, 'Transfer notifications must have database-level duplicate protection.');
  const transferLedgerLinks = await pool.query(`SELECT count(*)::int AS count FROM pg_constraint
    WHERE conrelid='afilli_wallet_transfers'::regclass
      AND confrelid='afilli_wallet_ledger'::regclass AND contype='f'`);
  assert.equal(transferLedgerLinks.rows[0].count, 2, 'Each transfer must reference both ledger rows.');

  // Two independent API processes race to create the same sender wallet.
  // The user row lock releases both requests together, so ON CONFLICT on the
  // wallet primary key must safely arbitrate the first insert.
  const coldSender = seeded.cold_sender;
  const coldRecipientA = seeded.cold_recipa;
  const coldRecipientB = seeded.cold_recipb;
  const coldIds = [coldSender.id, coldRecipientA.id, coldRecipientB.id];
  const coldBefore = await stateFor(coldSender.id, coldIds);
  assert.equal(coldBefore.wallets.every((wallet) => !wallet.wallet_exists), true);
  const coldAttempts = [
    { instance: firstProcess, token: coldSender.token, input: transferInput(coldRecipientA.id, 0) },
    { instance: secondProcess, token: coldSender.token, input: transferInput(coldRecipientB.id, 0) },
  ];
  const coldResults = await raceBehindAccountLock(coldSender.id, coldAttempts, [firstProcess, secondProcess]);
  assert.deepEqual(coldResults.map((item) => item.status), [409, 409]);
  assert.ok(coldResults.every((item) => item.data.code === 'INSUFFICIENT_AFFILLI'));
  assert.ok(coldResults.every((item) => item.data.error === 'Cüzdan bakiyen yetersiz.'),
    'Both API instances must return a clear insufficient-balance message.');
  const coldAfter = await stateFor(coldSender.id, coldIds);
  assert.equal(coldAfter.sender_balance, 0);
  assert.equal(coldAfter.total_balance, 0);
  assert.equal(coldAfter.transfer_count, 0);
  assert.equal(coldAfter.ledger_count, 0);
  assert.equal(coldAfter.notice_count, 0);
  assert.deepEqual(coldAfter.wallets.find((wallet) => wallet.id === coldSender.id), {
    id: coldSender.id, balance: 0, wallet_exists: true,
  });
  assert.ok(coldAfter.wallets
    .filter((wallet) => wallet.id !== coldSender.id)
    .every((wallet) => wallet.balance === 0 && !wallet.wallet_exists));
  assert.equal(coldAfter.wallets.filter((wallet) => wallet.wallet_exists).length, 1);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM afilli_wallets WHERE user_id=$1', [coldSender.id])).rows[0].count, 1);
  assert.equal(firstProcess.child.exitCode, null);
  assert.equal(secondProcess.child.exitCode, null);

  // Distinct funded senders concurrently send to one walletless recipient.
  // Both sends must land without duplicating the recipient wallet or losing
  // either credit; each transfer, ledger pair, and notification pair commits once.
  const inboundSenderA = seeded.in_sendera;
  const inboundSenderB = seeded.in_senderb;
  const inboundReceiver = seeded.in_receiver;
  const inboundIds = [inboundSenderA.id, inboundSenderB.id, inboundReceiver.id];
  const inboundBefore = await pool.query(`SELECT
      (SELECT count(*)::int FROM afilli_wallets WHERE user_id=ANY($1::text[])) AS wallet_count,
      (SELECT COALESCE(sum(balance),0)::int FROM afilli_wallets WHERE user_id=ANY($1::text[])) AS total_balance`,
  [inboundIds]);
  assert.equal(inboundBefore.rows[0].wallet_count, 2);
  assert.equal(inboundBefore.rows[0].total_balance, 20);
  const inboundAttempts = [
    { instance: firstProcess, token: inboundSenderA.token, input: transferInput(inboundReceiver.id, 10) },
    { instance: secondProcess, token: inboundSenderB.token, input: transferInput(inboundReceiver.id, 10) },
  ];
  const inboundResults = await raceBehindAccountLock(inboundReceiver.id, inboundAttempts, [firstProcess, secondProcess]);
  assert.deepEqual(inboundResults.map((item) => item.status), [201, 201]);
  assert.ok(inboundResults.every((item) => item.data.replayed === false && item.data.amount === 1 && item.data.balance === 9));
  const inboundAfter = await pool.query(`SELECT
      count(*) FILTER (WHERE w.user_id IS NOT NULL)::int AS wallet_count,
      COALESCE(sum(w.balance),0)::int AS total_balance,
      max(w.balance) FILTER (WHERE w.user_id=$2) AS receiver_balance,
      count(DISTINCT w.user_id)::int AS distinct_wallets,
      (SELECT count(*)::int FROM afilli_wallet_transfers WHERE sender_id=ANY($1::text[])) AS transfer_count,
      (SELECT count(*)::int FROM afilli_wallet_ledger WHERE user_id=ANY($1::text[])) AS ledger_count,
      (SELECT count(*)::int FROM social_notifications WHERE recipient_id=ANY($1::text[])
        AND kind='wallet_transfer') AS notice_count
    FROM unnest($1::text[]) AS ids(user_id)
    LEFT JOIN afilli_wallets w ON w.user_id=ids.user_id`,
  [inboundIds, inboundReceiver.id]);
  assert.deepEqual(inboundAfter.rows[0], {
    wallet_count: 3, total_balance: 20, receiver_balance: 2, distinct_wallets: 3,
    transfer_count: 2, ledger_count: 4, notice_count: 4,
  });
  const recipientNotices = await pool.query(`SELECT count(*)::int AS count FROM social_notifications
    WHERE recipient_id=$1 AND kind='wallet_transfer'`, [inboundReceiver.id]);
  assert.equal(recipientNotices.rows[0].count, 2);
  assert.equal(firstProcess.child.exitCode, null);
  assert.equal(secondProcess.child.exitCode, null);

  let idempotencyBalance = 1000;
  for (let index = 0; index < 4; index += 1) {
    const process = index % 2 === 0 ? firstProcess : secondProcess;
    const sent = await successfulRequest(process, '/wallet/transfers', idempotencySender.token,
      transferInput(pairRecipient.id, idempotencyBalance), 201);
    assert.equal(sent.balance, idempotencyBalance - 1);
    idempotencyBalance -= 1;
  }
  const idempotencyUserIds = [idempotencySender.id, pairRecipient.id];
  const idempotencyBeforeRace = await stateFor(idempotencySender.id, idempotencyUserIds);
  const idempotencyInput = transferInput(pairRecipient.id, idempotencyBalance);
  const idempotencyAttempts = [
    { instance: firstProcess, token: idempotencySender.token, input: idempotencyInput },
    { instance: secondProcess, token: idempotencySender.token, input: { ...idempotencyInput } },
  ];
  const idempotencyRace = await raceBehindWalletLock(
    idempotencySender.id, idempotencyBalance, idempotencyAttempts, [firstProcess, secondProcess],
  );
  assert.deepEqual(idempotencyRace.map((item) => item.status).sort(), [200, 201]);
  assert.equal(idempotencyRace.filter((item) => item.data.replayed === false).length, 1);
  assert.equal(idempotencyRace.filter((item) => item.data.replayed === true).length, 1);
  const idempotencyTransferId = idempotencyRace[0].data.transferId;
  assert.ok(idempotencyRace.every((item) => item.data.transferId === idempotencyTransferId));
  const idempotencyAfterRace = await stateFor(idempotencySender.id, idempotencyUserIds);
  assert.equal(idempotencyAfterRace.sender_balance, idempotencyBalance - 1);
  assert.equal(idempotencyAfterRace.transfer_count, idempotencyBeforeRace.transfer_count + 1);
  assert.equal(idempotencyAfterRace.ledger_count, idempotencyBeforeRace.ledger_count + 2);
  assert.equal(idempotencyAfterRace.notice_count, idempotencyBeforeRace.notice_count + 2);
  assert.equal(idempotencyAfterRace.total_balance, idempotencyBeforeRace.total_balance);
  const idempotencyRows = await pool.query(`SELECT id,amount,sender_id,recipient_id,idempotency_key
    FROM afilli_wallet_transfers WHERE sender_id=$1 AND idempotency_key=$2`,
  [idempotencySender.id, idempotencyInput.idempotencyKey]);
  assert.equal(idempotencyRows.rowCount, 1);
  assert.equal(idempotencyRows.rows[0].id, idempotencyTransferId);
  const idempotencyLedger = await pool.query(`SELECT user_id,entry_type,delta,reason
    FROM afilli_wallet_ledger WHERE reason=$1 ORDER BY entry_type`, [idempotencyTransferId]);
  assert.deepEqual(idempotencyLedger.rows, [
    { user_id: pairRecipient.id, entry_type: 'wallet_transfer_in', delta: 1, reason: idempotencyTransferId },
    { user_id: idempotencySender.id, entry_type: 'wallet_transfer_out', delta: -1, reason: idempotencyTransferId },
  ]);
  const idempotencyNotices = await pool.query(`SELECT event_key FROM social_notifications
    WHERE kind='wallet_transfer' AND event_key=ANY($1::text[]) ORDER BY event_key`,
  [[`wallet-transfer:${idempotencyTransferId}:recipient`, `wallet-transfer:${idempotencyTransferId}:sender`]]);
  assert.equal(idempotencyNotices.rowCount, 2);

  const overLimit = await request(firstProcess, '/wallet/transfers', idempotencySender.token,
    transferInput(pairRecipient.id, idempotencyBalance - 1));
  assert.equal(overLimit.status, 429);
  assert.equal(overLimit.data.code, 'WALLET_TRANSFER_RATE_LIMIT');
  assert.equal(overLimit.data.retryAt, await retryAtFor(idempotencySender.id, pairRecipient.id));
  assert.deepEqual(await stateFor(idempotencySender.id, idempotencyUserIds), idempotencyAfterRace);
  let totalBalance = 1000;
  for (let index = 0; index < 9; index += 1) {
    const process = index % 2 === 0 ? firstProcess : secondProcess;
    const sent = await successfulRequest(process, '/wallet/transfers', totalSender.token,
      transferInput(totalRecipients[index].id, totalBalance), 201);
    assert.equal(sent.balance, totalBalance - 1);
    totalBalance -= 1;
  }

  const totalUserIds = [totalSender.id, ...totalRecipients.map((item) => item.id)];
  const totalBeforeRace = await stateFor(totalSender.id, totalUserIds);
  const totalInputs = [
    { instance: firstProcess, token: totalSender.token, input: transferInput(totalRecipients[9].id, totalBalance) },
    { instance: secondProcess, token: totalSender.token, input: transferInput(totalRecipients[10].id, totalBalance) },
  ];
  const totalRace = await raceBehindWalletLock(totalSender.id, totalBalance, totalInputs, [firstProcess, secondProcess]);
  assert.deepEqual(totalRace.map((item) => item.status).sort(), [201, 429]);
  const totalWinnerIndex = totalRace.findIndex((item) => item.status === 201);
  const totalLoserIndex = totalRace.findIndex((item) => item.status === 429);
  const totalWinner = totalRace[totalWinnerIndex].data;
  const totalLimited = totalRace[totalLoserIndex].data;
  assert.equal(totalLimited.code, 'WALLET_TRANSFER_TOTAL_RATE_LIMIT');
  assert.equal(totalLimited.retryAt, await retryAtFor(totalSender.id));
  assert.ok(Date.parse(totalLimited.retryAt) >= Date.now() - 5000);
  const totalAfterRace = await stateFor(totalSender.id, totalUserIds);
  assert.equal(totalAfterRace.sender_balance, totalBalance - 1);
  assert.equal(totalAfterRace.transfer_count, 10);
  assert.equal(totalAfterRace.ledger_count, totalBeforeRace.ledger_count + 2);
  assert.equal(totalAfterRace.notice_count, totalBeforeRace.notice_count + 2);
  assert.equal(totalAfterRace.total_balance, totalBeforeRace.total_balance);
  assert.equal(totalAfterRace.wallets.find((item) => item.id === totalInputs[totalLoserIndex].input.recipientId)?.wallet_exists, false);
  assert.equal((await pool.query(`SELECT count(*)::int AS count FROM social_notifications
    WHERE recipient_id=$1 AND kind='wallet_transfer'`, [totalInputs[totalLoserIndex].input.recipientId])).rows[0].count, 0);

  const totalBeforeReplay = await stateFor(totalSender.id, totalUserIds);
  const totalReplay = await successfulRequest(totalInputs[totalWinnerIndex].instance === firstProcess ? secondProcess : firstProcess,
    '/wallet/transfers', totalSender.token, totalInputs[totalWinnerIndex].input, 200);
  assert.equal(totalReplay.replayed, true);
  assert.equal(totalReplay.transferId, totalWinner.transferId);
  assert.deepEqual(await stateFor(totalSender.id, totalUserIds), totalBeforeReplay);

  let pairBalance = 100;
  for (let index = 0; index < 4; index += 1) {
    const process = index % 2 === 0 ? firstProcess : secondProcess;
    const sent = await successfulRequest(process, '/wallet/transfers', pairSender.token,
      transferInput(pairRecipient.id, pairBalance), 201);
    assert.equal(sent.balance, pairBalance - 1);
    pairBalance -= 1;
  }
  const pairUserIds = [pairSender.id, pairRecipient.id];
  const pairBeforeRace = await stateFor(pairSender.id, pairUserIds);
  const pairInputs = [
    { instance: firstProcess, token: pairSender.token, input: transferInput(pairRecipient.id, pairBalance) },
    { instance: secondProcess, token: pairSender.token, input: transferInput(pairRecipient.id, pairBalance) },
  ];
  const pairRace = await raceBehindWalletLock(pairSender.id, pairBalance, pairInputs, [firstProcess, secondProcess]);
  assert.deepEqual(pairRace.map((item) => item.status).sort(), [201, 429]);
  const pairWinnerIndex = pairRace.findIndex((item) => item.status === 201);
  const pairWinner = pairRace[pairWinnerIndex].data;
  const pairLimited = pairRace.find((item) => item.status === 429).data;
  assert.equal(pairLimited.code, 'WALLET_TRANSFER_RATE_LIMIT');
  assert.equal(pairLimited.retryAt, await retryAtFor(pairSender.id, pairRecipient.id));
  assert.ok(Date.parse(pairLimited.retryAt) >= Date.now() - 5000);
  const pairAfterRace = await stateFor(pairSender.id, pairUserIds);
  assert.equal(pairAfterRace.sender_balance, pairBalance - 1);
  assert.equal(pairAfterRace.transfer_count, 5);
  assert.equal(pairAfterRace.ledger_count, pairBeforeRace.ledger_count + 2);
  assert.equal(pairAfterRace.notice_count, pairBeforeRace.notice_count + 2);
  assert.equal(pairAfterRace.total_balance, pairBeforeRace.total_balance);

  const pairBeforeReplay = await stateFor(pairSender.id, pairUserIds);
  const pairReplay = await successfulRequest(pairInputs[pairWinnerIndex].instance === firstProcess ? secondProcess : firstProcess,
    '/wallet/transfers', pairSender.token, pairInputs[pairWinnerIndex].input, 200);
  assert.equal(pairReplay.replayed, true);
  assert.equal(pairReplay.transferId, pairWinner.transferId);
  assert.deepEqual(await stateFor(pairSender.id, pairUserIds), pairBeforeReplay);

  const crashUserIds = [crashSender.id, crashRecipient.id];
  const crashInput = transferInput(crashRecipient.id, 100);
  const crashBefore = await stateFor(crashSender.id, crashUserIds);
  const lockClient = await pool.connect();
  let lockHeld = false;
  let lockClientReleased = false;
  try {
    await lockClient.query('BEGIN');
    lockHeld = true;
    await lockClient.query('SELECT balance FROM afilli_wallets WHERE user_id=$1 FOR UPDATE', [crashSender.id]);
    const interruptedResponse = Promise.allSettled([
      request(firstProcess, '/wallet/transfers', crashSender.token, crashInput),
    ]);
    const backendPid = await waitForProcessLockWait(firstProcess.appName);
    const processExit = once(firstProcess.child, 'exit');
    assert.equal(firstProcess.child.kill('SIGKILL'), true, 'The API process must still be alive at the lock wait.');
    const [, signal] = await processExit;
    assert.equal(signal, 'SIGKILL');
    await waitForBackendExit(firstProcess.appName, backendPid);

    // Release the test-held lock before awaiting the interrupted HTTP request.
    await lockClient.query('COMMIT');
    lockHeld = false;
    lockClient.release();
    lockClientReleased = true;

    const [interrupted] = await interruptedResponse;
    assert.equal(interrupted.status, 'rejected', 'A killed API process must not return a success response.');
  } finally {
    if (lockHeld) {
      try { await lockClient.query('ROLLBACK'); } catch { /* already committed or lost */ }
    }
    if (!lockClientReleased) lockClient.release();
  }

  assert.deepEqual(await stateFor(crashSender.id, crashUserIds), crashBefore,
    'A process killed while blocked on the wallet lock must leave every synthetic wallet record unchanged.');
  const recovered = await successfulRequest(secondProcess, '/wallet/transfers', crashSender.token, crashInput, 201);
  assert.equal(recovered.balance, 99);
  assert.equal(recovered.replayed, false);
  const crashAfterRetry = await stateFor(crashSender.id, crashUserIds);
  assert.equal(crashAfterRetry.sender_balance, 99);
  assert.equal(crashAfterRetry.total_balance, 100);
  assert.equal(crashAfterRetry.transfer_count, 1);
  assert.equal(crashAfterRetry.ledger_count, crashBefore.ledger_count + 2);
  assert.equal(crashAfterRetry.notice_count, crashBefore.notice_count + 2);
  assert.equal(crashAfterRetry.wallets.find((item) => item.id === crashRecipient.id)?.balance, 1);

  const retryReplay = await successfulRequest(secondProcess, '/wallet/transfers', crashSender.token, crashInput, 200);
  assert.equal(retryReplay.replayed, true);
  assert.equal(retryReplay.transferId, recovered.transferId);
  assert.deepEqual(await stateFor(crashSender.id, crashUserIds), crashAfterRetry,
    'Replaying the recovered request must not charge or notify twice.');

  console.log('PASS multi-instance wallet transfers: concurrent first transfers from a walletless account left one zero-balance wallet and no partial records; rate limits stayed atomic; interrupted requests rolled back and retried once.');
} finally {
  await Promise.allSettled(servers.map(stopProcess));
  const ids = fixtures.map((fixture) => fixture.id);
  try {
    await pool.query(`DELETE FROM social_notifications WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])`, [ids]);
    await pool.query(`DELETE FROM afilli_wallet_transfers WHERE sender_id=ANY($1::text[]) OR recipient_id=ANY($1::text[])`, [ids]);
    await pool.query('DELETE FROM afilli_wallet_ledger WHERE user_id=ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM afilli_wallets WHERE user_id=ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [ids]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [ids]);
    const leftovers = await pool.query(`SELECT
      (SELECT count(*)::int FROM social_notifications WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])) AS notifications,
      (SELECT count(*)::int FROM afilli_wallet_transfers WHERE sender_id=ANY($1::text[]) OR recipient_id=ANY($1::text[])) AS transfers,
      (SELECT count(*)::int FROM afilli_wallet_ledger WHERE user_id=ANY($1::text[])) AS ledger,
      (SELECT count(*)::int FROM afilli_wallets WHERE user_id=ANY($1::text[])) AS wallets,
      (SELECT count(*)::int FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])) AS sessions,
      (SELECT count(*)::int FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])) AS accounts,
      (SELECT count(*)::int FROM community_users WHERE id=ANY($1::text[])) AS users`, [ids]);
    assert.deepEqual(leftovers.rows[0], {
      notifications: 0, transfers: 0, ledger: 0, wallets: 0, sessions: 0, accounts: 0, users: 0,
    }, 'Synthetic transfer fixtures must be fully removed after the test.');
  } finally {
    await pool.end();
  }
}
