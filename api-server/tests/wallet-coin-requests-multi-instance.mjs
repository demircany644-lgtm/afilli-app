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
  throw new Error('Coin request integration tests are restricted to the development database.');
}

const tag = randomUUID().replaceAll('-', '');
const fixtures = [
  { key: 'admin', role: 'admin', verified: true },
  { key: 'owner', role: 'user', verified: true },
  { key: 'reject_owner', role: 'user', verified: true },
  { key: 'reason_owner', role: 'user', verified: true },
  { key: 'race_owner', role: 'user', verified: true },
  { key: 'self_admin', role: 'admin', verified: true },
  { key: 'unverified', role: 'user', verified: false },
  { key: 'other', role: 'user', verified: true },
].map((item) => ({
  ...item,
  id: `af_coinreq_${tag}_${item.key}`,
  email: `coin-request-${item.key}-${tag}@example.com`,
  nickname: `Synthetic ${item.key} ${tag.slice(0, 6)}`,
}));
const byKey = Object.fromEntries(fixtures.map((item) => [item.key, item]));
const apiDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const processServerPath = fileURLToPath(new URL('./wallet-transfer-process-server.mjs', import.meta.url));
const servers = [];
const checks = [];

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
  const child = spawn(process.execPath, ['--import', 'tsx', processServerPath], {
    cwd: apiDir,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      WALLET_TRANSFER_TEST_PORT: String(port),
      PGAPPNAME: `coinreq_${tag.slice(0, 8)}_${label}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const ready = new Promise((resolveReady, rejectReady) => {
    const timeout = setTimeout(() => rejectReady(new Error(`Coin request API did not start on ${port}. ${output}`)), 20_000);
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
      rejectReady(new Error(`Coin request API exited before readiness (${code ?? signal}). ${output}`));
    });
  });
  const instance = { port, base: `http://127.0.0.1:${port}/api`, child };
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

async function request(server, path, token, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(server.base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : null };
}

async function expect(server, path, token, body, status, method) {
  const result = await request(server, path, token, body, method);
  assert.equal(result.status, status, `${method ?? (body === undefined ? 'GET' : 'POST')} ${path}: ${result.status} ${result.data?.error ?? ''}`);
  checks.push(`${path} -> ${status}`);
  return result.data;
}

async function seed(fixture) {
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [fixture.id, fixture.nickname]);
  await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified)
    VALUES($1,$2,NULL,$3,$4)`, [fixture.id, fixture.email, fixture.role, fixture.verified]);
  const token = sessionSecret();
  await pool.query(`INSERT INTO afilli_auth_sessions(token_hash,user_id,expires_at)
    VALUES($1,$2,now()+interval '1 hour')`, [digest(token), fixture.id]);
  fixture.token = token;
}

async function balance(userId) {
  const result = await pool.query('SELECT coalesce((SELECT balance FROM afilli_wallets WHERE user_id=$1),0)::int AS balance', [userId]);
  return result.rows[0].balance;
}

try {
  for (const fixture of fixtures) await seed(fixture);
  const [first, second] = await Promise.all([startProcess('one'), startProcess('two')]);
  const owner = byKey.owner;
  const admin = byKey.admin;
  const requestKey = randomUUID();
  const body = { requestedAmount: 120, idempotencyKey: requestKey };

  await expect(first, '/wallet/coin-credit-requests', null, undefined, 401);
  const duplicateSubmissions = await Promise.all([
    request(first, '/wallet/coin-credit-requests', owner.token, body),
    request(second, '/wallet/coin-credit-requests', owner.token, body),
  ]);
  assert.deepEqual(duplicateSubmissions.map((item) => item.status).sort(), [200, 201]);
  assert.equal(duplicateSubmissions[0].data.id, duplicateSubmissions[1].data.id);
  assert.equal(duplicateSubmissions.filter((item) => item.data.replayed).length, 1);
  checks.push('two API instances created one idempotent request');
  const requestId = duplicateSubmissions[0].data.id;
  assert.equal(await balance(owner.id), 0, 'A request must not credit before approval.');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM afilli_wallet_ledger WHERE user_id=$1', [owner.id])).rows[0].n, 0);

  await expect(first, '/wallet/coin-credit-requests', owner.token,
    { requestedAmount: 50, idempotencyKey: randomUUID() }, 409);
  await expect(first, `/admin/wallet-coin-requests?status=pending`, owner.token, undefined, 403);
  await expect(first, `/admin/wallet-coin-requests/${requestId}/approve`, owner.token, {}, 403);
  const privateRequests = await expect(second, '/wallet/coin-credit-requests', byKey.other.token, undefined, 200);
  assert.equal(privateRequests.items.length, 0, 'A user must not see another account’s request.');

  const originalEmail = owner.email;
  await pool.query('UPDATE afilli_auth_accounts SET email=$2 WHERE user_id=$1', [owner.id, `changed-${originalEmail}`]);
  const adminQueue = await expect(first, '/admin/wallet-coin-requests?status=pending', admin.token, undefined, 200);
  const queuedRequest = adminQueue.items.find((item) => item.id === requestId);
  assert.equal(queuedRequest?.emailSnapshot, originalEmail);
  assert.equal(queuedRequest?.userNickname, owner.nickname);

  const approved = await Promise.all([
    request(first, `/admin/wallet-coin-requests/${requestId}/approve`, admin.token, {}),
    request(second, `/admin/wallet-coin-requests/${requestId}/approve`, admin.token, {}),
  ]);
  assert.deepEqual(approved.map((item) => item.status), [200, 200]);
  assert.equal(approved.filter((item) => item.data.replayed).length, 1);
  assert.equal(approved[0].data.ledgerId, approved[1].data.ledgerId);
  checks.push('two API instances approved one request and shared one ledger record');
  assert.equal(await balance(owner.id), 120, 'Approval must credit the stable user ID exactly once.');
  const creditRows = await pool.query(
    `SELECT id,entry_type,delta,actor_id,reason FROM afilli_wallet_ledger
     WHERE user_id=$1 AND idempotency_key=$2`,
    [owner.id, `coin-credit-request:${requestId}`],
  );
  assert.equal(creditRows.rowCount, 1);
  assert.equal(creditRows.rows[0].entry_type, 'admin_credit');
  assert.equal(creditRows.rows[0].delta, 120);
  assert.equal(approved[0].data.ledgerId, creditRows.rows[0].id);
  const approvalAudits = await pool.query(
    `SELECT count(*)::int AS n FROM admin_audit
     WHERE actor_id=$1 AND target_type='coin_credit_request' AND target_id=$2 AND action='wallet.coin_request.approve'`,
    [admin.id, requestId],
  );
  assert.equal(approvalAudits.rows[0].n, 1);
  const approvalNotification = (await pool.query(
    `SELECT count(*)::int AS count,min(notification_body) AS body
     FROM social_notifications
     WHERE recipient_id=$1 AND kind='wallet_coin_request'
       AND event_key=$2`,
    [owner.id, `wallet-coin-request:${requestId}:decision`],
  )).rows[0];
  assert.equal(approvalNotification.count, 1, 'Concurrent approval retries must create one durable notification.');
  assert.equal(approvalNotification.body, 'Coin talebin onaylandı: 120 Afilli hesabına eklendi.');
  const ownerNotifications = await expect(second, '/wallet/coin-credit-requests/notifications', owner.token, undefined, 200);
  assert.equal(ownerNotifications.unreadCount, 1);
  assert.equal(ownerNotifications.items.length, 1);
  assert.deepEqual(ownerNotifications.items[0], {
    id: ownerNotifications.items[0].id,
    decision: 'approved',
    requestedAmount: 120,
    body: approvalNotification.body,
    read: false,
    createdAt: ownerNotifications.items[0].createdAt,
  });
  const privateNotifications = await expect(first, '/wallet/coin-credit-requests/notifications', byKey.other.token, undefined, 200);
  assert.equal(privateNotifications.items.length, 0, 'Decision notifications must be scoped to the stable account ID.');
  const generalInbox = await expect(second, '/social-notifications', owner.token, undefined, 200);
  assert.equal(generalInbox.length, 0, 'Coin decision notices must stay in the Wallet and not enter unrelated inbox categories.');
  await expect(second, `/wallet/coin-credit-requests/notifications/${ownerNotifications.items[0].id}/read`,
    byKey.other.token, undefined, 404, 'PATCH');
  await expect(first, `/wallet/coin-credit-requests/notifications/${ownerNotifications.items[0].id}/read`,
    owner.token, undefined, 204, 'PATCH');
  const readApprovalNotifications = await expect(second, '/wallet/coin-credit-requests/notifications', owner.token, undefined, 200);
  assert.equal(readApprovalNotifications.unreadCount, 0);
  assert.equal(readApprovalNotifications.items[0].read, true);
  assert.equal(await balance(owner.id), 120, 'Reading the notification must not alter the approved credit.');
  await expect(second, `/admin/wallet-coin-requests/${requestId}/reject`, admin.token, {}, 409);
  const ownerHistory = await expect(second, '/wallet/coin-credit-requests', owner.token, undefined, 200);
  assert.equal(ownerHistory.items[0].status, 'approved');
  assert.equal(ownerHistory.items[0].emailSnapshot, originalEmail);

  const rejectedOwner = byKey.reject_owner;
  const rejectBody = { requestedAmount: 45, idempotencyKey: randomUUID() };
  const rejectRequest = await expect(first, '/wallet/coin-credit-requests', rejectedOwner.token, rejectBody, 201);
  const rejected = await Promise.all([
    request(first, `/admin/wallet-coin-requests/${rejectRequest.id}/reject`, admin.token, {}),
    request(second, `/admin/wallet-coin-requests/${rejectRequest.id}/reject`, admin.token, {}),
  ]);
  assert.deepEqual(rejected.map((item) => item.status), [200, 200]);
  assert.equal(rejected.filter((item) => item.data.replayed).length, 1);
  assert.ok(rejected.every((item) => item.data.status === 'rejected'));
  assert.ok(rejected.every((item) => item.data.decisionReason === null));
  assert.equal(await balance(rejectedOwner.id), 0);
  assert.equal((await pool.query(
    `SELECT count(*)::int AS n FROM afilli_wallet_ledger
     WHERE user_id=$1 AND idempotency_key=$2`,
    [rejectedOwner.id, `coin-credit-request:${rejectRequest.id}`],
  )).rows[0].n, 0);
  const rejectionAudits = await pool.query(
    `SELECT count(*)::int AS n FROM admin_audit
     WHERE actor_id=$1 AND target_type='coin_credit_request' AND target_id=$2 AND action='wallet.coin_request.reject'`,
    [admin.id, rejectRequest.id],
  );
  assert.equal(rejectionAudits.rows[0].n, 1);
  const rejectionNotification = (await pool.query(
    `SELECT count(*)::int AS count,min(notification_body) AS body
     FROM social_notifications
     WHERE recipient_id=$1 AND kind='wallet_coin_request'
       AND event_key=$2`,
    [rejectedOwner.id, `wallet-coin-request:${rejectRequest.id}:decision`],
  )).rows[0];
  assert.equal(rejectionNotification.count, 1, 'Concurrent rejection retries must create one durable notification.');
  assert.equal(rejectionNotification.body, 'Coin talebin reddedildi: 45 Afilli.');
  const rejectedNotifications = await expect(second, '/wallet/coin-credit-requests/notifications', rejectedOwner.token, undefined, 200);
  assert.equal(rejectedNotifications.unreadCount, 1);
  assert.equal(rejectedNotifications.items[0].decision, 'rejected');
  assert.equal(rejectedNotifications.items[0].requestedAmount, 45);
  assert.equal(rejectedNotifications.items[0].body, rejectionNotification.body);
  assert.equal(await balance(rejectedOwner.id), 0, 'A rejection notification must not create a wallet credit.');
  const rejectedHistory = await expect(second, '/wallet/coin-credit-requests', rejectedOwner.token, undefined, 200);
  assert.equal(rejectedHistory.items[0].decisionReason, null);
  checks.push('rejection replayed without any wallet or ledger change');

  const reasonOwner = byKey.reason_owner;
  const reasonRequest = await expect(first, '/wallet/coin-credit-requests', reasonOwner.token,
    { requestedAmount: 59, idempotencyKey: randomUUID() }, 201);
  const rejectPath = `/admin/wallet-coin-requests/${reasonRequest.id}/reject`;
  await expect(first, rejectPath, admin.token, { reason: 'no' }, 400);
  await expect(first, rejectPath, admin.token, { reason: 'x'.repeat(301) }, 400);
  assert.equal((await pool.query(
    'SELECT status FROM afilli_coin_credit_requests WHERE id=$1', [reasonRequest.id],
  )).rows[0].status, 'pending', 'Invalid reason must not decide the request.');
  const visibleReason = 'Ret gerekçesi açıklaması.'.padEnd(300, 'ğ');
  assert.equal(visibleReason.length, 300);
  const explainedRejections = await Promise.all([
    request(first, rejectPath, admin.token, { reason: visibleReason }),
    request(second, rejectPath, admin.token, { reason: visibleReason }),
  ]);
  assert.deepEqual(explainedRejections.map((item) => item.status), [200, 200]);
  assert.equal(explainedRejections.filter((item) => item.data.replayed).length, 1);
  assert.ok(explainedRejections.every((item) => item.data.decisionReason === visibleReason));
  const reasonHistory = await expect(second, '/wallet/coin-credit-requests', reasonOwner.token, undefined, 200);
  assert.equal(reasonHistory.items[0].decisionReason, visibleReason, 'The user must receive the stored explanation.');
  const repeatedReason = await expect(first, rejectPath, admin.token, { reason: visibleReason }, 200);
  assert.equal(repeatedReason.replayed, true);
  await expect(second, rejectPath, admin.token, { reason: 'Different explanation.' }, 409);
  await expect(second, `/admin/wallet-coin-requests/${reasonRequest.id}/approve`, admin.token, undefined, 409, 'POST');
  const decidedRow = (await pool.query(
    'SELECT status,decision_reason AS "decisionReason" FROM afilli_coin_credit_requests WHERE id=$1',
    [reasonRequest.id],
  )).rows[0];
  assert.deepEqual(decidedRow, { status: 'rejected', decisionReason: visibleReason });
  const reasonAudit = await pool.query(
    `SELECT reason,changes->>'decisionReason' AS "decisionReason"
     FROM admin_audit
     WHERE actor_id=$1 AND target_type='coin_credit_request' AND target_id=$2
       AND action='wallet.coin_request.reject'`,
    [admin.id, reasonRequest.id],
  );
  assert.equal(reasonAudit.rowCount, 1);
  assert.equal(reasonAudit.rows[0].reason, visibleReason);
  assert.equal(reasonAudit.rows[0].decisionReason, visibleReason);
  assert.equal(await balance(reasonOwner.id), 0);
  const reasonNotifications = await expect(second, '/wallet/coin-credit-requests/notifications', reasonOwner.token, undefined, 200);
  assert.equal(reasonNotifications.unreadCount, 1);
  assert.equal(reasonNotifications.items[0].body, 'Coin talebin reddedildi: 59 Afilli.');
  assert.equal(reasonNotifications.items[0].body.includes(visibleReason), false,
    'A notification should explain the outcome and amount without duplicating the private reason.');
  checks.push('optional rejection explanation was stored, shown to the user, and idempotent across instances');

  const raceOwner = byKey.race_owner;
  const raceRequest = await expect(first, '/wallet/coin-credit-requests', raceOwner.token,
    { requestedAmount: 31, idempotencyKey: randomUUID() }, 201);
  const conflicting = await Promise.all([
    request(first, `/admin/wallet-coin-requests/${raceRequest.id}/approve`, admin.token, {}),
    request(second, `/admin/wallet-coin-requests/${raceRequest.id}/reject`, admin.token, {}),
  ]);
  assert.deepEqual(conflicting.map((item) => item.status).sort(), [200, 409]);
  const raceRow = (await pool.query(
    'SELECT status,ledger_id FROM afilli_coin_credit_requests WHERE id=$1', [raceRequest.id],
  )).rows[0];
  const raceCredits = (await pool.query(
    `SELECT count(*)::int AS n FROM afilli_wallet_ledger
     WHERE user_id=$1 AND idempotency_key=$2 AND entry_type='admin_credit'`,
    [raceOwner.id, `coin-credit-request:${raceRequest.id}`],
  )).rows[0].n;
  assert.equal(raceCredits, raceRow.status === 'approved' ? 1 : 0);
  assert.equal(await balance(raceOwner.id), raceRow.status === 'approved' ? 31 : 0);
  assert.equal((await pool.query(
    `SELECT count(*)::int AS n FROM admin_audit
     WHERE target_type='coin_credit_request' AND target_id=$1
       AND action IN ('wallet.coin_request.approve','wallet.coin_request.reject')`,
    [raceRequest.id],
  )).rows[0].n, 1);
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM social_notifications
    WHERE recipient_id=$1 AND kind='wallet_coin_request'
      AND event_key=$2`, [raceOwner.id, `wallet-coin-request:${raceRequest.id}:decision`])).rows[0].n, 1);
  checks.push('concurrent approve/reject settled once across two API instances');

  const selfAdmin = byKey.self_admin;
  const selfRequest = await expect(first, '/wallet/coin-credit-requests', selfAdmin.token,
    { requestedAmount: 10, idempotencyKey: randomUUID() }, 201);
  await expect(second, `/admin/wallet-coin-requests/${selfRequest.id}/approve`, selfAdmin.token, {}, 403);
  assert.equal((await pool.query('SELECT status FROM afilli_coin_credit_requests WHERE id=$1', [selfRequest.id])).rows[0].status, 'pending');

  await expect(first, '/wallet/coin-credit-requests', byKey.unverified.token,
    { requestedAmount: 10, idempotencyKey: randomUUID() }, 403);
  await expect(first, '/wallet/coin-credit-requests', owner.token,
    { requestedAmount: 100001, idempotencyKey: randomUUID() }, 400);
  await expect(first, '/wallet/coin-credit-requests', owner.token,
    { requestedAmount: 121, idempotencyKey: requestKey }, 409);

  const allRequests = await expect(first, '/admin/wallet-coin-requests?status=all', admin.token, undefined, 200);
  assert.equal(allRequests.items[0].status, 'pending', 'Pending requests must be ordered before completed requests.');
  const pendingOnly = await expect(first, '/admin/wallet-coin-requests?status=pending', admin.token, undefined, 200);
  assert.ok(pendingOnly.items.every((item) => item.status === 'pending'));
  const approvedOnly = await expect(first, '/admin/wallet-coin-requests?status=approved', admin.token, undefined, 200);
  assert.ok(approvedOnly.items.length > 0 && approvedOnly.items.every((item) => item.status === 'approved'));
  assert.ok(approvedOnly.items.some((item) => item.id === requestId));
  const rejectedOnly = await expect(first, '/admin/wallet-coin-requests?status=rejected', admin.token, undefined, 200);
  assert.ok(rejectedOnly.items.length > 0 && rejectedOnly.items.every((item) => item.status === 'rejected'));
  checks.push('admin queue filters pending, approved, and rejected requests and includes the account name');

  await pool.query(`INSERT INTO afilli_coin_credit_requests
    (user_id,email_snapshot,requested_amount,idempotency_key,status,decided_at,decided_by)
    SELECT $1,$2,1,'pagination-'||$3||'-'||n::text,'rejected',now(),$4
    FROM generate_series(1,21) AS sequence(n)`,
  [owner.id, originalEmail, tag, admin.id]);
  const ownerFirstPage = await expect(first, '/wallet/coin-credit-requests?offset=0', owner.token, undefined, 200);
  const ownerSecondPage = await expect(second, '/wallet/coin-credit-requests?offset=20', owner.token, undefined, 200);
  assert.equal(ownerFirstPage.items.length, 20);
  assert.equal(ownerFirstPage.total, 22);
  assert.equal(ownerFirstPage.nextOffset, 20);
  assert.equal(ownerSecondPage.items.length, 2);
  assert.equal(ownerSecondPage.nextOffset, null);
  assert.equal(new Set([...ownerFirstPage.items, ...ownerSecondPage.items].map((item) => item.id)).size, 22);

  const adminFirstPage = await expect(first, '/admin/wallet-coin-requests?status=rejected&offset=0', admin.token, undefined, 200);
  const adminSecondPage = await expect(second, '/admin/wallet-coin-requests?status=rejected&offset=20', admin.token, undefined, 200);
  assert.equal(adminFirstPage.items.length, 20);
  assert.equal(adminFirstPage.nextOffset, 20);
  assert.ok(adminSecondPage.items.length > 0 && adminSecondPage.items.length < 20);
  assert.equal(adminSecondPage.nextOffset, null);
  assert.ok([...adminFirstPage.items, ...adminSecondPage.items].every((item) => item.status === 'rejected'));
  assert.equal(
    new Set([...adminFirstPage.items, ...adminSecondPage.items].map((item) => item.id)).size,
    adminFirstPage.total,
  );
  checks.push('user and administrator history pagination covers every row without skipping or repeating requests');

  console.log(`PASS ${checks.length} multi-instance Coin request checks: verified-email request, stable User ID, request idempotency, role gates, atomic one-credit approval, no-credit rejection, racing decisions, admin audit, and pending-first queue.`);
} finally {
  for (const server of servers) await stopProcess(server);
  const ids = fixtures.map((fixture) => fixture.id);
  await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[]) OR target_id=ANY($1::text[])', [ids]);
  await pool.query('DELETE FROM afilli_coin_credit_requests WHERE user_id=ANY($1::text[])', [ids]);
  await pool.query('DELETE FROM social_notifications WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])', [ids]);
  const remainingNotifications = await pool.query(`SELECT count(*)::int AS count FROM social_notifications
    WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])`, [ids]);
  assert.equal(remainingNotifications.rows[0].count, 0, 'Synthetic Coin decision notifications must be removed by test cleanup.');
  await pool.query('DELETE FROM afilli_wallet_owned_items WHERE user_id=ANY($1::text[])', [ids]);
  await pool.query('DELETE FROM afilli_wallet_ledger WHERE user_id=ANY($1::text[])', [ids]);
  await pool.query('DELETE FROM afilli_wallets WHERE user_id=ANY($1::text[])', [ids]);
  await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [ids]);
  await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [ids]);
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [ids]);
  await pool.end();
}
