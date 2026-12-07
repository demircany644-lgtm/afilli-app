import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { digest, sessionSecret } from '../src/lib/auth-crypto.ts';
import { assertDevelopmentDatabaseTarget } from '../tools/development-db-guard.ts';

assertDevelopmentDatabaseTarget('Synthetic multi-instance room history checks');

const tag = randomUUID().replaceAll('-', '');
const actorId = `synthetic-room-history-${tag}-admin`;
const managerId = `synthetic-room-history-${tag}-management`;
const userId = `synthetic-room-history-${tag}-user`;
const userIds = [actorId, managerId, userId];
const emails = userIds.map((id) => `${id}@example.invalid`);
const roomId = randomUUID();
const otherRoomId = randomUUID();
const workspaceRoomId = randomUUID();
const auditIds = [];
const servers = [];
const apiDir = dirname(dirname(fileURLToPath(import.meta.url)));
const processServerPath = fileURLToPath(new URL('./chat-room-history-process-server.mjs', import.meta.url));
const scope = `action=community_chat.room_close&startDate=2030-04-05&endDate=2030-04-05`;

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
  const appName = `roomhist_${tag.slice(0, 8)}_${label}`;
  const child = spawn(process.execPath, ['--import', 'tsx', processServerPath], {
    cwd: apiDir,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      CHAT_ROOM_HISTORY_TEST_PORT: String(port),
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

async function request(instance, path, token) {
  const response = await fetch(instance.base + path, {
    headers: {
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : null };
}

async function waitForAuditLockWaiters(appNames, expectedCount = appNames.length, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await pool.query(`SELECT application_name, pid FROM pg_stat_activity
      WHERE application_name=ANY($1::text[]) AND state='active' AND wait_event_type='Lock'
        AND query ILIKE '%FROM admin_audit a%'`, [appNames]);
    const waiting = new Set(result.rows.map((row) => row.application_name));
    if (result.rows.length >= expectedCount && appNames.every((name) => waiting.has(name))) return result.rows;
    await sleep(25);
  }
  throw new Error(`${expectedCount} API history reads did not reach the held audit-table lock: ${appNames.join(', ')}`);
}

async function waitForAuthSessionLockWaiters(appName, expectedCount = 1, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await pool.query(`SELECT pid FROM pg_stat_activity
      WHERE application_name=$1 AND state='active' AND wait_event_type='Lock'
        AND query ILIKE '%FROM afilli_auth_sessions s%' ORDER BY pid`, [appName]);
    const pids = result.rows.map((row) => String(row.pid));
    if (pids.length >= expectedCount) return pids.slice(0, expectedCount);
    await sleep(25);
  }
  throw new Error(`API process did not reach ${expectedCount} held auth-session locks: ${appName}`);
}

async function waitForRoomReadLockWaiter(appName, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await pool.query(`SELECT pid FROM pg_stat_activity
      WHERE application_name=$1 AND state='active' AND wait_event_type='Lock'
        AND query ILIKE '%FROM community_chat_rooms%' ORDER BY pid`, [appName]);
    if (result.rows.length) return String(result.rows[0].pid);
    await sleep(25);
  }
  throw new Error(`API process did not reach a room read blocked by the test lock: ${appName}`);
}

async function interruptRoomRead(instance, path, token, label) {
  const lockClient = await pool.connect();
  let lockOpen = false;
  try {
    await lockClient.query('BEGIN');
    lockOpen = true;
    await lockClient.query('LOCK TABLE community_chat_rooms IN ACCESS EXCLUSIVE MODE');
    const pendingRead = request(instance, path, token);
    const blockedPid = await waitForRoomReadLockWaiter(instance.appName);
    const termination = await pool.query('SELECT pg_terminate_backend($1::integer) AS terminated', [blockedPid]);
    assert.equal(termination.rows[0].terminated, true, `${label}: terminate the blocked API database connection.`);
    const interruptedRead = await pendingRead;
    assert.equal(interruptedRead.status, 500, `${label}: a database interruption must fail the request.`);
    assert.deepEqual(interruptedRead.data, { error: 'İşlem tamamlanamadı. Tekrar dene.' },
      `${label}: return only a generic error, never room or private-message data.`);
    assert.equal(instance.child.exitCode, null, `${label}: the API process must stay alive.`);

    await lockClient.query('ROLLBACK');
    lockOpen = false;
    return await request(instance, path, token);
  } finally {
    if (lockOpen) await lockClient.query('ROLLBACK').catch(() => {});
    lockClient.release();
  }
}

async function addAudit(index, targetRoom = roomId, action = 'community_chat.room_close', timestampOffset = index, client = pool) {
  const id = randomUUID();
  auditIds.push(id);
  await client.query(`INSERT INTO admin_audit(id,actor_id,action,target_type,target_id,reason,changes,created_at)
    VALUES($1,$2,$3,'community_chat_room',$4,'Synthetic multi-instance history',
      '{}'::jsonb,'2030-04-05T06:07:08.123000Z'::timestamptz+$5*interval '1 microsecond')`,
  [id, actorId, action, targetRoom, timestampOffset]);
  return id;
}

const accounts = [
  { id: actorId, email: emails[0], role: 'admin' },
  { id: managerId, email: emails[1], role: 'management' },
  { id: userId, email: emails[2], role: 'user' },
];
const tokens = {};
let fixturesCreated = false;

try {
  const [first, second] = await Promise.all([startProcess('one'), startProcess('two')]);
  assert.notEqual(first.child.pid, second.child.pid, 'API instances must be separate operating-system processes.');

  fixturesCreated = true;
  for (const account of accounts) {
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$1)', [account.id]);
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified)
      VALUES($1,$2,NULL,$3,true)`, [account.id, account.email, account.role]);
    const token = sessionSecret();
    await pool.query(`INSERT INTO afilli_auth_sessions(token_hash,user_id,access_mode,expires_at)
      VALUES($1,$2,'normal',now()+interval '1 hour')`, [digest(token), account.id]);
    tokens[account.role] = token;
  }
  await pool.query(`INSERT INTO community_chat_rooms(id,owner_id,title,closed_at,archived_at)
    VALUES($1,$2,$3,now(),now())`, [roomId, actorId, `Synthetic archived room ${tag.slice(0, 8)}`]);
  await pool.query(`INSERT INTO community_chat_rooms(id,title,closed_at,archived_at)
    VALUES($1,'Synthetic cursor scope',now(),now())`, [otherRoomId]);
  await pool.query(`INSERT INTO community_chat_rooms(id,owner_id,title)
    VALUES($1,$2,$3)`, [workspaceRoomId, actorId, `Synthetic workspace ${tag.slice(0, 8)}`]);
  await pool.query(`INSERT INTO chat_room_private_messages(room_id,sender_id,recipient_id,client_id,body)
    VALUES($1,$2,$3,$4,$5)`,
  [workspaceRoomId, managerId, userId, randomUUID(), `Synthetic private message ${tag.slice(0, 8)}`]);

  const expected = [];
  for (let index = 0; index < 26; index += 1) expected.unshift(await addAudit(index));
  const unrelated = await addAudit(100, otherRoomId);

  // Touch both processes and verify they each opened their own connection to
  // the same PostgreSQL database, identified by the unique PGAPPNAME values.
  const [firstPage, firstSecondPage] = await Promise.all([
    request(first, `/community-chat/rooms/${roomId}/history?${scope}`, tokens.admin),
    request(second, `/community-chat/rooms/${roomId}/history?${scope}`, tokens.admin),
  ]);
  assert.deepEqual([firstPage.status, firstSecondPage.status], [200, 200]);
  const pgConnections = await pool.query(`SELECT DISTINCT application_name FROM pg_stat_activity
    WHERE application_name=ANY($1::text[])`, [[first.appName, second.appName]]);
  assert.deepEqual(new Set(pgConnections.rows.map((row) => row.application_name)), new Set([first.appName, second.appName]),
    'Both independent API processes must connect to the shared development database.');

  const tiedAuditCount = 47;
  const tiedAuditIds = [];
  for (let index = 0; index < tiedAuditCount; index += 1) {
    tiedAuditIds.push(await addAudit(index, roomId, 'community_chat.room_archive', 50));
  }
  const tiedTimestampCount = await pool.query(`SELECT count(*)::int AS rows,
      count(DISTINCT created_at)::int AS timestamps
    FROM admin_audit WHERE id=ANY($1::uuid[])`, [tiedAuditIds]);
  assert.deepEqual(tiedTimestampCount.rows[0], { rows: tiedAuditCount, timestamps: 1 },
    'All same-room tie-breaker fixtures must share one database timestamp.');
  const tiedExpected = [...tiedAuditIds].sort().reverse();
  const tiedScope = 'action=community_chat.room_archive&startDate=2030-04-05&endDate=2030-04-05';
  const tiedFirstPages = await Promise.all([
    request(first, `/community-chat/rooms/${roomId}/history?${tiedScope}`, tokens.admin),
    request(second, `/community-chat/rooms/${roomId}/history?${tiedScope}`, tokens.management),
  ]);
  assert.deepEqual(tiedFirstPages.map((result) => result.status), [200, 200]);
  assert.deepEqual(tiedFirstPages.map((result) => result.data.items.map((row) => row.id)),
    [tiedExpected.slice(0, 20), tiedExpected.slice(0, 20)],
    'Equal-timestamp page one must use the same descending UUID order in both API processes.');
  assert.equal(tiedFirstPages[0].data.nextCursor, tiedFirstPages[1].data.nextCursor,
    'Both processes must create the same cursor for an equal-timestamp page boundary.');
  const tiedPages = [...tiedFirstPages[0].data.items];
  let tiedCursor = tiedFirstPages[0].data.nextCursor;
  let tiedPageNumber = 1;
  while (tiedCursor) {
    const tiedPageRequests = await Promise.all([
      request(first, `/community-chat/rooms/${roomId}/history?${tiedScope}&cursor=${encodeURIComponent(tiedCursor)}`, tokens.admin),
      request(second, `/community-chat/rooms/${roomId}/history?${tiedScope}&cursor=${encodeURIComponent(tiedCursor)}`, tokens.management),
    ]);
    assert.deepEqual(tiedPageRequests.map((result) => result.status), [200, 200]);
    const pageIds = tiedPageRequests.map((result) => result.data.items.map((row) => row.id));
    assert.deepEqual(pageIds[0], pageIds[1],
      `Equal-timestamp page ${tiedPageNumber + 1} must be identical across API processes.`);
    assert.equal(tiedPageRequests[0].data.nextCursor, tiedPageRequests[1].data.nextCursor,
      `Equal-timestamp page ${tiedPageNumber + 1} must produce the same next cursor across API processes.`);
    tiedPages.push(...tiedPageRequests[0].data.items);
    tiedCursor = tiedPageRequests[0].data.nextCursor;
    tiedPageNumber += 1;
  }
  assert.deepEqual(tiedPages.map((row) => row.id), tiedExpected,
    'Cursor pagination must return every equal-timestamp audit row once in descending UUID order.');
  assert.equal(new Set(tiedPages.map((row) => row.id)).size, tiedAuditCount,
    'Equal-timestamp cursor pages must contain no duplicate audit rows.');
  assert.equal(tiedPageNumber, 3, 'The equal-timestamp fixture must span three cursor pages.');

  // Exercise database failures after authentication, while workspace and
  // private-message reads are actually waiting on their room lookup.
  const workspacePath = `/community-chat/rooms/${workspaceRoomId}/workspace`;
  const recoveredWorkspace = await interruptRoomRead(second, workspacePath, tokens.management, 'Room workspace');
  assert.equal(recoveredWorkspace.status, 200, 'The same API process must recover and serve the workspace.');
  assert.equal(recoveredWorkspace.data.roomId, workspaceRoomId);
  assert.equal(recoveredWorkspace.data.title, `Synthetic workspace ${tag.slice(0, 8)}`);
  assert.equal(recoveredWorkspace.data.isAdmin, true);
  assert.deepEqual(recoveredWorkspace.data.conversations.map((conversation) => ({
    peerId: conversation.peerId,
    lastMessage: conversation.lastMessage,
  })), [{ peerId: userId, lastMessage: `Synthetic private message ${tag.slice(0, 8)}` }],
  'The recovered workspace must return its expected private-conversation summary.');

  const privateMessagesPath = `/community-chat/rooms/${workspaceRoomId}/private-messages?peerId=${encodeURIComponent(userId)}`;
  const recoveredPrivateMessages = await interruptRoomRead(second, privateMessagesPath, tokens.management, 'Room private messages');
  assert.equal(recoveredPrivateMessages.status, 200, 'The same API process must recover and serve private messages.');
  assert.deepEqual(recoveredPrivateMessages.data.items.map((message) => ({
    senderId: message.senderId,
    recipientId: message.recipientId,
    body: message.body,
  })), [{ senderId: managerId, recipientId: userId, body: `Synthetic private message ${tag.slice(0, 8)}` }],
  'The recovered private-message read must return only its expected fixture message.');

  assert.equal(firstPage.data.items.length, 20);
  assert.deepEqual(firstPage.data.items.map((row) => row.id), expected.slice(0, 20));
  assert.deepEqual(firstSecondPage.data.items.map((row) => row.id), expected.slice(0, 20));
  const cursor = firstPage.data.nextCursor;
  assert.ok(cursor, 'The first page must provide its scoped continuation cursor.');

  const raceFirstPage = await request(second, `/community-chat/rooms/${roomId}/history?${scope}`, tokens.management);
  assert.equal(raceFirstPage.status, 200);
  assert.deepEqual(raceFirstPage.data.items.map((row) => row.id), expected.slice(0, 20));
  assert.equal(raceFirstPage.data.nextCursor, cursor,
    'Every reader must begin the race from the same immutable cursor boundary.');

  // Hold audit reads until all three readers are waiting, insert a newer row
  // in the same transaction, then let the pre-existing cursors resume.
  const auditInsertLockClient = await pool.connect();
  let auditInsertLockOpen = false;
  let pendingConcurrentContinuations = [];
  let insertedAfterFirstPage;
  try {
    await auditInsertLockClient.query('BEGIN');
    auditInsertLockOpen = true;
    await auditInsertLockClient.query('LOCK TABLE admin_audit IN ACCESS EXCLUSIVE MODE');
    const oldCursorPath = `/community-chat/rooms/${roomId}/history?${scope}&cursor=${encodeURIComponent(cursor)}`;
    pendingConcurrentContinuations = [
      request(first, oldCursorPath, tokens.admin),
      request(second, oldCursorPath, tokens.management),
      request(first, oldCursorPath, tokens.management),
    ];
    const blockedReads = await waitForAuditLockWaiters([first.appName, second.appName], 3);
    assert.equal(new Set(blockedReads.map((row) => row.pid)).size, 3,
      'Each concurrent reader must be blocked on its own database connection.');
    insertedAfterFirstPage = await addAudit(101, roomId, 'community_chat.room_close', 101, auditInsertLockClient);
    await auditInsertLockClient.query('COMMIT');
    auditInsertLockOpen = false;
  } finally {
    if (auditInsertLockOpen) await auditInsertLockClient.query('ROLLBACK').catch(() => {});
    await Promise.allSettled(pendingConcurrentContinuations);
    auditInsertLockClient.release();
  }
  const concurrentContinuations = await Promise.all(pendingConcurrentContinuations);
  const expectedAfterInsertFirstPage = [insertedAfterFirstPage, ...expected.slice(0, 19)];
  const raceReadersFirstPages = [firstPage, firstSecondPage, raceFirstPage];
  assert.deepEqual(concurrentContinuations.map((result) => result.status), [200, 200, 200]);
  for (const [readerIndex, result] of concurrentContinuations.entries()) {
    assert.deepEqual(result.data.items.map((row) => row.id), expected.slice(20),
      `Reader ${readerIndex + 1} must keep the older continuation boundary during the insert race.`);
    assert.equal(result.data.nextCursor, null,
      `Reader ${readerIndex + 1} must finish its cursor sequence without an extra page.`);
    assert.ok(result.data.items.every((row) => row.id !== insertedAfterFirstPage),
      `Reader ${readerIndex + 1} must not see the newly inserted row below its old cursor.`);
    const completeSequence = [...raceReadersFirstPages[readerIndex].data.items, ...result.data.items].map((row) => row.id);
    assert.deepEqual(completeSequence, expected,
      `Reader ${readerIndex + 1} must preserve descending order and include every older row once.`);
    assert.equal(new Set(completeSequence).size, expected.length,
      `Reader ${readerIndex + 1} must not duplicate rows across its cursor sequence.`);
  }
  assert.equal(new Set([...firstPage.data.items, ...concurrentContinuations[0].data.items].map((row) => row.id)).size, 26,
    'Pagination must not omit or duplicate room history rows during the concurrent insert.');
  const refreshedFirstPage = await request(first, `/community-chat/rooms/${roomId}/history?${scope}`, tokens.admin);
  assert.equal(refreshedFirstPage.status, 200);
  assert.deepEqual(refreshedFirstPage.data.items.map((row) => row.id),
    expectedAfterInsertFirstPage,
    'Refreshing page one must show the new record at the top.');
  assert.notEqual(refreshedFirstPage.data.nextCursor, cursor,
    'Refreshing page one must provide a cursor for its updated boundary.');
  const refreshedNextPage = await request(second,
    `/community-chat/rooms/${roomId}/history?${scope}&cursor=${encodeURIComponent(refreshedFirstPage.data.nextCursor)}`,
    tokens.management);
  assert.equal(refreshedNextPage.status, 200);
  assert.deepEqual(refreshedNextPage.data.items.map((row) => row.id), expected.slice(19),
    'The refreshed cursor must return every displaced record exactly once.');
  assert.equal(refreshedNextPage.data.nextCursor, null);
  assert.equal(new Set([...refreshedFirstPage.data.items, ...refreshedNextPage.data.items].map((row) => row.id)).size, 27,
    'The refreshed pagination sequence must include every audit record once.');
  assert.equal(firstPage.data.items.some((row) => row.id === unrelated), false,
    'History results must remain scoped to the requested room.');

  // Repeatedly terminate only the surviving test API's database backend while
  // its authentication query is blocked, then verify that process reconnects.
  const terminatedBackendPids = new Set();
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const connectionLockClient = await pool.connect();
    let connectionLockOpen = false;
    try {
      await connectionLockClient.query('BEGIN');
      connectionLockOpen = true;
      await connectionLockClient.query('LOCK TABLE afilli_auth_sessions IN ACCESS EXCLUSIVE MODE');
      const interruptedRequest = request(second, `/community-chat/rooms/${roomId}/history?${scope}`, tokens.management);
      const [blockedPid] = await waitForAuthSessionLockWaiters(second.appName);
      assert.equal(terminatedBackendPids.has(blockedPid), false,
        'Each interruption must target the API process’s newly recovered database connection.');
      const termination = await pool.query('SELECT pg_terminate_backend($1::integer) AS terminated', [blockedPid]);
      assert.equal(termination.rows[0].terminated, true, 'The targeted synthetic API database connection must be terminated.');
      terminatedBackendPids.add(blockedPid);
      const interruptedRead = await interruptedRequest;
      assert.equal(interruptedRead.status, 503, `Database interruption ${attempt} must fail safely during authentication.`);
      assert.deepEqual(interruptedRead.data,
        { error: 'Oturum kontrolü geçici olarak yapılamıyor. Kayıtların korunuyor; yeniden dene.' },
        'A connection failure must return a generic response without exposing database details.');
      assert.equal(second.child.exitCode, null, 'The API process must remain alive after its database connection drops.');
      await connectionLockClient.query('ROLLBACK');
      connectionLockOpen = false;
      const recoveredFirstPage = await request(second, `/community-chat/rooms/${roomId}/history?${scope}`, tokens.management);
      assert.equal(recoveredFirstPage.status, 200, 'The same API process must recover after database connectivity returns.');
      assert.deepEqual(recoveredFirstPage.data.items.map((row) => row.id), expectedAfterInsertFirstPage);
      assert.equal(recoveredFirstPage.data.nextCursor, refreshedFirstPage.data.nextCursor);
      const recoveredNextPage = await request(second,
        `/community-chat/rooms/${roomId}/history?${scope}&cursor=${encodeURIComponent(recoveredFirstPage.data.nextCursor)}`,
        tokens.management);
      assert.equal(recoveredNextPage.status, 200);
      assert.deepEqual(recoveredNextPage.data.items.map((row) => row.id), expected.slice(19));
      assert.equal(recoveredNextPage.data.nextCursor, null);
    } finally {
      if (connectionLockOpen) await connectionLockClient.query('ROLLBACK').catch(() => {});
      connectionLockClient.release();
    }
  }
  assert.equal(terminatedBackendPids.size, 2, 'Two separate database connections must be recovered in the same API process.');

  // Interrupt several independent requests at once. Each request must occupy a
  // separate connection in the same process before those backends are ended.
  const concurrentFailureCount = 3;
  const concurrentLockClient = await pool.connect();
  let concurrentLockOpen = false;
  let pendingConnectionLossRequests = [];
  try {
    await concurrentLockClient.query('BEGIN');
    concurrentLockOpen = true;
    await concurrentLockClient.query('LOCK TABLE afilli_auth_sessions IN ACCESS EXCLUSIVE MODE');
    pendingConnectionLossRequests = Array.from({ length: concurrentFailureCount }, () =>
      request(second, `/community-chat/rooms/${roomId}/history?${scope}`, tokens.management));
    const blockedPids = await waitForAuthSessionLockWaiters(second.appName, concurrentFailureCount);
    assert.equal(new Set(blockedPids).size, concurrentFailureCount,
      'Every simultaneous history request must be blocked on its own database connection.');
    for (const blockedPid of blockedPids) {
      assert.equal(terminatedBackendPids.has(blockedPid), false,
        'Concurrent interruptions must target newly recovered API database connections.');
    }
    const terminations = await pool.query(`SELECT pid, pg_terminate_backend(pid) AS terminated
      FROM unnest($1::integer[]) AS targets(pid)`, [blockedPids.map(Number)]);
    assert.equal(terminations.rows.length, concurrentFailureCount,
      'Every blocked API database connection must be targeted.');
    assert.ok(terminations.rows.every((row) => row.terminated),
      'Every simultaneous synthetic API database connection must be terminated.');
    for (const blockedPid of blockedPids) terminatedBackendPids.add(blockedPid);

    const interruptedReads = await Promise.all(pendingConnectionLossRequests);
    assert.deepEqual(interruptedReads.map((result) => result.status), Array(concurrentFailureCount).fill(503),
      'Every simultaneous database interruption must fail safely during authentication.');
    assert.deepEqual(interruptedReads.map((result) => result.data), Array.from({ length: concurrentFailureCount }, () =>
      ({ error: 'Oturum kontrolü geçici olarak yapılamıyor. Kayıtların korunuyor; yeniden dene.' })),
    'Concurrent connection failures must return the same generic response without database details.');
    assert.equal(second.child.exitCode, null,
      'The API process must remain alive after several database connections drop together.');

    await concurrentLockClient.query('ROLLBACK');
    concurrentLockOpen = false;
    const recoveredFirstPage = await request(second, `/community-chat/rooms/${roomId}/history?${scope}`, tokens.management);
    assert.equal(recoveredFirstPage.status, 200,
      'The same API process must recover after simultaneous database connection losses.');
    assert.deepEqual(recoveredFirstPage.data.items.map((row) => row.id), expectedAfterInsertFirstPage,
      'The recovered first page must remain complete and newest-first.');
    assert.equal(recoveredFirstPage.data.nextCursor, refreshedFirstPage.data.nextCursor);
    const recoveredNextPage = await request(second,
      `/community-chat/rooms/${roomId}/history?${scope}&cursor=${encodeURIComponent(recoveredFirstPage.data.nextCursor)}`,
      tokens.management);
    assert.equal(recoveredNextPage.status, 200);
    assert.deepEqual(recoveredNextPage.data.items.map((row) => row.id), expected.slice(19),
      'The recovered continuation page must remain complete and ordered.');
    assert.equal(recoveredNextPage.data.nextCursor, null);
    assert.equal(new Set([...recoveredFirstPage.data.items, ...recoveredNextPage.data.items].map((row) => row.id)).size, 27,
      'The recovered pages must include every synthetic history record exactly once.');
  } finally {
    if (concurrentLockOpen) await concurrentLockClient.query('ROLLBACK').catch(() => {});
    await Promise.allSettled(pendingConnectionLossRequests);
    concurrentLockClient.release();
  }
  assert.equal(terminatedBackendPids.size, 2 + concurrentFailureCount,
    'All interrupted connections must be separate and recovered by the same API process.');

  const wrongRoomCursor = await request(first, `/community-chat/rooms/${otherRoomId}/history?${scope}&cursor=${encodeURIComponent(cursor)}`, tokens.admin);
  assert.equal(wrongRoomCursor.status, 400, 'A cursor from another room must be rejected.');
  const wrongFilterCursor = await request(second,
    `/community-chat/rooms/${roomId}/history?action=community_chat.room_archive&startDate=2030-04-05&endDate=2030-04-05&cursor=${encodeURIComponent(cursor)}`,
    tokens.management);
  assert.equal(wrongFilterCursor.status, 400, 'A cursor from another filter scope must be rejected.');

  // Authorized and unauthorized principals race through both processes against
  // the same archived room. Archived records remain readable only to admins.
  const mixedRequests = await Promise.all(Array.from({ length: 12 }, (_, index) => {
    const isAdmin = index % 3 !== 2;
    const instance = index % 2 ? first : second;
    const token = isAdmin ? (index % 2 ? tokens.management : tokens.admin) : tokens.user;
    return request(instance, `/community-chat/rooms/${roomId}/history?${scope}`, token);
  }));
  assert.deepEqual(mixedRequests.map((result) => result.status).sort((a, b) => a - b),
    [...Array(8).fill(200), ...Array(4).fill(403)], 'Concurrent role checks must distinguish authorized and unauthorized users.');
  for (let index = 0; index < mixedRequests.length; index += 1) {
    if (index % 3 !== 2) {
      assert.deepEqual(mixedRequests[index].data.items.map((row) => row.id), expectedAfterInsertFirstPage);
    }
  }

  // Freeze audit reads after permission checks have completed, while a role
  // downgrade commits. These in-flight requests began with admin authority;
  // all fresh requests after the commit must then be denied by either process.
  const lockClient = await pool.connect();
  let roleChangeOpen = false;
  let holdReadLock = false;
  try {
    await lockClient.query('BEGIN');
    roleChangeOpen = true;
    await lockClient.query("UPDATE afilli_auth_accounts SET role='user' WHERE user_id=$1", [actorId]);
    await lockClient.query('LOCK TABLE admin_audit IN ACCESS EXCLUSIVE MODE');
    holdReadLock = true;
    const pendingReads = Promise.all([
      request(first, `/community-chat/rooms/${roomId}/history?${scope}`, tokens.admin),
      request(second, `/community-chat/rooms/${roomId}/history?${scope}`, tokens.admin),
    ]);
    await waitForAuditLockWaiters([first.appName, second.appName]);
    await lockClient.query('COMMIT');
    roleChangeOpen = false;
    holdReadLock = false;
    const completedReads = await pendingReads;
    assert.deepEqual(completedReads.map((result) => result.status), [200, 200],
      'Reads already authorized before the role-change commit may finish.');
    assert.ok(completedReads.every((result) => result.data.items.length === 20));
  } finally {
    if (roleChangeOpen) {
      await lockClient.query('ROLLBACK').catch(() => {});
    } else if (holdReadLock) {
      await lockClient.query('ROLLBACK').catch(() => {});
    }
    lockClient.release();
  }

  const afterDowngrade = await Promise.all(Array.from({ length: 12 }, (_, index) =>
    request(index % 2 ? first : second, `/community-chat/rooms/${roomId}/history?${scope}`, tokens.admin)));
  assert.deepEqual(afterDowngrade.map((result) => result.status), Array(12).fill(403),
    'Every new request after the shared role downgrade must be rejected across both API processes.');

  await pool.query("UPDATE afilli_auth_accounts SET role='admin',disabled=true WHERE user_id=$1", [actorId]);
  const afterDisable = await Promise.all([
    request(first, `/community-chat/rooms/${roomId}/history?${scope}`, tokens.admin),
    request(second, `/community-chat/rooms/${roomId}/history?${scope}`, tokens.admin),
  ]);
  assert.deepEqual(afterDisable.map((result) => result.status), [403, 403],
    'Both API processes must deny a disabled administrator’s new room-history request.');
  const disabledSession = await request(first, '/auth/session', tokens.admin);
  assert.equal(disabledSession.status, 200, 'A disabled account may still query the unauthenticated session state.');
  assert.equal(disabledSession.data.user, null, 'A disabled account must not appear signed in.');

  const noSideEffects = await pool.query(`SELECT
    (SELECT count(*)::int FROM community_chat_messages WHERE room_id=ANY($1::uuid[])) AS messages,
    (SELECT count(*)::int FROM community_chat_room_notices WHERE room_id=ANY($1::uuid[])) AS room_notices,
    (SELECT count(*)::int FROM social_notifications WHERE recipient_id=ANY($2::text[]) OR actor_id=ANY($2::text[])) AS notifications`,
  [[roomId, otherRoomId], userIds]);
  assert.deepEqual(noSideEffects.rows[0], { messages: 0, room_notices: 0, notifications: 0 },
    'The test must not create messages, room notices, or user notifications.');

  // A cursor created by the first process must remain valid when only the
  // second process survives.
  await stopProcess(first);
  assert.ok(first.child.exitCode !== null || first.child.signalCode !== null,
    'The first API process must be stopped before failover reads begin.');
  const survivingFirstPage = await request(second, `/community-chat/rooms/${roomId}/history?${scope}`, tokens.management);
  assert.equal(survivingFirstPage.status, 200, 'The surviving API process must continue serving the room history.');
  assert.deepEqual(survivingFirstPage.data.items.map((row) => row.id), expectedAfterInsertFirstPage);
  assert.equal(survivingFirstPage.data.nextCursor, refreshedFirstPage.data.nextCursor,
    'The surviving process must return the same refreshed first-page continuation cursor.');
  const survivingNextPage = await request(second,
    `/community-chat/rooms/${roomId}/history?${scope}&cursor=${encodeURIComponent(survivingFirstPage.data.nextCursor)}`,
    tokens.management);
  assert.equal(survivingNextPage.status, 200, 'The cursor from the stopped process must work on the surviving process.');
  assert.deepEqual(survivingNextPage.data.items.map((row) => row.id), expected.slice(19));
  assert.equal(survivingNextPage.data.nextCursor, null);
  assert.equal(new Set([...survivingFirstPage.data.items, ...survivingNextPage.data.items].map((row) => row.id)).size, 27,
    'The surviving process must serve all room-history records without omissions or duplicates.');

  console.log('PASS: two independent chat API processes shared the development database; workspace, private-message, and room-history connection-loss failures recovered safely with authorization, pagination, and fixture cleanup checks passing.');
} finally {
  for (const server of servers) await stopProcess(server);
  if (fixturesCreated) {
    await pool.query('DELETE FROM admin_audit WHERE id=ANY($1::uuid[])', [auditIds]);
    await pool.query('DELETE FROM chat_room_private_messages WHERE room_id=ANY($1::uuid[])', [[workspaceRoomId]]);
    await pool.query('DELETE FROM community_chat_rooms WHERE id=ANY($1::uuid[])', [[roomId, otherRoomId, workspaceRoomId]]);
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [userIds]);
    const leftovers = await pool.query(`SELECT
      (SELECT count(*)::int FROM admin_audit WHERE id=ANY($1::uuid[])) AS audits,
      (SELECT count(*)::int FROM community_chat_rooms WHERE id=ANY($2::uuid[])) AS rooms,
      (SELECT count(*)::int FROM chat_room_private_messages WHERE room_id=ANY($2::uuid[])) AS private_messages,
      (SELECT count(*)::int FROM afilli_auth_accounts WHERE user_id=ANY($3::text[])) AS accounts,
      (SELECT count(*)::int FROM afilli_auth_sessions WHERE user_id=ANY($3::text[])) AS sessions,
      (SELECT count(*)::int FROM community_users WHERE id=ANY($3::text[])) AS users`,
    [auditIds, [roomId, otherRoomId, workspaceRoomId], userIds]);
    assert.deepEqual(leftovers.rows[0], { audits: 0, rooms: 0, private_messages: 0, accounts: 0, sessions: 0, users: 0 },
      'All synthetic room, private-message, audit, account, session, and user fixtures must be removed.');
  }
  await pool.end();
}
