import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { digest, sessionSecret } from '../src/lib/auth-crypto.ts';
import { safeNativePushPath } from '../../lib/native-push-routing.ts';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Visual Story integration tests only run in the Replit development environment.');
}

const testDatabaseUrl = process.env.VISUAL_STORY_TEST_DATABASE_URL;
if (!testDatabaseUrl) {
  throw new Error('Set VISUAL_STORY_TEST_DATABASE_URL to a dedicated, empty PostgreSQL test database.');
}
if (process.env.DATABASE_URL) {
  const databaseTarget = (value) => {
    const url = new URL(value);
    return `${url.protocol}//${url.hostname}:${url.port || '5432'}${url.pathname}`;
  };
  if (databaseTarget(testDatabaseUrl) === databaseTarget(process.env.DATABASE_URL)) {
    throw new Error('The Visual Story test database must be separate from DATABASE_URL.');
  }
}
process.env.DATABASE_URL = testDatabaseUrl;
const { pool } = await import('@workspace/db');
const { buildSocialPushNotification } = await import('../src/lib/push-notifications.ts');

async function ensureIsolatedUniqueIndex(table, indexName, columns) {
  const columnList = columns.join(',');
  const duplicate = await pool.query(`SELECT 1 FROM ${table}
    GROUP BY ${columnList} HAVING count(*)>1 LIMIT 1`);
  assert.equal(duplicate.rowCount, 0,
    `The isolated test database has duplicate ${table} keys; preserve those rows and resolve the test schema manually.`);
  let indexes = (await pool.query(`SELECT indexdef FROM pg_indexes
    WHERE schemaname=current_schema() AND tablename=$1`, [table])).rows;
  const expectedColumns = `(${columns.join(', ')})`;
  const hasRequiredIndex = () => indexes.some(({ indexdef }) =>
    indexdef.startsWith('CREATE UNIQUE INDEX ') && indexdef.endsWith(expectedColumns));
  if (!hasRequiredIndex()) {
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${indexName} ON ${table} (${columnList})`);
    indexes = (await pool.query(`SELECT indexdef FROM pg_indexes
      WHERE schemaname=current_schema() AND tablename=$1`, [table])).rows;
  }
  assert.equal(hasRequiredIndex(), true,
    `The isolated test database must have the ${indexName} idempotency index required by the queue.`);
}

const marker = randomUUID().replaceAll('-', '');
const userIds = [`vs_${marker}_author`, `vs_${marker}_reader`, `vs_${marker}_admin`, `vs_${marker}_shared`];
const emails = userIds.map((id) => `${id}@example.com`);
const testSuiteLockName = 'visual-stories.integration';

async function acquireVisualStorySuiteLease() {
  await pool.query(`CREATE TABLE IF NOT EXISTS visual_story_test_locks (
    lock_name text PRIMARY KEY,
    owner_id text NOT NULL,
    lease_until timestamptz NOT NULL
  )`);
  const result = await pool.query(`INSERT INTO visual_story_test_locks(lock_name,owner_id,lease_until)
      VALUES($1,$2,now()+interval '3 minutes')
    ON CONFLICT(lock_name) DO UPDATE
      SET owner_id=EXCLUDED.owner_id,lease_until=EXCLUDED.lease_until
      WHERE visual_story_test_locks.lease_until<=now()
    RETURNING owner_id`, [testSuiteLockName, marker]);
  assert.equal(result.rowCount, 1,
    'Another Visual Story integration run is active on this test database; wait for it to finish and retry.');
  testSuiteLockAcquired = true;
  testSuiteLockHeartbeat = setInterval(async () => {
    try {
      const heartbeat = await pool.query(`UPDATE visual_story_test_locks
        SET lease_until=now()+interval '3 minutes'
        WHERE lock_name=$1 AND owner_id=$2 RETURNING owner_id`, [testSuiteLockName, marker]);
      if (heartbeat.rowCount !== 1) {
        testSuiteLockFailure = new Error('The Visual Story test lease was taken by another run.');
      }
    } catch (error) {
      testSuiteLockFailure = error;
    }
  }, 30_000);
}

const mediaIds = new Set();
const sharedPaymentUploads = [];
const workerBookIds = [];
const pushWorkerUserIds = [];
const pushWorkerNotificationIds = [];
const pushWorkerSubscriptionIds = [];
const pushWorkerEventKeys = [];
const pushWorkerConversationIds = [];
const pushWorkerMessageIds = [];
let bookId = null;
let sharedBookId = null;
let normalBookId = null;
let testCount = 0;
let settingsSnapshot = null;
let bankSnapshot = null;
let createdSettings = false;
let createdBank = false;

const tokens = new Map();
let base;
let apiServer;
let apiServerOutput = '';
let backgroundWorkersDisabledLogSeen = false;
let backgroundWorkerRetrySeen = false;
let apiServerLogScanTail = '';
let cleanupSucceeded = false;
let testSuiteLockAcquired = false;
let testSuiteLockHeartbeat = null;
let testSuiteLockFailure = null;

async function findAvailablePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (!address || typeof address === 'string') throw new Error('Could not reserve a local API test port.');
  return address.port;
}

function spawnApiProcess(port, envOverrides = {}, unsetEnv = [], nodeArgs = []) {
  const serverPath = fileURLToPath(new URL('../dist/index.mjs', import.meta.url));
  const env = {
    ...process.env,
    ...envOverrides,
    PORT: String(port),
    BASE_PATH: '/',
  };
  for (const key of unsetEnv) delete env[key];
  return spawn(process.execPath, ['--enable-source-maps', ...nodeArgs, serverPath], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function stopApiProcessAfterSigterm(child, label, getOutput = () => '', duringShutdown) {
  assert.equal(child.exitCode === null && child.signalCode === null, true,
    `${label} exited before receiving SIGTERM (code ${child.exitCode}, signal ${child.signalCode}).\n${getOutput()}`);
  const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
  assert.equal(child.kill('SIGTERM'), true, `${label} did not accept SIGTERM.\n${getOutput()}`);
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill('SIGKILL');
  }, 5000);
  let shutdownCheckError;
  try {
    await duringShutdown?.();
  } catch (error) {
    shutdownCheckError = error;
  }
  const result = await closed;
  clearTimeout(timeout);
  assert.equal(timedOut, false, `${label} did not stop after SIGTERM and required forced termination.\n${getOutput()}`);
  assert.notEqual(result.signal, 'SIGKILL', `${label} was killed instead of stopping after SIGTERM.\n${getOutput()}`);
  if (shutdownCheckError) throw shutdownCheckError;
  return result;
}

async function verifyGracefulApiShutdown() {
  const port = await findAvailablePort();
  const child = spawnApiProcess(port, {
    DATABASE_URL: testDatabaseUrl,
    VISUAL_STORY_TEST_DATABASE_URL: testDatabaseUrl,
    VISUAL_STORY_TEST_DISABLE_BACKGROUND_WORKERS: '1',
    NODE_ENV: 'development',
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => { output += chunk; });
  }
  const childBase = `http://127.0.0.1:${port}/api`;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 480; attempt++) {
      if (child.exitCode !== null) break;
      try {
        const response = await fetch(`${childBase}/auth/session`);
        if (response.ok) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.equal(ready, true, `Shutdown test API did not become ready.\n${output}`);

    const activeResponse = await fetch(`${childBase}/__test/shutdown-drain`);
    assert.equal(activeResponse.status, 200);
    assert.equal(activeResponse.headers.get('X-Test-Request-State'), 'started');
    const responseBody = activeResponse.json();

    const result = await stopApiProcessAfterSigterm(
      child,
      'API shutdown test process',
      () => output,
      async () => {
        let shutdownStarted = false;
        for (let attempt = 0; attempt < 100; attempt++) {
          if (output.includes('API server is draining requests and rejecting new connections')) {
            shutdownStarted = true;
            break;
          }
          if (child.exitCode !== null) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.equal(shutdownStarted, true, `API shutdown did not begin after SIGTERM.\n${output}`);
        await assert.rejects(
          fetch(`${childBase}/auth/session`, { signal: AbortSignal.timeout(1000) }),
          'API accepted a new request after shutdown started',
        );
      },
    );
    assert.equal(result.code, 0, `API did not exit cleanly after draining requests.\n${output}`);
    assert.equal(result.signal, null);
    assert.deepEqual(await responseBody, { completed: true },
      `In-flight response was interrupted during shutdown.\n${output}`);
    assert.match(output, /API server shutdown complete/);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      await stopApiProcessAfterSigterm(child, 'API shutdown test cleanup', () => output);
    }
  }
}

async function rejectUnsafeWorkerSuppression(envOverrides) {
  const port = await findAvailablePort();
  const child = spawnApiProcess(port, {
    DATABASE_URL: testDatabaseUrl,
    VISUAL_STORY_TEST_DATABASE_URL: testDatabaseUrl,
    VISUAL_STORY_TEST_DISABLE_BACKGROUND_WORKERS: '1',
    NODE_ENV: 'development',
    ...envOverrides,
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => { output += chunk; });
  }
  const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
  const timeout = setTimeout(() => child.kill('SIGKILL'), 8000);
  const result = await closed;
  clearTimeout(timeout);
  assert.equal(result.code, 1, `Unsafe worker suppression did not fail closed.\n${output}`);
  assert.match(output, /Visual Story test worker suppression requires the dedicated development test database/);
  assert.doesNotMatch(output, /Server listening/);
}

async function startNormalApiWorkers({ envOverrides = {}, nodeArgs = [] } = {}) {
  const port = await findAvailablePort();
  const child = spawnApiProcess(port, {
    DATABASE_URL: testDatabaseUrl,
    VISUAL_STORY_TEST_DATABASE_URL: testDatabaseUrl,
    NODE_ENV: 'development',
    ...envOverrides,
  }, ['VISUAL_STORY_TEST_DISABLE_BACKGROUND_WORKERS'], nodeArgs);
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => { output += chunk; });
  }
  let workerStartupSeen = false;
  for (let attempt = 0; attempt < 480; attempt++) {
    if (output.includes('Starting API background workers')) {
      workerStartupSeen = true;
      break;
    }
    if (child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  let stopPromise;
  const stop = () => stopPromise ??= stopApiProcessAfterSigterm(child, 'Normal API test process', () => output);
  if (!workerStartupSeen) {
    await stop();
    throw new Error(`Normal API startup did not reach its background workers.\n${output}`);
  }
  assert.doesNotMatch(output, /Background workers disabled for isolated Visual Story test server/);
  return { getOutput: () => output, isRunning: () => child.exitCode === null && child.signalCode === null, stop };
}

async function startIsolatedApi() {
  const port = await findAvailablePort();
  apiServer = spawnApiProcess(port, {
    DATABASE_URL: testDatabaseUrl,
    VISUAL_STORY_TEST_DATABASE_URL: testDatabaseUrl,
    VISUAL_STORY_TEST_DISABLE_BACKGROUND_WORKERS: '1',
    NODE_ENV: 'development',
  });
  for (const stream of [apiServer.stdout, apiServer.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      const scan = apiServerLogScanTail + chunk;
      if (scan.includes('Background workers disabled for isolated Visual Story test server')) {
        backgroundWorkersDisabledLogSeen = true;
      }
      if (/Push notification queue processing failed|community_chat_membership_activation_notice_retry|community_chat_room_warning_retry/.test(scan)) {
        backgroundWorkerRetrySeen = true;
      }
      apiServerLogScanTail = scan.slice(-1000);
      apiServerOutput = `${apiServerOutput}${chunk}`.slice(-20000);
    });
  }
  base = `http://127.0.0.1:${port}/api`;
  for (let attempt = 0; attempt < 480; attempt++) {
    if (apiServer.exitCode !== null) {
      throw new Error(`Isolated API server exited during startup.\n${apiServerOutput}`);
    }
    try {
      const response = await fetch(`${base}/auth/session`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Isolated API server did not become ready.\n${apiServerOutput}`);
}

async function stopIsolatedApi() {
  if (!apiServer) return;
  await stopApiProcessAfterSigterm(apiServer, 'Isolated API test process', () => apiServerOutput);
}

async function seed(id, email, role = 'user') {
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, `Test${id.slice(-8)}`]);
  await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,role,email_verified)
    VALUES($1,$2,$3,true)`, [id, email, role]);
  const token = sessionSecret();
  tokens.set(id, token);
  await pool.query(`INSERT INTO afilli_auth_sessions(token_hash,user_id,expires_at)
    VALUES($1,$2,now()+interval '1 hour')`, [digest(token), id]);
  return token;
}

async function api(path, token, body, expected, method = body === undefined ? 'GET' : 'POST', client = 'native') {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': client,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (response.status >= 500) await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.equal(response.status, expected,
    `${method} ${path}: ${response.status} ${JSON.stringify(data).slice(0, 300)}${response.status >= 500 ? `\n${apiServerOutput.slice(-3500)}` : ''}`);
  return data;
}

async function check(name, fn) {
  if (testSuiteLockFailure) throw testSuiteLockFailure;
  await fn();
  if (testSuiteLockFailure) throw testSuiteLockFailure;
  testCount += 1;
  console.log(`ok ${String(testCount).padStart(2, '0')} - ${name}`);
}

async function verifyScheduledBookRemovalWorker(authorId, adminId) {
  const dueBookId = randomUUID(), futureBookId = randomUUID();
  workerBookIds.push(dueBookId, futureBookId);
  const unrelatedScheduled = (await pool.query(`SELECT id,admin_removed_at,removal_scheduled_at
    FROM authored_books WHERE admin_removed_at IS NOT NULL OR removal_scheduled_at IS NOT NULL ORDER BY id`)).rows;
  const preexistingDue = unrelatedScheduled.filter((book) =>
    book.removal_scheduled_at && new Date(book.removal_scheduled_at).getTime() <= Date.now() && !book.admin_removed_at);
  assert.deepEqual(preexistingDue, [], 'The dedicated test database must have no unrelated due removals before starting workers.');

  const dueAt = new Date(Date.now() - 5000);
  const futureAt = new Date(Date.now() + 60 * 60_000);
  const authorName = `Test${authorId.slice(-8)}`;
  const adminName = `Test${adminId.slice(-8)}`;
  const fixtures = [
    { id: dueBookId, title: `Due worker removal ${marker.slice(0, 8)}`, scheduledAt: dueAt },
    { id: futureBookId, title: `Future worker removal ${marker.slice(0, 8)}`, scheduledAt: futureAt },
  ];
  for (const book of fixtures) {
    await pool.query(`INSERT INTO authored_books(id,author_id,local_id,title,body,published_data,publication,
      published_at,publication_first_at,publication_cycle_at,removal_scheduled_at,writer_revision,created_at)
      VALUES($1::uuid,$2,$1::text,$3,'Synthetic scheduled-removal worker fixture',
        jsonb_build_object('title',$3::text,'description','Synthetic worker fixture',
          'genres',jsonb_build_array('Dram'),'chapters','[]'::jsonb),
        'published',now()-interval '1 hour',now()-interval '1 hour',now()-interval '1 hour',$4,1,now()-interval '2 hours')`,
    [book.id, authorId, book.title, book.scheduledAt]);
    await pool.query(`INSERT INTO book_publication_actions(book_id,title,author_id,author_name,
      first_published_at,published_since,scheduled_for,reason,explanation,actor_id,actor_name,status)
      VALUES($1::uuid,$2,$3,$4,now()-interval '1 hour',now()-interval '1 hour',$5,
        'other','Synthetic worker fixture',$6,$7,'scheduled')`,
    [book.id, book.title, authorId, authorName, book.scheduledAt, adminId, adminName]);
  }

  const workerServer = await startNormalApiWorkers();
  try {
    const timeoutAt = Date.now() + 20_000;
    let books = [];
    do {
      books = (await pool.query(`SELECT id,admin_removed_at,removal_scheduled_at
        FROM authored_books WHERE id=ANY($1::uuid[]) ORDER BY id`, [workerBookIds])).rows;
      if (books.find((book) => book.id === dueBookId)?.admin_removed_at) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    } while (Date.now() < timeoutAt);

    const due = books.find((book) => book.id === dueBookId);
    const future = books.find((book) => book.id === futureBookId);
    assert.ok(due?.admin_removed_at, `The normal API worker did not remove the due book.\n${workerServer.getOutput()}`);
    assert.equal(new Date(due.admin_removed_at).getTime(), dueAt.getTime());
    assert.equal(due.removal_scheduled_at, null);
    assert.equal(future?.admin_removed_at, null, 'A future-dated book must remain published.');
    assert.equal(new Date(future.removal_scheduled_at).getTime(), futureAt.getTime());

    const actions = (await pool.query(`SELECT book_id,status,removed_at,scheduled_for
      FROM book_publication_actions WHERE book_id=ANY($1::uuid[])`, [workerBookIds])).rows;
    const dueAction = actions.find((action) => action.book_id === dueBookId);
    const futureAction = actions.find((action) => action.book_id === futureBookId);
    assert.equal(dueAction?.status, 'removed');
    assert.equal(new Date(dueAction.removed_at).getTime(), dueAt.getTime());
    assert.equal(futureAction?.status, 'scheduled');
    assert.equal(futureAction?.removed_at, null);

    const remainingUnrelated = (await pool.query(`SELECT id,admin_removed_at,removal_scheduled_at
      FROM authored_books WHERE (admin_removed_at IS NOT NULL OR removal_scheduled_at IS NOT NULL)
        AND id<>ALL($1::uuid[]) ORDER BY id`, [workerBookIds])).rows;
    assert.deepEqual(remainingUnrelated, unrelatedScheduled,
      'The worker must leave all pre-existing book-removal records unchanged.');
  } finally {
    await workerServer.stop();
  }
}

async function verifyPushQueueSurvivesShutdown() {
  const recipientId = `vs_${marker}_push_recipient`;
  const actorId = `vs_${marker}_push_actor`;
  const notificationId = randomUUID();
  const subscriptionId = randomUUID();
  const deviceId = randomUUID();
  const socialEventKey = `push-shutdown:${marker}`;
  const pushEventKey = `social:${socialEventKey}`;
  const fetchHook = fileURLToPath(new URL('./helpers/push-shutdown-fetch.mjs', import.meta.url));
  pushWorkerUserIds.push(recipientId, actorId);
  pushWorkerNotificationIds.push(notificationId);
  pushWorkerSubscriptionIds.push(subscriptionId);
  pushWorkerEventKeys.push(socialEventKey, pushEventKey);

  let firstWorker;
  let retryWorker;
  let failure;
  try {
    const activeSubscriptions = Number((await pool.query(`SELECT count(*)::int AS count FROM push_subscriptions
      WHERE notifications_enabled AND revoked_at IS NULL`)).rows[0].count);
    assert.equal(activeSubscriptions, 0,
      'The isolated database must have no pre-existing push targets before this test starts workers.');
    const activeDeliveries = Number((await pool.query(`SELECT count(*)::int AS count FROM push_notification_deliveries
      WHERE status IN ('pending','sending')`)).rows[0].count);
    assert.equal(activeDeliveries, 0,
      'The isolated database must have no unrelated pending push deliveries before this test starts workers.');
    const activeBroadcasts = Number((await pool.query(`SELECT count(*)::int AS count FROM push_notification_broadcasts
      WHERE status IN ('pending','processing')`)).rows[0].count);
    assert.equal(activeBroadcasts, 0,
      'The isolated database must have no unrelated broadcasts before this test starts workers.');

    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2),($3,$4)', [
      recipientId, `PushRecipient${marker.slice(0, 6)}`, actorId, `PushActor${marker.slice(0, 6)}`,
    ]);
    await pool.query(`INSERT INTO push_subscriptions
      (id,owner_id,device_id,device_secret_hash,platform,notifications_enabled,expo_push_token)
      VALUES($1,$2,$3,$4,'expo',true,$5)`,
    [subscriptionId, recipientId, deviceId, `synthetic-${marker}`, `ExponentPushToken[synthetic-${marker}]`]);
    await pool.query(`INSERT INTO social_notifications
      (id,recipient_id,actor_id,kind,event_key,notification_body)
      VALUES($1,$2,$3,'account_appeal',$4,'Synthetic push queue shutdown test')`,
    [notificationId, recipientId, actorId, socialEventKey]);
    const { isBookNotificationPushEligible } = await import('../src/lib/book-notifications.ts');
    assert.equal(await isBookNotificationPushEligible(recipientId, notificationId), true,
      'The synthetic in-app notification must pass the same eligibility check as the real queue.');

    firstWorker = await startNormalApiWorkers({
      envOverrides: { AFFILLI_PUSH_SHUTDOWN_FETCH_MODE: 'hold' },
      nodeArgs: ['--import', fetchHook],
    });
    const firstDeadline = Date.now() + 20_000;
    let sendingDelivery;
    while (Date.now() < firstDeadline) {
      if (firstWorker.getOutput().includes('PUSH_SHUTDOWN_TEST_EXPO_REQUEST_HELD')) {
        sendingDelivery = (await pool.query(`SELECT d.id,d.status,d.attempts,d.lease_until AS "leaseUntil",
            d.sent_at AS "sentAt",e.is_eligible AS "isEligible"
          FROM push_notification_deliveries d
          JOIN push_notification_events e ON e.id=d.event_id
          WHERE e.recipient_id=$1 AND e.event_key=$2 AND d.subscription_id=$3`,
        [recipientId, pushEventKey, subscriptionId])).rows[0];
        if (sendingDelivery?.status === 'sending') break;
      }
      if (!firstWorker.isRunning()) {
        throw new Error(`Push test API exited before the Expo request was held.\n${firstWorker.getOutput()}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!firstWorker.getOutput().includes('PUSH_SHUTDOWN_TEST_EXPO_REQUEST_HELD')) {
      const diagnostics = await pool.query(`SELECT
          (SELECT count(*)::int FROM social_notifications WHERE recipient_id=$1 AND event_key=$2) AS "sourceCount",
          (SELECT count(*)::int FROM push_notification_events WHERE recipient_id=$1 AND event_key=$3) AS "eventCount",
          (SELECT count(*)::int FROM push_notification_deliveries d
            JOIN push_notification_events e ON e.id=d.event_id
            WHERE e.recipient_id=$1 AND e.event_key=$3 AND d.subscription_id=$4) AS "deliveryCount",
          (SELECT string_agg(status||':'||attempts::text,',') FROM push_notification_deliveries d
            JOIN push_notification_events e ON e.id=d.event_id
            WHERE e.recipient_id=$1 AND e.event_key=$3 AND d.subscription_id=$4) AS "deliveryState"`,
      [recipientId, socialEventKey, pushEventKey, subscriptionId]);
      throw new Error(`Push worker did not reach the held, non-network Expo request; queue state ${JSON.stringify(diagnostics.rows[0])}.\n${firstWorker.getOutput()}`);
    }
    assert.ok(sendingDelivery, 'Push worker did not create a delivery for the synthetic notification.');
    assert.equal(sendingDelivery.status, 'sending');
    assert.equal(sendingDelivery.attempts, 1);
    assert.ok(new Date(sendingDelivery.leaseUntil).getTime() > Date.now(),
      'The first worker must hold a live delivery lease while its push request is interrupted.');
    assert.equal(sendingDelivery.sentAt, null);
    assert.equal(sendingDelivery.isEligible, true);

    const interrupted = await firstWorker.stop();
    assert.equal(interrupted.signal, null, 'The first push worker must handle SIGTERM and exit cleanly.');
    assert.equal(interrupted.code, 0, 'The first push worker must report a successful graceful shutdown.');
    const preserved = (await pool.query(`SELECT d.id,d.status,d.attempts,d.lease_until AS "leaseUntil",
        d.sent_at AS "sentAt"
      FROM push_notification_deliveries d
      JOIN push_notification_events e ON e.id=d.event_id
      WHERE e.recipient_id=$1 AND e.event_key=$2 AND d.subscription_id=$3`,
    [recipientId, pushEventKey, subscriptionId])).rows[0];
    assert.equal(preserved?.status, 'sending',
      'SIGTERM must leave the unconfirmed delivery recoverable instead of marking it delivered.');
    assert.equal(preserved?.attempts, 1);
    assert.equal(preserved?.sentAt, null);
    const firstEventCount = Number((await pool.query(`SELECT count(*)::int AS count
      FROM push_notification_events WHERE recipient_id=$1 AND event_key=$2`, [recipientId, pushEventKey])).rows[0].count);
    assert.equal(firstEventCount, 1, 'The queued push event must remain in the isolated database after shutdown.');
    const firstInAppCount = Number((await pool.query(`SELECT count(*)::int AS count FROM social_notifications
      WHERE recipient_id=$1 AND event_key=$2`, [recipientId, socialEventKey])).rows[0].count);
    assert.equal(firstInAppCount, 1, 'The original in-app notification must remain available after shutdown.');

    const expiredLease = await pool.query(`UPDATE push_notification_deliveries SET lease_until=now()-interval '1 second'
      WHERE id=$1 AND status='sending' AND attempts=1 RETURNING id`, [preserved.id]);
    assert.equal(expiredLease.rowCount, 1, 'Only the synthetic test delivery should have its lease expired.');

    retryWorker = await startNormalApiWorkers({
      envOverrides: { AFFILLI_PUSH_SHUTDOWN_FETCH_MODE: 'success' },
      nodeArgs: ['--import', fetchHook],
    });
    const retryDeadline = Date.now() + 20_000;
    let delivered;
    while (Date.now() < retryDeadline) {
      delivered = (await pool.query(`SELECT d.id,d.status,d.attempts,d.sent_at AS "sentAt",
          e.id AS "eventId"
        FROM push_notification_deliveries d
        JOIN push_notification_events e ON e.id=d.event_id
        WHERE e.recipient_id=$1 AND e.event_key=$2 AND d.subscription_id=$3`,
      [recipientId, pushEventKey, subscriptionId])).rows[0];
      if (delivered?.status === 'delivered') break;
      if (!retryWorker.isRunning()) {
        throw new Error(`Retry API exited before completing the synthetic delivery.\n${retryWorker.getOutput()}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(retryWorker.getOutput().includes('PUSH_SHUTDOWN_TEST_EXPO_REQUEST_SUCCEEDED'),
      `Restarted worker did not reach the successful mocked Expo response.\n${retryWorker.getOutput()}`);
    assert.equal((retryWorker.getOutput().match(/PUSH_SHUTDOWN_TEST_EXPO_REQUEST_SUCCEEDED/g) ?? []).length, 1,
      'The restarted worker must send exactly one synthetic retry request.');
    assert.equal(delivered?.status, 'delivered', 'The restarted worker must finish the expired delivery lease.');
    assert.equal(delivered?.attempts, 2, 'The restarted worker must reclaim the original delivery, not create another.');
    assert.ok(delivered?.sentAt, 'A successful retry must persist the delivery confirmation.');

    const counts = (await pool.query(`SELECT
        (SELECT count(*)::int FROM social_notifications WHERE recipient_id=$1 AND event_key=$2) AS "inAppCount",
        (SELECT count(*)::int FROM push_notification_events WHERE recipient_id=$1 AND event_key=$3) AS "eventCount",
        (SELECT count(*)::int FROM push_notification_deliveries WHERE event_id=$4 AND subscription_id=$5) AS "deliveryCount"`,
    [recipientId, socialEventKey, pushEventKey, delivered.eventId, subscriptionId])).rows[0];
    assert.deepEqual(counts, { inAppCount: 1, eventCount: 1, deliveryCount: 1 },
      'Restart must not duplicate the user notification, queued event, or delivery row.');
    const stopped = await retryWorker.stop();
    assert.equal(stopped.signal, null, 'The retry worker must handle SIGTERM and exit cleanly.');
    assert.equal(stopped.code, 0, 'The retry worker must report a successful graceful shutdown.');
  } catch (error) {
    failure = error;
  } finally {
    for (const worker of [retryWorker, firstWorker]) {
      if (!worker) continue;
      try {
        await worker.stop();
      } catch (stopError) {
        failure = failure
          ? new AggregateError([failure, stopError], 'Push shutdown test and worker cleanup both failed.')
          : stopError;
      }
    }
  }
  if (failure) throw failure;
}

async function verifyConcurrentPushWorkersDiscoverSourceOnce() {
  const recipientId = `vs_${marker}_push_race_recipient`;
  const actorId = `vs_${marker}_push_race_actor`;
  const notificationId = randomUUID();
  const subscriptionId = randomUUID();
  const deviceId = randomUUID();
  const socialEventKey = `push-discovery-race:${marker}`;
  const pushEventKey = `social:${socialEventKey}`;
  const fetchHook = fileURLToPath(new URL('./helpers/push-concurrency-fetch.mjs', import.meta.url));
  const testObjectSuffix = marker.slice(0, 16);
  const triggerName = `vs_push_race_${testObjectSuffix}`;
  const functionName = `${triggerName}_fn`;
  const attemptsTable = `${triggerName}_attempts`;
  pushWorkerUserIds.push(recipientId, actorId);
  pushWorkerNotificationIds.push(notificationId);
  pushWorkerSubscriptionIds.push(subscriptionId);
  pushWorkerEventKeys.push(socialEventKey, pushEventKey);

  let workers = [];
  let failure;
  try {
    const activeSubscriptions = Number((await pool.query(`SELECT count(*)::int AS count FROM push_subscriptions
      WHERE notifications_enabled AND revoked_at IS NULL`)).rows[0].count);
    assert.equal(activeSubscriptions, 0,
      'The isolated database must have no active push subscriptions before the concurrent-claim test.');
    const activeDeliveries = Number((await pool.query(`SELECT count(*)::int AS count FROM push_notification_deliveries
      WHERE status IN ('pending','sending')`)).rows[0].count);
    assert.equal(activeDeliveries, 0,
      'The isolated database must have no unrelated pending delivery before the concurrent-claim test.');

    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)',
      [recipientId, `PushRace${marker.slice(0, 6)}`]);
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)',
      [actorId, `PushActor${marker.slice(0, 6)}`]);
    await pool.query(`INSERT INTO push_subscriptions
      (id,owner_id,device_id,device_secret_hash,platform,notifications_enabled,expo_push_token,created_at)
      VALUES($1,$2,$3,$4,'expo',true,$5,now()-interval '1 minute')`,
    [subscriptionId, recipientId, deviceId, `synthetic-race-${marker}`, `ExponentPushToken[race-${marker}]`]);
    await pool.query(`INSERT INTO social_notifications
      (id,recipient_id,actor_id,kind,event_key,notification_body,created_at)
      VALUES($1,$2,$3,'account_appeal',$4,'Synthetic push discovery race',now())`,
    [notificationId, recipientId, actorId, socialEventKey]);
    const { isBookNotificationPushEligible } = await import('../src/lib/book-notifications.ts');
    assert.equal(await isBookNotificationPushEligible(recipientId, notificationId), true,
      'The synthetic in-app notification must be eligible for the normal push queue.');

    // Record and delay only this synthetic event's insert so both processes can
    // discover the same source before either event insert can win.
    await pool.query(`CREATE TABLE ${attemptsTable} (event_key text NOT NULL, backend_pid integer NOT NULL)`);
    await pool.query(`CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $body$
      BEGIN
        IF NEW.event_key = '${pushEventKey}' THEN
          INSERT INTO ${attemptsTable}(event_key,backend_pid) VALUES(NEW.event_key,pg_backend_pid());
          PERFORM pg_sleep(8);
        END IF;
        RETURN NEW;
      END
    $body$`);
    await pool.query(`CREATE TRIGGER ${triggerName} BEFORE INSERT ON push_notification_events
      FOR EACH ROW EXECUTE FUNCTION ${functionName}()`);

    const startupResults = await Promise.allSettled([
      startNormalApiWorkers({ nodeArgs: ['--import', fetchHook] }),
      startNormalApiWorkers({ nodeArgs: ['--import', fetchHook] }),
    ]);
    workers = startupResults.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
    const startupFailure = startupResults.find((result) => result.status === 'rejected');
    if (startupFailure) throw startupFailure.reason;
    assert.equal(workers.length, 2, 'Both normal API worker processes must start concurrently.');
    assert.equal(workers.every((worker) => worker.isRunning()), true,
      'Both API workers must be online while discovering the same source notification.');

    const deadline = Date.now() + 20_000;
    let result;
    while (Date.now() < deadline) {
      result = (await pool.query(`SELECT d.id,d.status,d.attempts,d.sent_at AS "sentAt",
          d.lease_until AS "leaseUntil",e.id AS "eventId"
        FROM push_notification_deliveries d
        JOIN push_notification_events e ON e.id=d.event_id
        WHERE e.recipient_id=$1 AND e.event_key=$2 AND d.subscription_id=$3`,
      [recipientId, pushEventKey, subscriptionId])).rows[0];
      if (result?.status === 'delivered') break;
      if (!workers.every((worker) => worker.isRunning())) {
        throw new Error(`An API worker exited while processing the source notification.\n${workers.map((worker) => worker.getOutput()).join('\n')}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const combinedOutput = workers.map((worker) => worker.getOutput()).join('\n');
    const requestCount = (combinedOutput.match(/PUSH_CONCURRENCY_TEST_EXPO_REQUEST_STARTED/g) ?? []).length;
    const successCount = (combinedOutput.match(/PUSH_CONCURRENCY_TEST_EXPO_REQUEST_SUCCEEDED/g) ?? []).length;
    assert.equal(requestCount, 1,
      `Two workers must make exactly one provider request for the same social event; observed ${requestCount}.\n${combinedOutput}`);
    assert.equal(successCount, 1,
      `The single mocked provider request must complete once; observed ${successCount}.\n${combinedOutput}`);
    assert.equal(result?.status, 'delivered', 'The single delivery created from the source notification must complete.');
    assert.equal(result?.attempts, 1, 'The new delivery must be claimed exactly once.');
    assert.ok(result?.sentAt, 'The mocked provider response must persist its confirmation.');
    assert.equal(result?.leaseUntil, null, 'A delivered push must release its lease.');

    const attemptsDeadline = Date.now() + 10_000;
    let insertAttempts;
    while (Date.now() < attemptsDeadline) {
      insertAttempts = (await pool.query(`SELECT count(*)::int AS "attemptCount",
          count(DISTINCT backend_pid)::int AS "workerCount"
        FROM ${attemptsTable} WHERE event_key=$1`, [pushEventKey])).rows[0];
      if (insertAttempts.attemptCount >= 2) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.deepEqual(insertAttempts, { attemptCount: 2, workerCount: 2 },
      'Both API worker processes must attempt the same source-derived push event insert.');

    const counts = (await pool.query(`SELECT
        (SELECT count(*)::int FROM social_notifications WHERE id=$1 AND recipient_id=$2 AND event_key=$3) AS "sourceCount",
        (SELECT count(*)::int FROM push_notification_events WHERE recipient_id=$2 AND event_key=$4) AS "eventCount",
        (SELECT count(*)::int FROM push_notification_deliveries WHERE event_id=$5 AND subscription_id=$6) AS "deliveryCount"`,
    [notificationId, recipientId, socialEventKey, pushEventKey, result.eventId, subscriptionId])).rows[0];
    assert.deepEqual(counts, { sourceCount: 1, eventCount: 1, deliveryCount: 1 },
      'The concurrent source discovery must leave one source notification, one push event, and one delivery row.');
  } catch (error) {
    failure = error;
  } finally {
    for (const worker of workers) {
      try {
        await worker.stop();
      } catch (stopError) {
        failure = failure
          ? new AggregateError([failure, stopError], 'Concurrent push test and worker cleanup both failed.')
          : stopError;
      }
    }
    try {
      await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON push_notification_events`);
      await pool.query(`DROP FUNCTION IF EXISTS ${functionName}()`);
      await pool.query(`DROP TABLE IF EXISTS ${attemptsTable}`);
      await pool.query(`DELETE FROM push_notification_deliveries d USING push_notification_events e
        WHERE d.event_id=e.id AND e.recipient_id=$1 AND e.event_key=$2 AND d.subscription_id=$3`,
      [recipientId, pushEventKey, subscriptionId]);
      await pool.query('DELETE FROM push_notification_events WHERE recipient_id=$1 AND event_key=$2',
        [recipientId, pushEventKey]);
      await pool.query('DELETE FROM social_notifications WHERE id=$1 AND recipient_id=$2',
        [notificationId, recipientId]);
      await pool.query('DELETE FROM push_subscriptions WHERE id=$1 AND owner_id=$2',
        [subscriptionId, recipientId]);
      await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [[recipientId, actorId]]);
      const remaining = await pool.query(`SELECT
          (SELECT count(*)::int FROM community_users WHERE id=ANY($1::text[])) AS "users",
          (SELECT count(*)::int FROM push_subscriptions WHERE id=$2 AND owner_id=$3) AS "subscriptions",
          (SELECT count(*)::int FROM social_notifications WHERE id=$4 AND recipient_id=$3) AS "notifications",
          (SELECT count(*)::int FROM push_notification_events WHERE recipient_id=$3 AND event_key=$5) AS "events",
          (SELECT count(*)::int FROM push_notification_deliveries d
            JOIN push_notification_events e ON e.id=d.event_id
            WHERE e.recipient_id=$3 AND e.event_key=$5) AS "deliveries"`,
      [[recipientId, actorId], subscriptionId, recipientId, notificationId, pushEventKey]);
      assert.deepEqual(remaining.rows[0], { users: 0, subscriptions: 0, notifications: 0, events: 0, deliveries: 0 },
        'The isolated test database must contain no concurrent-push fixtures after cleanup.');
    } catch (cleanupError) {
      failure = failure
        ? new AggregateError([failure, cleanupError], 'Concurrent push test and fixture cleanup both failed.')
        : cleanupError;
    }
  }
  if (failure) throw failure;
}

async function verifyPushQueueRetriesTemporaryExpoFailure() {
  const recipientId = `vs_${marker}_outage_recipient`;
  const actorId = `vs_${marker}_outage_actor`;
  const notificationId = randomUUID();
  const subscriptionId = randomUUID();
  const deviceId = randomUUID();
  const socialEventKey = `push-outage:${marker}`;
  const pushEventKey = `social:${socialEventKey}`;
  const fetchHook = fileURLToPath(new URL('./helpers/push-shutdown-fetch.mjs', import.meta.url));
  pushWorkerUserIds.push(recipientId, actorId);
  pushWorkerNotificationIds.push(notificationId);
  pushWorkerSubscriptionIds.push(subscriptionId);
  pushWorkerEventKeys.push(socialEventKey, pushEventKey);

  let worker;
  let failure;
  try {
    const activeSubscriptions = Number((await pool.query(`SELECT count(*)::int AS count FROM push_subscriptions
      WHERE notifications_enabled AND revoked_at IS NULL`)).rows[0].count);
    assert.equal(activeSubscriptions, 0,
      'The isolated database must have no pre-existing push targets before starting the outage test worker.');
    const activeDeliveries = Number((await pool.query(`SELECT count(*)::int AS count FROM push_notification_deliveries
      WHERE status IN ('pending','sending')`)).rows[0].count);
    assert.equal(activeDeliveries, 0,
      'The isolated database must have no unrelated pending push deliveries before starting the outage test worker.');

    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2),($3,$4)', [
      recipientId, `OutageRecipient${marker.slice(0, 6)}`, actorId, `OutageActor${marker.slice(0, 6)}`,
    ]);
    await pool.query(`INSERT INTO push_subscriptions
      (id,owner_id,device_id,device_secret_hash,platform,notifications_enabled,expo_push_token)
      VALUES($1,$2,$3,$4,'expo',true,$5)`,
    [subscriptionId, recipientId, deviceId, `synthetic-${marker}`, `ExponentPushToken[synthetic-${marker}]`]);
    await pool.query(`INSERT INTO social_notifications
      (id,recipient_id,actor_id,kind,event_key,notification_body)
      VALUES($1,$2,$3,'account_appeal',$4,'Synthetic push queue temporary outage test')`,
    [notificationId, recipientId, actorId, socialEventKey]);

    worker = await startNormalApiWorkers({
      envOverrides: { AFFILLI_PUSH_SHUTDOWN_FETCH_MODE: 'fail-once' },
      nodeArgs: ['--import', fetchHook],
    });
    const failureDeadline = Date.now() + 20_000;
    let pending;
    while (Date.now() < failureDeadline) {
      if (worker.getOutput().includes('PUSH_SHUTDOWN_TEST_EXPO_REQUEST_FAILED_ONCE')) {
        pending = (await pool.query(`SELECT d.id,d.status,d.attempts,
            d.next_attempt_at AS "nextAttemptAt",d.sent_at AS "sentAt",e.id AS "eventId"
          FROM push_notification_deliveries d
          JOIN push_notification_events e ON e.id=d.event_id
          WHERE e.recipient_id=$1 AND e.event_key=$2 AND d.subscription_id=$3`,
        [recipientId, pushEventKey, subscriptionId])).rows[0];
        if (pending?.status === 'pending') break;
      }
      if (!worker.isRunning()) {
        throw new Error(`Outage test API exited before the mocked Expo failure.\n${worker.getOutput()}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(worker.getOutput().includes('PUSH_SHUTDOWN_TEST_EXPO_REQUEST_FAILED_ONCE'),
      `Worker did not reach the one-time mocked Expo failure.\n${worker.getOutput()}`);
    assert.equal(pending?.status, 'pending', 'A temporary Expo error must return the delivery to pending.');
    assert.equal(pending?.attempts, 1, 'The failed first request must count as one delivery attempt.');
    assert.ok(new Date(pending.nextAttemptAt).getTime() > Date.now(),
      'The failed delivery must remain in backoff before its next attempt.');
    assert.equal(pending?.sentAt, null, 'A failed provider request must not be marked as sent.');

    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const duringBackoff = (await pool.query(`SELECT d.status,d.attempts,d.next_attempt_at AS "nextAttemptAt",
        d.sent_at AS "sentAt",e.id AS "eventId"
      FROM push_notification_deliveries d
      JOIN push_notification_events e ON e.id=d.event_id
      WHERE e.recipient_id=$1 AND e.event_key=$2 AND d.subscription_id=$3`,
    [recipientId, pushEventKey, subscriptionId])).rows[0];
    assert.equal(duringBackoff?.status, 'pending', 'The delivery must stay pending during the retry delay.');
    assert.equal(duringBackoff?.attempts, 1, 'The worker must not retry before the backoff expires.');
    assert.ok(new Date(duringBackoff.nextAttemptAt).getTime() > Date.now(),
      'The scheduled retry must still be in the future during backoff.');
    assert.equal(duringBackoff?.sentAt, null);
    assert.equal((worker.getOutput().match(/PUSH_SHUTDOWN_TEST_EXPO_REQUEST_FAILED_ONCE/g) ?? []).length, 1);
    assert.equal((worker.getOutput().match(/PUSH_SHUTDOWN_TEST_EXPO_REQUEST_SUCCEEDED/g) ?? []).length, 0,
      'The mocked provider must not succeed before the retry time.');

    const backoffCounts = (await pool.query(`SELECT
        (SELECT count(*)::int FROM social_notifications WHERE recipient_id=$1 AND event_key=$2) AS "inAppCount",
        (SELECT count(*)::int FROM push_notification_events WHERE recipient_id=$1 AND event_key=$3) AS "eventCount",
        (SELECT count(*)::int FROM push_notification_deliveries WHERE event_id=$4 AND subscription_id=$5) AS "deliveryCount"`,
    [recipientId, socialEventKey, pushEventKey, duringBackoff.eventId, subscriptionId])).rows[0];
    assert.deepEqual(backoffCounts, { inAppCount: 1, eventCount: 1, deliveryCount: 1 },
      'The source notification, event, and delivery must each exist once during backoff.');

    const retryDeadline = Date.now() + 30_000;
    let delivered;
    while (Date.now() < retryDeadline) {
      delivered = (await pool.query(`SELECT d.id,d.status,d.attempts,d.sent_at AS "sentAt",
          e.id AS "eventId"
        FROM push_notification_deliveries d
        JOIN push_notification_events e ON e.id=d.event_id
        WHERE e.recipient_id=$1 AND e.event_key=$2 AND d.subscription_id=$3`,
      [recipientId, pushEventKey, subscriptionId])).rows[0];
      if (delivered?.status === 'delivered') break;
      if (!worker.isRunning()) {
        throw new Error(`Outage test API exited before retrying the synthetic delivery.\n${worker.getOutput()}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(worker.getOutput().includes('PUSH_SHUTDOWN_TEST_EXPO_REQUEST_SUCCEEDED'),
      `Worker did not reach the successful mocked Expo retry.\n${worker.getOutput()}`);
    assert.equal((worker.getOutput().match(/PUSH_SHUTDOWN_TEST_EXPO_REQUEST_FAILED_ONCE/g) ?? []).length, 1,
      'The mocked provider must fail exactly once.');
    assert.equal((worker.getOutput().match(/PUSH_SHUTDOWN_TEST_EXPO_REQUEST_SUCCEEDED/g) ?? []).length, 1,
      'The worker must make exactly one successful retry request.');
    assert.equal(delivered?.status, 'delivered', 'A successful retry must mark the delivery delivered.');
    assert.equal(delivered?.attempts, 2, 'The retry must reuse the original delivery row.');
    assert.ok(delivered?.sentAt, 'A successful retry must persist the delivery confirmation.');

    const counts = (await pool.query(`SELECT
        (SELECT count(*)::int FROM social_notifications WHERE recipient_id=$1 AND event_key=$2) AS "inAppCount",
        (SELECT count(*)::int FROM push_notification_events WHERE recipient_id=$1 AND event_key=$3) AS "eventCount",
        (SELECT count(*)::int FROM push_notification_deliveries WHERE event_id=$4 AND subscription_id=$5) AS "deliveryCount"`,
    [recipientId, socialEventKey, pushEventKey, delivered.eventId, subscriptionId])).rows[0];
    assert.deepEqual(counts, { inAppCount: 1, eventCount: 1, deliveryCount: 1 },
      'The successful retry must not duplicate the notification, event, or delivery.');
    const stopped = await worker.stop();
    assert.equal(stopped.code, 0, 'The outage test worker must stop cleanly after SIGTERM.');
    assert.equal(stopped.signal, null, 'A gracefully stopped outage test worker must not need forced termination.');
  } catch (error) {
    failure = error;
  } finally {
    if (worker) {
      try {
        await worker.stop();
      } catch (stopError) {
        failure = failure
          ? new AggregateError([failure, stopError], 'Push outage test and worker cleanup both failed.')
          : stopError;
      }
    }
    await pool.query(`UPDATE push_subscriptions SET notifications_enabled=false,revoked_at=now(),updated_at=now()
      WHERE id=$1 AND owner_id=$2`, [subscriptionId, recipientId]);
  }
  if (failure) throw failure;
}

async function verifyPushOptOutStopsDelayedRetry() {
  const recipientId = `vs_${marker}_optout_recipient`;
  const actorId = `vs_${marker}_optout_actor`;
  const notificationId = randomUUID();
  const eventId = randomUUID();
  const deliveryId = randomUUID();
  const subscriptionId = randomUUID();
  const deviceId = randomUUID();
  const socialEventKey = `follow:${actorId}:${marker}`;
  const pushEventKey = `social:${socialEventKey}`;
  const fetchHook = fileURLToPath(new URL('./helpers/push-shutdown-fetch.mjs', import.meta.url));
  pushWorkerUserIds.push(recipientId, actorId);
  pushWorkerNotificationIds.push(notificationId);
  pushWorkerSubscriptionIds.push(subscriptionId);
  pushWorkerEventKeys.push(socialEventKey, pushEventKey);

  let worker;
  let failure;
  try {
    const activeSubscriptions = Number((await pool.query(`SELECT count(*)::int AS count FROM push_subscriptions
      WHERE notifications_enabled AND revoked_at IS NULL`)).rows[0].count);
    assert.equal(activeSubscriptions, 0,
      'The isolated database must have no unrelated active push subscriptions before the opt-out test.');
    const activeDeliveries = Number((await pool.query(`SELECT count(*)::int AS count FROM push_notification_deliveries
      WHERE status IN ('pending','sending')`)).rows[0].count);
    assert.equal(activeDeliveries, 0,
      'The isolated database must have no unrelated pending push deliveries before the opt-out test.');

    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2),($3,$4)', [
      recipientId, `OptOutRecipient${marker.slice(0, 6)}`, actorId, `OptOutActor${marker.slice(0, 6)}`,
    ]);
    await pool.query(`INSERT INTO push_notification_preferences(user_id,all_push_enabled)
      VALUES($1,true)`, [recipientId]);
    await pool.query(`INSERT INTO push_subscriptions
      (id,owner_id,device_id,device_secret_hash,platform,notifications_enabled,expo_push_token)
      VALUES($1,$2,$3,$4,'expo',true,$5)`,
    [subscriptionId, recipientId, deviceId, `synthetic-optout-${marker}`, `ExponentPushToken[optout-${marker}]`]);
    await pool.query(`INSERT INTO social_notifications
      (id,recipient_id,actor_id,kind,event_key,notification_body)
      VALUES($1,$2,$3,'follow',$4,'Synthetic queued follow notification')`,
    [notificationId, recipientId, actorId, socialEventKey]);
    await pool.query(`INSERT INTO push_notification_events
      (id,recipient_id,event_key,title,body,data,is_eligible,created_at,expires_at)
      VALUES($1,$2,$3,'Synthetic follow','Synthetic queued follow notification',$4::jsonb,true,now(),now()+interval '1 hour')`,
    [eventId, recipientId, pushEventKey,
      JSON.stringify({ sourceType: 'social_notification', sourceId: notificationId })]);
    await pool.query(`INSERT INTO push_notification_deliveries
      (id,event_id,subscription_id,status,attempts,next_attempt_at,last_error)
      VALUES($1,$2,$3,'pending',1,now()+interval '1 minute','Synthetic initial provider failure')`,
    [deliveryId, eventId, subscriptionId]);

    worker = await startNormalApiWorkers({
      envOverrides: { AFFILLI_PUSH_SHUTDOWN_FETCH_MODE: 'forbid' },
      nodeArgs: ['--import', fetchHook],
    });

    // Turn push off while the retry is still delayed, then make this synthetic
    // delivery due so the worker can exercise the normal retry path promptly.
    await pool.query(`UPDATE push_notification_preferences
      SET all_push_enabled=false,updated_at=now() WHERE user_id=$1`, [recipientId]);
    const stillDelayed = (await pool.query(`SELECT status,attempts,next_attempt_at AS "nextAttemptAt"
      FROM push_notification_deliveries WHERE id=$1`, [deliveryId])).rows[0];
    assert.equal(stillDelayed?.status, 'pending');
    assert.equal(stillDelayed?.attempts, 1);
    assert.ok(new Date(stillDelayed.nextAttemptAt).getTime() > Date.now(),
      'The retry must still be delayed when the user turns push off.');

    await pool.query(`UPDATE push_notification_deliveries
      SET next_attempt_at=now()-interval '1 second'
      WHERE id=$1 AND status='pending' AND attempts=1`, [deliveryId]);

    const retryDeadline = Date.now() + 30_000;
    let delivery;
    while (Date.now() < retryDeadline) {
      delivery = (await pool.query(`SELECT status,attempts,sent_at AS "sentAt"
        FROM push_notification_deliveries WHERE id=$1`, [deliveryId])).rows[0];
      if (delivery?.status === 'delivered') break;
      if (!worker.isRunning()) {
        throw new Error(`Opt-out test worker exited before suppressing the queued retry.\n${worker.getOutput()}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const workerOutput = worker.getOutput();
    assert.doesNotMatch(workerOutput, /PUSH_TEST_UNEXPECTED_PROVIDER_REQUEST/,
      `The worker sent a provider request after push was disabled.\n${workerOutput}`);
    assert.equal(delivery?.status, 'delivered',
      `The worker must close the suppressed retry without calling the provider.\n${workerOutput}`);
    assert.equal(delivery?.attempts, 2, 'The worker must process the existing retry row exactly once.');
    assert.ok(delivery?.sentAt, 'A suppressed retry must be finalized so it cannot loop.');

    const inbox = (await pool.query(`SELECT id,read FROM social_notifications
      WHERE id=$1 AND recipient_id=$2`, [notificationId, recipientId])).rows[0];
    assert.deepEqual(inbox, { id: notificationId, read: false },
      'Disabling push must leave the unread in-app notification available.');
    const counts = (await pool.query(`SELECT
        (SELECT count(*)::int FROM push_notification_events WHERE id=$1 AND recipient_id=$2) AS "eventCount",
        (SELECT count(*)::int FROM push_notification_deliveries WHERE id=$3 AND event_id=$1) AS "deliveryCount"`,
    [eventId, recipientId, deliveryId])).rows[0];
    assert.deepEqual(counts, { eventCount: 1, deliveryCount: 1 },
      'Suppressing a retry must preserve its single event and delivery record.');

    const stopped = await worker.stop();
    assert.equal(stopped.code, 0, 'The opt-out test worker must stop cleanly after SIGTERM.');
    assert.equal(stopped.signal, null, 'The opt-out test worker must not require forced termination.');
    worker = null;
  } catch (error) {
    failure = error;
  } finally {
    if (worker) {
      try {
        await worker.stop();
      } catch (stopError) {
        failure = failure
          ? new AggregateError([failure, stopError], 'Push opt-out test and worker cleanup both failed.')
          : stopError;
      }
    }
    try {
      await pool.query('DELETE FROM push_notification_deliveries WHERE id=$1 AND event_id=$2',
        [deliveryId, eventId]);
      await pool.query('DELETE FROM push_notification_events WHERE id=$1 AND recipient_id=$2 AND event_key=$3',
        [eventId, recipientId, pushEventKey]);
      await pool.query('DELETE FROM social_notifications WHERE id=$1 AND recipient_id=$2',
        [notificationId, recipientId]);
      await pool.query('DELETE FROM push_subscriptions WHERE id=$1 AND owner_id=$2',
        [subscriptionId, recipientId]);
      await pool.query('DELETE FROM push_notification_preferences WHERE user_id=$1', [recipientId]);
      await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [[recipientId, actorId]]);
      const remaining = (await pool.query(`SELECT
          (SELECT count(*)::int FROM community_users WHERE id=ANY($1::text[])) AS "users",
          (SELECT count(*)::int FROM push_notification_preferences WHERE user_id=$2) AS "preferences",
          (SELECT count(*)::int FROM social_notifications WHERE id=$3) AS "notifications",
          (SELECT count(*)::int FROM push_subscriptions WHERE id=$4) AS "subscriptions",
          (SELECT count(*)::int FROM push_notification_events WHERE id=$5) AS "events",
          (SELECT count(*)::int FROM push_notification_deliveries WHERE id=$6) AS "deliveries"`,
      [[recipientId, actorId], recipientId, notificationId, subscriptionId, eventId, deliveryId])).rows[0];
      assert.deepEqual(remaining, {
        users: 0, preferences: 0, notifications: 0, subscriptions: 0, events: 0, deliveries: 0,
      }, 'The isolated test database must contain no push opt-out fixtures after cleanup.');
    } catch (cleanupError) {
      failure = failure
        ? new AggregateError([failure, cleanupError], 'Push opt-out test and fixture cleanup both failed.')
        : cleanupError;
    }
  }
  if (failure) throw failure;
}

async function verifyConversationMuteStopsDelayedDirectMessageRetry() {
  const recipientId = `vs_${marker}_mute_recipient`;
  const senderId = `vs_${marker}_mute_sender`;
  const conversationId = randomUUID();
  const messageId = randomUUID();
  const eventId = randomUUID();
  const deliveryId = randomUUID();
  const subscriptionId = randomUUID();
  const deviceId = randomUUID();
  const messageBody = `Synthetic queued direct message ${marker}`;
  const eventKey = `dm:${messageId}`;
  const fetchHook = fileURLToPath(new URL('./helpers/push-shutdown-fetch.mjs', import.meta.url));
  pushWorkerUserIds.push(recipientId, senderId);
  pushWorkerSubscriptionIds.push(subscriptionId);
  pushWorkerEventKeys.push(eventKey);
  pushWorkerConversationIds.push(conversationId);
  pushWorkerMessageIds.push(messageId);

  let worker;
  let failure;
  try {
    const activeSubscriptions = Number((await pool.query(`SELECT count(*)::int AS count FROM push_subscriptions
      WHERE notifications_enabled AND revoked_at IS NULL`)).rows[0].count);
    assert.equal(activeSubscriptions, 0,
      'The isolated database must have no unrelated active push subscriptions before the mute test.');
    const activeDeliveries = Number((await pool.query(`SELECT count(*)::int AS count FROM push_notification_deliveries
      WHERE status IN ('pending','sending')`)).rows[0].count);
    assert.equal(activeDeliveries, 0,
      'The isolated database must have no unrelated pending deliveries before the mute test.');

    const recipientToken = await seed(recipientId, `${recipientId}@example.com`);
    await seed(senderId, `${senderId}@example.com`);
    await pool.query(`INSERT INTO conversations(id,user_low,user_high)
      VALUES($1,least($2::text,$3::text),greatest($2::text,$3::text))`,
    [conversationId, recipientId, senderId]);
    await pool.query(`INSERT INTO push_subscriptions
      (id,owner_id,device_id,device_secret_hash,platform,notifications_enabled,expo_push_token)
      VALUES($1,$2,$3,$4,'expo',true,$5)`,
    [subscriptionId, recipientId, deviceId, `synthetic-mute-${marker}`, `ExponentPushToken[mute-${marker}]`]);
    await pool.query(`INSERT INTO direct_messages(id,thread_id,sender_id,client_id,body)
      VALUES($1,$2,$3,$4,$5)`,
    [messageId, conversationId, senderId, randomUUID(), messageBody]);
    await pool.query(`INSERT INTO push_notification_events
      (id,recipient_id,event_key,title,body,data,is_eligible,created_at,expires_at)
      VALUES($1,$2,$3,'New message','Synthetic queued direct message',$4::jsonb,true,now(),now()+interval '1 hour')`,
    [eventId, recipientId, eventKey,
      JSON.stringify({ sourceType: 'direct_message', sourceId: messageId, messageContent: 'hidden' })]);
    await pool.query(`INSERT INTO push_notification_deliveries
      (id,event_id,subscription_id,status,attempts,next_attempt_at,last_error)
      VALUES($1,$2,$3,'pending',1,now()+interval '1 minute','Synthetic initial provider failure')`,
    [deliveryId, eventId, subscriptionId]);

    const queued = (await pool.query(`SELECT status,attempts,next_attempt_at AS "nextAttemptAt"
      FROM push_notification_deliveries WHERE id=$1`, [deliveryId])).rows[0];
    assert.equal(queued?.status, 'pending');
    assert.equal(queued?.attempts, 1);
    assert.ok(new Date(queued.nextAttemptAt).getTime() > Date.now(),
      'The push retry must be delayed before the recipient mutes the conversation.');

    const muteResponse = await api(`/conversations/${conversationId}/push-mute`, recipientToken,
      { muted: true }, 200, 'PUT');
    assert.deepEqual(muteResponse, { muted: true });
    assert.equal(Number((await pool.query(`SELECT count(*)::int AS count FROM conversation_push_mutes
      WHERE conversation_id=$1 AND user_id=$2`, [conversationId, recipientId])).rows[0].count), 1,
    'The recipient’s conversation mute must be active before retrying the queued push.');

    const messages = await api(`/conversations/${conversationId}/messages`, recipientToken, undefined, 200);
    assert.ok(messages.items.some((message) =>
      message.id === messageId && message.body === messageBody && message.deletedAt === null),
    'Muting push must leave the original direct message available in chat.');

    worker = await startNormalApiWorkers({
      envOverrides: { AFFILLI_PUSH_SHUTDOWN_FETCH_MODE: 'forbid' },
      nodeArgs: ['--import', fetchHook],
    });
    await pool.query(`UPDATE push_notification_deliveries SET next_attempt_at=now()-interval '1 second'
      WHERE id=$1 AND status='pending' AND attempts=1`, [deliveryId]);

    const retryDeadline = Date.now() + 30_000;
    let delivery;
    while (Date.now() < retryDeadline) {
      delivery = (await pool.query(`SELECT status,attempts,sent_at AS "sentAt"
        FROM push_notification_deliveries WHERE id=$1`, [deliveryId])).rows[0];
      if (delivery?.status === 'delivered') break;
      if (!worker.isRunning()) {
        throw new Error(`Mute test worker exited before suppressing the queued retry.\n${worker.getOutput()}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const workerOutput = worker.getOutput();
    assert.doesNotMatch(workerOutput, /PUSH_TEST_UNEXPECTED_PROVIDER_REQUEST/,
      `The worker called the push provider after the conversation was muted.\n${workerOutput}`);
    assert.equal(delivery?.status, 'delivered',
      `The worker must finalize the muted retry without calling the provider.\n${workerOutput}`);
    assert.equal(delivery?.attempts, 2, 'The worker must process the existing retry row exactly once.');
    assert.ok(delivery?.sentAt, 'The suppressed retry must be finalized so it cannot loop.');

    const preservedMessage = (await pool.query(`SELECT body,deleted_at AS "deletedAt",read_at AS "readAt"
      FROM direct_messages WHERE id=$1 AND thread_id=$2`, [messageId, conversationId])).rows[0];
    assert.deepEqual(preservedMessage, { body: messageBody, deletedAt: null, readAt: null },
      'Suppressing a muted push must not delete or mark the direct message as read.');

    const stopped = await worker.stop();
    assert.equal(stopped.code, 0, 'The mute test worker must stop cleanly after SIGTERM.');
    assert.equal(stopped.signal, null, 'The mute test worker must not require forced termination.');
    worker = null;
  } catch (error) {
    failure = error;
  } finally {
    if (worker) {
      try {
        await worker.stop();
      } catch (stopError) {
        failure = failure
          ? new AggregateError([failure, stopError], 'Conversation mute test and worker cleanup both failed.')
          : stopError;
      }
    }
    try {
      await pool.query(`UPDATE push_subscriptions
        SET notifications_enabled=false,revoked_at=now(),updated_at=now()
        WHERE id=$1 AND owner_id=$2`, [subscriptionId, recipientId]);
    } catch (cleanupError) {
      failure = failure
        ? new AggregateError([failure, cleanupError], 'Conversation mute test and subscription cleanup both failed.')
        : cleanupError;
    }
  }
  if (failure) throw failure;
}

async function uploadBytes(token, purpose, bytes, contentType = 'image/png') {
  const requested = await api('/visual-story-media', token, { purpose, contentType, size: bytes.length }, 200);
  mediaIds.add(requested.id);
  const put = await fetch(requested.uploadUrl, { method: 'PUT', headers: { 'Content-Type': contentType }, body: bytes });
  assert.equal(put.status, 200, `Private upload failed (${put.status})`);
  const ready = await api(`/visual-story-media/${requested.id}/complete`, token, {}, 200);
  assert.equal(ready.id, requested.id);
  return requested.id;
}

async function uploadReceipt(token, paymentId, clientId, bytes) {
  const signed = await api(`/visual-story-payments/${paymentId}/receipt`, token,
    { clientId, contentType: 'image/png', size: bytes.length }, 200);
  mediaIds.add(clientId);
  const put = await fetch(signed.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: bytes });
  assert.equal(put.status, 200, `Receipt upload failed (${put.status})`);
  return api(`/visual-story-payments/${paymentId}/receipt/complete`, token, { clientId }, 200);
}

async function uploadSharedReceipt(token, paymentId, clientId, bytes) {
  sharedPaymentUploads.push({ paymentId, clientId });
  const signed = await api(`/community-chat/payment-requests/${paymentId}/receipt`, token,
    { clientId, contentType: 'image/png', size: bytes.length }, 200);
  const put = await fetch(signed.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: bytes });
  assert.equal(put.status, 200, `Shared receipt upload failed (${put.status})`);
  return api(`/community-chat/payment-requests/${paymentId}/receipt/complete`, token, { clientId }, 200);
}

async function createPayment(userToken, clientId = randomUUID()) {
  return api('/visual-story-payments', userToken, { clientId }, 201);
}

function makeIban() {
  const bban = '0000000000000000000000';
  const rearranged = `${bban}TR00`;
  let remainder = 0;
  for (const char of rearranged) {
    const piece = char >= 'A' ? String(char.charCodeAt(0) - 55) : char;
    for (const digit of piece) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return `TR${String(98 - remainder).padStart(2, '0')}${bban}`;
}

const sharp = (await import('sharp')).default;
const receiptColor = (purpose) => {
  const hash = createHash('sha256').update(`${marker}:visual-story-receipt:${purpose}`).digest();
  return { r: hash[0], g: hash[1], b: hash[2] };
};
const receiptA = await sharp({ create: { width: 2, height: 2, channels: 3, background: receiptColor('receipt-a') } }).png().toBuffer();
const receiptB = await sharp({ create: { width: 2, height: 2, channels: 3, background: receiptColor('receipt-b') } }).png().toBuffer();
const receiptC = await sharp({ create: { width: 2, height: 2, channels: 3, background: receiptColor('receipt-c') } }).png().toBuffer();
const sharedCreatorReceipt = await sharp({ create: { width: 2, height: 2, channels: 3, background: receiptColor('shared-creator') } }).png().toBuffer();
const sharedBookReceipt = await sharp({ create: { width: 2, height: 2, channels: 3, background: receiptColor('shared-book') } }).png().toBuffer();
const sceneImageBytes = await sharp({ create: { width: 4, height: 3, channels: 3, background: { r: 45, g: 72, b: 110 } } }).png().toBuffer();

let authorToken, readerToken, adminToken, sharedToken, firstPayment, creatorPayment, sharedCreatorPayment, sharedCreatorClientId, coverMediaId, sceneMediaId;
let chapterOne, story;

try {
  await acquireVisualStorySuiteLease();
  await ensureIsolatedUniqueIndex('push_notification_events', 'push_notification_event_owner_key', ['recipient_id', 'event_key']);
  await ensureIsolatedUniqueIndex('push_notification_deliveries', 'push_delivery_event_subscription', ['event_id', 'subscription_id']);
  settingsSnapshot = (await pool.query('SELECT * FROM visual_story_settings WHERE id=true')).rows[0] ?? null;
  bankSnapshot = (await pool.query('SELECT * FROM community_chat_membership_settings WHERE id=true')).rows[0] ?? null;
  createdSettings = !settingsSnapshot;
  createdBank = !bankSnapshot;

  await check('Missing test database rejects worker suppression before listening', () =>
    rejectUnsafeWorkerSuppression({ VISUAL_STORY_TEST_DATABASE_URL: '' }));
  await check('Mismatched test database rejects worker suppression before listening', () =>
    rejectUnsafeWorkerSuppression({ VISUAL_STORY_TEST_DATABASE_URL: 'postgres://invalid.invalid/not-the-test-database' }));
  await check('Production mode rejects test-only worker suppression before listening', () =>
    rejectUnsafeWorkerSuppression({ NODE_ENV: 'production' }));
  await check('Deployment marker rejects test-only worker suppression before listening', () =>
    rejectUnsafeWorkerSuppression({ REPLIT_DEPLOYMENT: '1' }));
  await startIsolatedApi();
  await check('Dedicated development test database permits isolated API startup', async () => {
    for (let attempt = 0; attempt < 40 && !backgroundWorkersDisabledLogSeen; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(backgroundWorkersDisabledLogSeen, true);
  });
  const startUi = await readFile(new URL('../../components/writer/WriterStart.tsx', import.meta.url), 'utf8');
  const mobileHome = await readFile(new URL('../../app/(tabs)/index.tsx', import.meta.url), 'utf8');
  const webWriter = await readFile(new URL('../../afilli-web/src/pages/writer.tsx', import.meta.url), 'utf8');
  const webStories = await readFile(new URL('../../afilli-web/src/pages/visual-stories.tsx', import.meta.url), 'utf8');
  const webHome = await readFile(new URL('../../afilli-web/src/pages/home.tsx', import.meta.url), 'utf8');
  const webHandoff = await readFile(new URL('../../afilli-web/src/pages/web-handoff.tsx', import.meta.url), 'utf8');
  const webCheckout = await readFile(new URL('../../afilli-web/src/components/community-payment-checkout.tsx', import.meta.url), 'utf8');
  const adminPaymentQueue = await readFile(new URL('../../afilli-web/src/components/chat-salon-membership-admin.tsx', import.meta.url), 'utf8');
  const mobilePurchase = await readFile(new URL('../../app/web-purchase.tsx', import.meta.url), 'utf8');
  const mobileStoryLibrary = await readFile(new URL('../../components/visual-story/VisualStoryLibrary.tsx', import.meta.url), 'utf8');
  const mobileStoryEditor = await readFile(new URL('../../components/visual-story/VisualStoryEditor.tsx', import.meta.url), 'utf8');
  const mobileStoryDiscovery = await readFile(new URL('../../components/visual-story/VisualStoryDiscovery.tsx', import.meta.url), 'utf8');
  const webStyles = await readFile(new URL('../../afilli-web/src/index.css', import.meta.url), 'utf8');
  const nativeRoutes = await readFile(new URL('../../lib/native-push-routing.ts', import.meta.url), 'utf8');
  const pushSource = await readFile(new URL('../src/lib/push-notifications.ts', import.meta.url), 'utf8');

  await check('Android writer menu exposes Visual Story', () => assert.match(startUi, /Görsel Hikâye Yaz/));
  await check('Android writer menu preserves normal book creation', () => assert.match(startUi, /Normal Kitap Yaz/));
  await check('Android provides a public discovery entry', () => assert.match(mobileHome, /visual-stories|gorsel-hikayeler/));
  await check('Android home has a separate recommended Visual Story shelf', () => {
    assert.match(mobileHome, /home-visual-story-section/);
    assert.match(mobileHome, /useGetVisualStories/);
  });
  await check('Web home has a separate recommended Visual Story shelf', () => {
    assert.match(webHome, /home-visual-story-section/);
    assert.match(webHome, /useGetVisualStories/);
  });
  await check('Both discovery screens search and filter Visual Stories separately', () => {
    assert.match(mobileStoryDiscovery, /visual-story-search/);
    assert.match(mobileStoryDiscovery, /VISUAL_STORY_CATEGORIES/);
    assert.match(webStories, /visual-story-search/);
    assert.match(webStories, /filter-visual-/);
  });
  await check('Story covers and scene art use landscape crop without stretching', () => {
    assert.match(webStyles, /\.vs-cover \{[^}]*aspect-ratio:16\/9/);
    assert.match(webStyles, /\.vs-scene-image img \{[^}]*object-fit:cover/);
    assert.match(mobileStoryEditor, /aspectRatio: 16 \/ 9/);
  });
  await check('Android and web editors expose add, remove and reorder controls', () => {
    for (const source of [mobileStoryEditor, webStories]) {
      assert.match(source, /visual-story-scene-add/);
      assert.match(source, /visual-story-scene-remove-/);
      assert.match(source, /visual-story-scene-up-/);
      assert.match(source, /visual-story-scene-down-/);
      assert.doesNotMatch(source, /\b200\s*(?:kelime|words?)\b|WORDS_PER_SCENE|maxWords\s*=\s*200|slice\(\s*0\s*,\s*200\s*\)/i);
    }
  });
  await check('Web writer menu exposes Visual Story', () => assert.match(webWriter, /Görsel Hikâye Yaz/));
  await check('Web home provides public discovery', () => assert.match(webHome, /Görsel Hikâyeler/));
  await check('Web story page supports device sharing', () => assert.match(webStories, /navigator\.share/));
  await check('Web Visual Story checkout uses the shared request and bank flow', () => {
    assert.match(webStories, /useCreateCommunityChatPaymentRequest/);
    assert.match(webStories, /CommunityPaymentCheckoutDialog/);
    assert.match(webCheckout, /Dekont gönderimi ödeme onayı değildir/);
  });
  await check('Web admin has a Visual Story payment review queue', () => {
    assert.match(adminPaymentQueue, /tab-visual-story-payment-queue/);
    assert.match(adminPaymentQueue, /visual_story_book_access/);
  });
  await check('Native Visual Story access opens the secure web checkout', () => {
    assert.match(mobileStoryLibrary, /kind: 'visual_story_creator_access'/);
    assert.match(mobileStoryEditor, /kind: 'visual_story_book_access'/);
    assert.match(mobilePurchase, /visual_story_book_access/);
    assert.match(webHandoff, /purchase=creator_access/);
  });
  await check('Web story editor retains offline draft code', () => assert.match(webStories, /localStorage|afilli-visual-draft/));
  await check('Web editor prevents overwriting newer edits', () => assert.match(webStories, /saveLock|Daha yeni değişiklikler/));
  await check('Mobile push router admits story reader routes', () => assert.match(nativeRoutes, /visual-story\/\$\{uuid\}/));
  await check('Push worker queries story notification identifiers', () => assert.match(pushSource, /visual_story_book_id AS "visualStoryBookId"/));
  await check('Mobile route allowlist rejects external paths', () => assert.equal(safeNativePushPath('//outside.example'), null));
  await check('Mobile route allowlist accepts story reader route', () => assert.equal(safeNativePushPath(`/visual-story/${randomUUID()}`)?.startsWith('/visual-story/'), true));
  await check('Mobile route allowlist accepts author editor route', () => assert.equal(safeNativePushPath(`/visual-story-editor/${randomUUID()}`)?.startsWith('/visual-story-editor/'), true));
  await check('Push payload directs story interactions to the story', () => {
    const id = randomUUID(), chapter = randomUUID();
    const result = buildSocialPushNotification({
      id: randomUUID(), recipientId: userIds[0], actorId: userIds[1], actorName: 'Test Reader',
      kind: 'visual_story_comment', eventKey: 'test', threadId: null, bookId: null, videoId: null,
      bulletinId: null, commentId: null, chapterId: null, visualStoryBookId: id,
      visualStoryChapterId: chapter, notificationBody: null, createdAt: new Date(),
    });
    assert.match(result.data.mobileTarget, new RegExp(`/visual-story/${id}`));
    assert.match(result.data.webTarget, new RegExp(`/gorsel-hikaye/${id}`));
  });

  authorToken = await seed(userIds[0], emails[0]);
  readerToken = await seed(userIds[1], emails[1]);
  adminToken = await seed(userIds[2], emails[2], 'superadmin');
  sharedToken = await seed(userIds[3], emails[3]);
  await check('Two API workers create one push from the same source notification', () =>
    verifyConcurrentPushWorkersDiscoverSourceOnce());
  await check('Normal API worker removes only the due scheduled book', () =>
    verifyScheduledBookRemovalWorker(userIds[0], userIds[2]));
  await check('Push notification survives a temporary Expo outage without duplicates', () =>
    verifyPushQueueRetriesTemporaryExpoFailure());
  await check('Push opt-out suppresses a delayed retry and preserves the in-app notification', () =>
    verifyPushOptOutStopsDelayedRetry());
  await check('Conversation mute suppresses a delayed direct-message push without deleting chat history', () =>
    verifyConversationMuteStopsDelayedDirectMessageRetry());
  await check('Push notification remains recoverable after SIGTERM and retries without duplicates', () =>
    verifyPushQueueSurvivesShutdown());
  await check('New book records default to the normal type', async () => {
    normalBookId = randomUUID();
    await pool.query(`INSERT INTO authored_books(id,author_id,local_id,title,body,publication,published_at,published_data)
      VALUES($1,$2,$3,$4,'Synthetic body','published',now(),
        jsonb_build_object('title',$4::text,'description','Normal book fixture','genres',jsonb_build_array('Dram'),'chapters','[]'::jsonb))`,
    [normalBookId, userIds[0], `normal-test:${normalBookId}`, `Normal type ${marker.slice(0, 8)}`]);
    const row = (await pool.query('SELECT book_type FROM authored_books WHERE id=$1', [normalBookId])).rows[0];
    assert.equal(row.book_type, 'normal');
  });

  await check('Unauthenticated creator access is denied', async () => api('/visual-stories/access', null, undefined, 401));
  await check('Unauthenticated author library is denied', async () => api('/visual-stories/mine', null, undefined, 401));
  await check('Unauthenticated story creation is denied', async () => api('/visual-stories', null, {}, 401));
  await check('Regular account cannot change admin settings', async () => api('/admin/visual-stories/settings', authorToken,
    { creatorAccessPriceTry: 1, accessEnabled: true, chapterRequestsEnabled: true, reason: 'test' }, 403, 'PUT'));
  await check('Superadmin can read story settings', async () => api('/admin/visual-stories/settings', adminToken, undefined, 200));
  await check('Admin can set a one-time creator fee', async () => {
    const result = await api('/admin/visual-stories/settings', adminToken,
      { creatorAccessPriceTry: 5, accessEnabled: true, chapterRequestsEnabled: true, reason: 'Development integration test' }, 200, 'PUT');
    assert.equal(result.creatorAccessPriceTry, 5);
    assert.equal(result.accessEnabled, true);
  });
  await check('Development checkout receives synthetic IBAN details', async () => {
    const iban = makeIban();
    assert.equal(iban.length, 26);
    await pool.query(`INSERT INTO community_chat_membership_settings(id,bank_name,iban,payee_name,payment_description)
      VALUES(true,'Test Bank',$1,'Afilli Test','SYNTHETIC TEST ONLY')
      ON CONFLICT(id) DO UPDATE SET bank_name='Test Bank',iban=excluded.iban,payee_name='Afilli Test',
        payment_description='SYNTHETIC TEST ONLY'`, [iban]);
    assert.equal((await pool.query('SELECT iban FROM community_chat_membership_settings WHERE id=true')).rows[0].iban, iban);
  });
  await check('Shared creator checkout is blocked for native API calls', async () => api(
    '/community-chat/payment-requests', sharedToken,
    { clientId: randomUUID(), purpose: 'visual_story_creator_access' }, 403, 'POST', 'native'));
  await check('Shared creator checkout uses the existing IBAN and remains locked', async () => {
    const clientId = randomUUID();
    sharedCreatorClientId = clientId;
    sharedCreatorPayment = await api('/community-chat/payment-requests', sharedToken,
      { clientId, purpose: 'visual_story_creator_access' }, 201, 'POST', 'web');
    assert.equal(sharedCreatorPayment.request.purpose, 'visual_story_creator_access');
    assert.equal(sharedCreatorPayment.request.status, 'awaiting_payment');
    assert.equal(sharedCreatorPayment.bank.amountTry, 5);
    assert.equal(sharedCreatorPayment.bank.iban, makeIban());
    const access = await api('/visual-stories/access', sharedToken, undefined, 200);
    assert.equal(access.hasAccess, false);
  });
  await check('Shared creator checkout replay is idempotent and open duplicates are rejected', async () => {
    const replay = await api('/community-chat/payment-requests', sharedToken,
      { clientId: sharedCreatorClientId, purpose: 'visual_story_creator_access' }, 201, 'POST', 'web');
    assert.equal(replay.request.id, sharedCreatorPayment.request.id);
    await api('/community-chat/payment-requests', sharedToken,
      { clientId: randomUUID(), purpose: 'visual_story_creator_access' }, 409, 'POST', 'web');
  });
  await check('Shared checkout history and ownership are account-bound', async () => {
    const mine = await api('/community-chat/payment-requests?purpose=visual_story', sharedToken, undefined, 200);
    assert.ok(mine.some((payment) => payment.id === sharedCreatorPayment.request.id));
    await api(`/community-chat/payment-requests/${sharedCreatorPayment.request.id}/checkout`, readerToken, undefined, 404);
  });
  await check('Shared transfer details work without chat access', async () => {
    const result = await api(`/community-chat/payment-requests/${sharedCreatorPayment.request.id}/transfer`, sharedToken,
      { paymentDate: new Date().toISOString().slice(0, 10), bankReference: `SHARED-CREATOR-${marker.slice(0, 10)}` },
      200, 'PATCH');
    assert.equal(result.status, 'awaiting_receipt');
  });
  await check('Shared receipt enters the existing administrator queue without unlocking access', async () => {
    const receipt = await uploadSharedReceipt(sharedToken, sharedCreatorPayment.request.id, randomUUID(), sharedCreatorReceipt);
    assert.equal(receipt.ready, true);
    const queue = await api('/admin/community-chat/payment-requests?purpose=visual_story&status=under_review',
      adminToken, undefined, 200);
    assert.ok(queue.some((payment) => payment.id === sharedCreatorPayment.request.id && payment.receiptReady));
    const access = await api('/visual-stories/access', sharedToken, undefined, 200);
    assert.equal(access.hasAccess, false);
  });
  await check('Shared creator payment approval grants persistent access once', async () => {
    const approved = await api(`/admin/community-chat/payment-requests/${sharedCreatorPayment.request.id}`, adminToken,
      { decision: 'approve', reason: 'Synthetic shared-flow approval' }, 200, 'PUT');
    assert.equal(approved.status, 'approved');
    const replay = await api(`/admin/community-chat/payment-requests/${sharedCreatorPayment.request.id}`, adminToken,
      { decision: 'approve', reason: 'Duplicate synthetic approval' }, 200, 'PUT');
    assert.equal(replay.status, 'approved');
    assert.equal((await pool.query('SELECT COUNT(*)::int AS count FROM visual_story_creator_access WHERE user_id=$1',
      [userIds[3]])).rows[0].count, 1);
    const access = await api('/visual-stories/access', sharedToken, undefined, 200);
    assert.equal(access.hasAccess, true);
  });
  await check('Shared rejection blocks retry until cooldown expires and grants no access', async () => {
    const rejected = await api('/community-chat/payment-requests', readerToken,
      { clientId: randomUUID(), purpose: 'visual_story_creator_access' }, 201, 'POST', 'web');
    const decision = await api(`/admin/community-chat/payment-requests/${rejected.request.id}`, adminToken,
      { decision: 'reject', reason: 'Synthetic shared rejection' }, 200, 'PUT');
    assert.equal(decision.status, 'rejected');
    const retry = await api(`/admin/community-chat/payment-requests/${rejected.request.id}`, adminToken,
      { decision: 'reject', reason: 'Idempotent shared rejection' }, 200, 'PUT');
    assert.equal(retry.status, 'rejected');
    const access = await api('/visual-stories/access', readerToken, undefined, 200);
    assert.equal(access.hasAccess, false);
    const cooldown = await api('/community-chat/payment-requests', readerToken,
      { clientId: randomUUID(), purpose: 'visual_story_creator_access' }, 409, 'POST', 'web');
    assert.equal(cooldown.code, 'payment_reapplication_wait');
    await pool.query(`UPDATE community_chat_payment_requests
      SET retry_after=now()-interval '1 second' WHERE id=$1`, [rejected.request.id]);
    const fresh = await api('/community-chat/payment-requests', readerToken,
      { clientId: randomUUID(), purpose: 'visual_story_creator_access' }, 201, 'POST', 'web');
    assert.notEqual(fresh.request.id, rejected.request.id);
  });
  let sharedChapterRequest, sharedBookPayment, sharedBookPaymentClientId;
  await check('Shared creator can create a book with the existing fifteen-free-chapter rule', async () => {
    const created = await api('/visual-stories', sharedToken, {
      title: `Shared payment story ${marker.slice(0, 8)}`,
      description: 'Synthetic shared checkout fixture', categories: ['Dram'], coverMediaId: null,
    }, 201);
    sharedBookId = created.id;
    for (let index = 0; index < 15; index++) {
      await api(`/visual-stories/${sharedBookId}/chapters`, sharedToken, {}, 201);
    }
    await api(`/visual-stories/${sharedBookId}/chapters`, sharedToken, {}, 409);
  });
  await check('Chapter package request and admin offer keep the book-specific terms', async () => {
    sharedChapterRequest = await api(`/visual-stories/${sharedBookId}/chapter-requests`, sharedToken, {
      requestedChapters: 10, note: 'Synthetic common IBAN offer', clientId: randomUUID(),
    }, 201);
    const offer = await api(`/admin/visual-story-chapter-requests/${sharedChapterRequest.id}/offer`, adminToken,
      { decision: 'offer', offeredChapters: 5, offeredPriceTry: 12, reason: 'Synthetic shared offer' }, 200);
    assert.equal(offer.status, 'offered');
    assert.equal(offer.offeredPriceTry, 12);
  });
  await check('Shared book checkout is idempotent and rejects a second open request', async () => {
    sharedBookPaymentClientId = randomUUID();
    const input = {
      clientId: sharedBookPaymentClientId, purpose: 'visual_story_book_access',
      visualStoryBookId: sharedBookId, visualStoryRequestId: sharedChapterRequest.id,
    };
    sharedBookPayment = await api('/community-chat/payment-requests', sharedToken, input, 201, 'POST', 'web');
    assert.equal(sharedBookPayment.request.purpose, 'visual_story_book_access');
    assert.equal(sharedBookPayment.request.status, 'awaiting_payment');
    assert.equal(sharedBookPayment.request.visualStoryBookId, sharedBookId);
    assert.equal(sharedBookPayment.request.visualStoryRequestId, sharedChapterRequest.id);
    assert.equal(sharedBookPayment.bank.amountTry, 12);
    const replay = await api('/community-chat/payment-requests', sharedToken, input, 201, 'POST', 'web');
    assert.equal(replay.request.id, sharedBookPayment.request.id);
    await api('/community-chat/payment-requests', sharedToken, {
      ...input, clientId: randomUUID(),
    }, 409, 'POST', 'web');
  });
  await check('Shared book checkout validates transfer and sends receipt for review', async () => {
    await api(`/community-chat/payment-requests/${sharedBookPayment.request.id}/transfer`, sharedToken, {
      paymentDate: new Date().toISOString().slice(0, 10), bankReference: `SHARED-BOOK-${marker.slice(0, 10)}`,
    }, 200, 'PATCH');
    const receipt = await uploadSharedReceipt(sharedToken, sharedBookPayment.request.id, randomUUID(), sharedBookReceipt);
    assert.equal(receipt.ready, true);
    const savedRequest = (await pool.query('SELECT status FROM visual_story_chapter_requests WHERE id=$1',
      [sharedChapterRequest.id])).rows[0];
    assert.equal(savedRequest.status, 'under_review');
    const queue = await api('/admin/community-chat/payment-requests?purpose=visual_story&status=under_review',
      adminToken, undefined, 200);
    assert.ok(queue.some((payment) => payment.id === sharedBookPayment.request.id
      && payment.visualStoryRequestId === sharedChapterRequest.id));
  });
  await check('Shared book package stays locked until administrator approval', async () => {
    const book = await api(`/visual-stories/${sharedBookId}`, sharedToken, undefined, 200);
    assert.equal(book.hasUnlimitedAccess, false);
  });
  await check('Shared package approval unlocks only the requested book', async () => {
    const approved = await api(`/admin/community-chat/payment-requests/${sharedBookPayment.request.id}`, adminToken,
      { decision: 'approve', reason: 'Synthetic shared book approval' }, 200, 'PUT');
    assert.equal(approved.status, 'approved');
    const book = await api(`/visual-stories/${sharedBookId}`, sharedToken, undefined, 200);
    assert.equal(book.hasUnlimitedAccess, true);
    const requestStatus = (await pool.query('SELECT status FROM visual_story_chapter_requests WHERE id=$1',
      [sharedChapterRequest.id])).rows[0].status;
    assert.equal(requestStatus, 'approved');
    const replay = await api(`/admin/community-chat/payment-requests/${sharedBookPayment.request.id}`, adminToken,
      { decision: 'approve', reason: 'Duplicate synthetic book approval' }, 200, 'PUT');
    assert.equal(replay.status, 'approved');
    assert.equal((await pool.query('SELECT COUNT(*)::int AS count FROM visual_story_book_access WHERE book_id=$1 AND user_id=$2',
      [sharedBookId, userIds[3]])).rows[0].count, 1);
    await assert.rejects(
      pool.query(`INSERT INTO visual_story_book_access(book_id,user_id,payment_request_id)
        VALUES($1,$2,$3)`, [sharedBookId, userIds[1], sharedBookPayment.request.id]),
      (error) => error.code === '23505'
        && error.constraint === 'visual_story_book_access_payment_request_id_unique',
      'One payment request must not grant a second book-access row.',
    );
  });
  await check('Creator access stays locked before approval', async () => {
    const access = await api('/visual-stories/access', authorToken, undefined, 200);
    assert.equal(access.hasAccess, false);
    assert.equal(access.checkoutAvailable, true);
  });
  await check('Creator payment uses existing IBAN checkout data', async () => {
    firstPayment = await createPayment(authorToken);
    assert.equal(firstPayment.payment.status, 'awaiting_payment');
    assert.equal(firstPayment.bank.amountTry, 5);
    assert.equal(firstPayment.bank.iban, makeIban());
  });
  await check('Retry resumes the same open creator payment', async () => {
    const retry = await createPayment(authorToken);
    assert.equal(retry.payment.id, firstPayment.payment.id);
  });
  await check('Transfer metadata accepts a valid date and reference', async () => {
    const result = await api(`/visual-story-payments/${firstPayment.payment.id}/transfer`, authorToken,
      { paymentDate: new Date().toISOString().slice(0, 10), bankReference: `TEST-${marker.slice(0, 12)}` }, 200, 'PUT');
    assert.equal(result.status, 'awaiting_receipt');
  });
  await check('Transfer date rejects future dates', async () => api(`/visual-story-payments/${firstPayment.payment.id}/transfer`,
    authorToken, { paymentDate: '2999-01-01', bankReference: `FUTURE-${marker}` }, 400, 'PUT'));
  await check('Other users cannot upload a creator receipt', async () => api(`/visual-story-payments/${firstPayment.payment.id}/receipt`,
    readerToken, { clientId: randomUUID(), contentType: 'image/png', size: receiptA.length }, 404));
  await check('Receipt upload enforces its maximum file size', async () => api(`/visual-story-payments/${firstPayment.payment.id}/receipt`,
    authorToken, { clientId: randomUUID(), contentType: 'image/png', size: 5 * 1024 * 1024 + 1 }, 400));
  await check('Receipt image uploads and enters administrator review', async () => {
    const receiptId = randomUUID();
    const result = await uploadReceipt(authorToken, firstPayment.payment.id, receiptId, receiptA);
    assert.equal(result.ready, true);
    const saved = (await pool.query('SELECT status FROM visual_story_payments WHERE id=$1', [firstPayment.payment.id])).rows[0];
    assert.equal(saved.status, 'under_review');
  });
  await check('Completing the same receipt twice is idempotent', async () => {
    const row = (await pool.query('SELECT receipt_media_id FROM visual_story_payments WHERE id=$1', [firstPayment.payment.id])).rows[0];
    const result = await api(`/visual-story-payments/${firstPayment.payment.id}/receipt/complete`, authorToken,
      { clientId: row.receipt_media_id }, 200);
    assert.equal(result.ready, true);
  });
  await check('Admin queue lists the submitted payment', async () => {
    const page = await api('/admin/visual-story-payments?status=under_review', adminToken, undefined, 200);
    assert.ok(page.items.some((item) => item.id === firstPayment.payment.id));
  });
  await check('Non-admin cannot inspect private receipts', async () => api(`/admin/visual-story-payments/${firstPayment.payment.id}/receipt`,
    authorToken, undefined, 403));
  await check('Admin can obtain a short-lived private receipt URL', async () => {
    const result = await api(`/admin/visual-story-payments/${firstPayment.payment.id}/receipt`, adminToken, undefined, 200);
    assert.ok(result.url.startsWith('https://'));
  });
  await check('Admin can reject an unapproved payment', async () => {
    const result = await api(`/admin/visual-story-payments/${firstPayment.payment.id}/decision`, adminToken,
      { decision: 'reject', reason: 'Synthetic test rejection' }, 200);
    assert.equal(result.status, 'rejected');
  });
  await check('Rejected payment grants no creator access', async () => {
    const access = await api('/visual-stories/access', authorToken, undefined, 200);
    assert.equal(access.hasAccess, false);
  });
  await check('A fresh payment can be submitted after rejection', async () => {
    creatorPayment = await createPayment(authorToken);
    assert.notEqual(creatorPayment.payment.id, firstPayment.payment.id);
    await api(`/visual-story-payments/${creatorPayment.payment.id}/transfer`, authorToken,
      { paymentDate: new Date().toISOString().slice(0, 10), bankReference: `TEST-OK-${marker.slice(0, 10)}` }, 200, 'PUT');
  });
  await check('Second creator receipt receives a private upload URL', async () => {
    const id = randomUUID();
    const signed = await api(`/visual-story-payments/${creatorPayment.payment.id}/receipt`, authorToken,
      { clientId: id, contentType: 'image/png', size: receiptB.length }, 200);
    mediaIds.add(id);
    assert.ok(signed.uploadUrl.startsWith('https://'));
  });
  await check('Admin approval grants persistent creator access', async () => {
    const id = (await pool.query('SELECT receipt_media_id FROM visual_story_payments WHERE id=$1', [creatorPayment.payment.id])).rows[0].receipt_media_id;
    const put = await fetch((await api(`/visual-story-payments/${creatorPayment.payment.id}/receipt`, authorToken,
      { clientId: id, contentType: 'image/png', size: receiptB.length }, 200)).uploadUrl,
    { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: receiptB });
    assert.equal(put.status, 200);
    await api(`/visual-story-payments/${creatorPayment.payment.id}/receipt/complete`, authorToken, { clientId: id }, 200);
    const approved = await api(`/admin/visual-story-payments/${creatorPayment.payment.id}/decision`, adminToken,
      { decision: 'approve', reason: 'Synthetic test approval' }, 200);
    assert.equal(approved.status, 'approved');
  });
  await check('Repeated payment approval cannot duplicate creator access', async () => api(
    `/admin/visual-story-payments/${creatorPayment.payment.id}/decision`, adminToken,
    { decision: 'approve', reason: 'Duplicate synthetic approval' }, 409));
  await check('Approved access is visible to the author account', async () => {
    const result = await api('/visual-stories/access', authorToken, undefined, 200);
    assert.equal(result.hasAccess, true);
  });
  let duplicateReceiptPayment;
  await check('A separate reader can start an independent access payment', async () => {
    duplicateReceiptPayment = await createPayment(readerToken);
    await api(`/visual-story-payments/${duplicateReceiptPayment.payment.id}/transfer`, readerToken,
      { paymentDate: new Date().toISOString().slice(0, 10), bankReference: `REUSE-${marker.slice(0, 10)}` }, 200, 'PUT');
  });
  await check('A receipt already used for another account is rejected', async () => {
    const id = randomUUID();
    const signed = await api(`/visual-story-payments/${duplicateReceiptPayment.payment.id}/receipt`, readerToken,
      { clientId: id, contentType: 'image/png', size: receiptB.length }, 200);
    mediaIds.add(id);
    const put = await fetch(signed.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: receiptB });
    assert.equal(put.status, 200);
    await api(`/visual-story-payments/${duplicateReceiptPayment.payment.id}/receipt/complete`, readerToken, { clientId: id }, 409);
  });
  await check('Author creates a story with the five-category limit', async () => {
    story = await api('/visual-stories', authorToken, {
      title: `Test story ${marker.slice(0, 8)}`, description: 'Synthetic integration fixture',
      categories: ['Aşk', 'Dram', 'Polisiye', 'Gerilim', 'Fantastik'], coverMediaId: null,
    }, 201);
    bookId = story.id;
    assert.equal(story.categories.length, 5);
    const canonical = (await pool.query('SELECT author_id,book_type FROM authored_books WHERE id=$1', [bookId])).rows[0];
    assert.equal(canonical.author_id, userIds[0]);
    assert.equal(canonical.book_type, 'visual_story');
  });
  await check('Six categories are rejected', async () => api('/visual-stories', authorToken, {
    title: 'Invalid categories', description: 'test', categories: ['A', 'B', 'C', 'D', 'E', 'F'], coverMediaId: null,
  }, 400));
  await check('Draft is hidden from other accounts and public discovery', async () => {
    await api(`/visual-stories/${bookId}`, readerToken, undefined, 404);
    const page = await api('/visual-stories', null, undefined, 200);
    assert.ok(!page.items.some((item) => item.id === bookId));
  });
  await check('Other account cannot edit the author draft', async () => api(`/visual-stories/${bookId}`, readerToken,
    { title: 'Unauthorized', description: '', categories: [], coverMediaId: null }, 404, 'PATCH'));
  await check('Invalid image MIME type is rejected', async () => api('/visual-story-media', authorToken,
    { purpose: 'scene', contentType: 'image/svg+xml', size: 100 }, 400));
  await check('Image upload enforces the 10 MB maximum', async () => api('/visual-story-media', authorToken,
    { purpose: 'scene', contentType: 'image/png', size: 10 * 1024 * 1024 + 1 }, 400));
  await check('Cover and scene images are privately uploaded and validated', async () => {
    coverMediaId = await uploadBytes(authorToken, 'cover', sceneImageBytes);
    sceneMediaId = await uploadBytes(authorToken, 'scene', sceneImageBytes);
    const updated = await api(`/visual-stories/${bookId}`, authorToken, {
      title: story.title, description: story.description, categories: story.categories, coverMediaId,
    }, 200, 'PATCH');
    assert.equal(updated.coverMediaId, coverMediaId);
    const media = await api(`/visual-story-media/${sceneMediaId}/access`, authorToken, undefined, 200);
    assert.ok(media.url.startsWith('https://'));
  });
  await check('New chapter starts empty and can publish up to eight scenes', async () => {
    chapterOne = await api(`/visual-stories/${bookId}/chapters`, authorToken, {}, 201);
    assert.equal(chapterOne.scenes.length, 0);
  });
  const fullScenes = (body, mediaId = sceneMediaId) => Array.from({ length: 8 }, (_, index) => ({
    position: index + 1, title: `Sahne ${index + 1}`, description: `Sahne ${index + 1} görsel açıklaması.`, body, mediaId,
  }));
  await check('Incomplete chapter cannot be published', async () => api(
    `/visual-stories/${bookId}/chapters/${chapterOne.id}/publication`, authorToken,
    { status: 'published' }, 409));
  await check('Nine-scene save is rejected', async () => api(`/visual-stories/${bookId}/chapters/${chapterOne.id}`,
    authorToken, { title: 'One', expectedRevision: chapterOne.revision, saveId: randomUUID(), scenes: [...fullScenes('ok'), { position: 9, title: '', description: '', body: '', mediaId: null }] }, 400, 'PUT'));
  await check('The technical 20,000-character storage limit remains enforced', async () => api(
    `/visual-stories/${bookId}/chapters/${chapterOne.id}`, authorToken,
    { title: 'One', expectedRevision: chapterOne.revision, saveId: randomUUID(), scenes: fullScenes('x'.repeat(20001)) }, 400, 'PUT'));
  await check('A 500-word scene saves with its image', async () => {
    const longText = `  ${Array(500).fill('kelime').join(' ')}  `;
    const saved = await api(`/visual-stories/${bookId}/chapters/${chapterOne.id}`, authorToken,
      { title: 'Chapter One', expectedRevision: chapterOne.revision, saveId: randomUUID(), scenes: fullScenes(longText) }, 200, 'PUT');
    assert.equal(saved.scenes.length, 8);
    assert.equal(saved.scenes[0].wordCount, 500);
    assert.equal(saved.scenes[0].body, longText);
    assert.equal(saved.scenes[0].title, 'Sahne 1');
    assert.equal(saved.scenes[0].description, 'Sahne 1 görsel açıklaması.');
    assert.ok(saved.scenes.every((scene) => scene.mediaId === sceneMediaId && scene.body.trim()));
    chapterOne = saved;
  });
  await check('Reordering preserves scene identities and saved text', async () => {
    const originalIds = chapterOne.scenes.map(scene => scene.id);
    const scenes = [...chapterOne.scenes].reverse().map((scene, index) => ({
      id: scene.id, position: index + 1, title: scene.title, description: scene.description, body: scene.body, mediaId: scene.mediaId,
    }));
    const saved = await api(`/visual-stories/${bookId}/chapters/${chapterOne.id}`, authorToken,
      { title: chapterOne.title, expectedRevision: chapterOne.revision, saveId: randomUUID(), scenes }, 200, 'PUT');
    assert.deepEqual(saved.scenes.map(scene => scene.id), originalIds.reverse());
    assert.equal(saved.scenes[0].body, chapterOne.scenes[7].body);
    chapterOne = saved;
  });
  await check('Authors can remove, publish seven scenes, and add up to eight', async () => {
    const seven = chapterOne.scenes.slice(0, 7).map((scene, index) => ({
      id: scene.id, position: index + 1, title: scene.title, description: scene.description, body: scene.body, mediaId: scene.mediaId,
    }));
    const removedId = chapterOne.scenes[7].id;
    let saved = await api(`/visual-stories/${bookId}/chapters/${chapterOne.id}`, authorToken,
      { title: chapterOne.title, expectedRevision: chapterOne.revision, saveId: randomUUID(), scenes: seven }, 200, 'PUT');
    assert.equal(saved.scenes.length, 7);
    assert.ok(!saved.scenes.some(scene => scene.id === removedId));
    saved = await api(`/visual-stories/${bookId}/chapters/${chapterOne.id}/publication`, authorToken,
      { status: 'published' }, 200);
    assert.equal(saved.scenes.length, 7);
    const eighthId = randomUUID();
    const eight = [...saved.scenes.map(scene => ({
      id: scene.id, position: scene.position, title: scene.title, description: scene.description, body: scene.body, mediaId: scene.mediaId,
    })),
      { id: eighthId, position: 8, title: 'Yeni son sahne', description: 'Yeni sahne görsel açıklaması.',
        body: 'New last scene', mediaId: sceneMediaId }];
    saved = await api(`/visual-stories/${bookId}/chapters/${chapterOne.id}`, authorToken,
      { title: chapterOne.title, expectedRevision: saved.revision, saveId: randomUUID(), scenes: eight }, 200, 'PUT');
    assert.equal(saved.scenes.length, 8);
    assert.equal(saved.scenes[7].id, eighthId);
    chapterOne = saved;
  });
  await check('Chapter publication validates and retains its eight scene-media pairs', async () => {
    const published = await api(`/visual-stories/${bookId}/chapters/${chapterOne.id}/publication`, authorToken,
      { status: 'published' }, 200);
    assert.equal(published.status, 'published');
    assert.equal(published.scenes.length, 8);
    chapterOne = published;
  });
  await check('Story publishes after its first chapter is complete', async () => {
    story = await api(`/visual-stories/${bookId}/publication`, authorToken, { status: 'published' }, 200, 'POST');
    assert.equal(story.status, 'published');
  });
  await check('Unified discovery keeps both book types identifiable', async () => {
    const term = encodeURIComponent(story.title);
    const page = await api(`/visual-stories?category=A%C5%9Fk&search=${term}&sort=recommended`, readerToken, undefined, 200);
    assert.ok(page.items.some((item) => item.id === bookId));
    const visualCards = await api(`/discovery/books?search=${term}`, readerToken, undefined, 200);
    const visualCard = visualCards.items.find((item) => item.id === bookId);
    assert.equal(visualCard.bookType, 'visual_story');
    assert.equal(visualCard.chapterCount, 1);
    const normalCards = await api(`/discovery/books?search=${encodeURIComponent(`Normal type ${marker.slice(0, 8)}`)}`,
      readerToken, undefined, 200);
    assert.equal(normalCards.items.find((item) => item.id === normalBookId)?.bookType, 'normal');
  });
  await check('Reader cannot access unpublished chapters', async () => {
    const chapter = await api(`/visual-stories/${bookId}/chapters`, readerToken, undefined, 200);
    assert.ok(chapter.every((item) => item.chapterNumber === 1 || item.status === 'published'));
  });
  const sceneId = chapterOne.scenes[0].id;
  await check('Reader likes a scene and receives authoritative count', async () => {
    const result = await api(`/visual-story-scenes/${sceneId}/like`, readerToken, { liked: true }, 200, 'PUT');
    assert.equal(result.likeCount, 1);
    assert.equal(result.liked, true);
  });
  await check('Duplicate scene likes do not inflate the count', async () => {
    const result = await api(`/visual-story-scenes/${sceneId}/like`, readerToken, { liked: true }, 200, 'PUT');
    assert.equal(result.likeCount, 1);
  });
  await check('Reader can remove a scene like', async () => {
    const result = await api(`/visual-story-scenes/${sceneId}/like`, readerToken, { liked: false }, 200, 'PUT');
    assert.equal(result.likeCount, 0);
  });
  await check('Empty scene comment is rejected', async () => api(`/visual-story-scenes/${sceneId}/comments`, readerToken,
    { clientId: randomUUID(), body: '   ', parentId: null }, 400));
  let rootComment;
  await check('Scene comment is stored on its intended scene', async () => {
    rootComment = await api(`/visual-story-scenes/${sceneId}/comments`, readerToken,
      { clientId: randomUUID(), body: 'Synthetic scene comment', parentId: null }, 201);
    assert.equal(rootComment.sceneId, sceneId);
    const page = await api(`/visual-story-scenes/${sceneId}/comments`, readerToken, undefined, 200);
    assert.ok(page.items.some((comment) => comment.id === rootComment.id));
  });
  let reply;
  await check('Replies and emoji reactions work', async () => {
    reply = await api(`/visual-story-scenes/${sceneId}/comments`, authorToken,
      { clientId: randomUUID(), body: 'Synthetic reply', parentId: rootComment.id }, 201);
    assert.equal(reply.parentId, rootComment.id);
    const reacted = await api(`/visual-story-comments/${rootComment.id}/reaction`, readerToken,
      { reaction: '❤️' }, 200, 'PUT');
    assert.ok(reacted.reactions.some((item) => item.reaction === '❤️' && item.selected));
    const removed = await api(`/visual-story-comments/${rootComment.id}/reaction`, readerToken,
      { reaction: null }, 200, 'PUT');
    assert.ok(removed.reactions.every((item) => !item.selected));
  });
  await check('Reply is listed under the correct parent thread', async () => {
    const replies = await api(`/visual-story-scenes/${sceneId}/comments?parentId=${rootComment.id}`, readerToken, undefined, 200);
    assert.ok(replies.items.some((item) => item.id === reply.id && item.parentId === rootComment.id));
  });
  await check('Reordering a published scene keeps its discussion attached', async () => {
    const before = await api(`/visual-stories/${bookId}/chapters/${chapterOne.id}`, authorToken, undefined, 200);
    const reordered = [...before.scenes.slice(1), before.scenes[0]].map((scene, index) => ({
      id: scene.id, position: index + 1, title: scene.title, description: scene.description, body: scene.body, mediaId: scene.mediaId,
    }));
    const saved = await api(`/visual-stories/${bookId}/chapters/${chapterOne.id}`, authorToken, {
      title: before.title, expectedRevision: before.revision, saveId: randomUUID(), scenes: reordered,
    }, 200, 'PUT');
    const moved = saved.scenes.find(scene => scene.id === sceneId);
    assert.equal(moved.position, 8);
    assert.equal(moved.commentCount, 2);
    chapterOne = saved;
  });
  await check('Chapter read count is unique per reader', async () => {
    const first = await api(`/visual-story-chapters/${chapterOne.id}/read`, readerToken, {}, 200);
    const second = await api(`/visual-story-chapters/${chapterOne.id}/read`, readerToken, {}, 200);
    assert.equal(first.uniqueReaders, 1);
    assert.equal(second.uniqueReaders, 1);
    assert.equal(second.sceneLikes, 0);
    assert.ok(second.comments >= 2);
  });
  await check('Share preview includes a stable canonical chapter URL', async () => {
    const response = await fetch(`${base}/share/visual-stories/${bookId}?chapterId=${chapterOne.id}`);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.ok(html.includes(`/gorsel-hikaye/${bookId}?bolum=${chapterOne.id}`));
    assert.match(html, /og:image/);
  });
  await check('Social inbox includes the story interactions', async () => {
    const authorPage = await api('/book-notifications', authorToken, undefined, 200);
    const readerPage = await api('/book-notifications', readerToken, undefined, 200);
    assert.ok(authorPage.items.some((item) => item.kind === 'visual_story_like'));
    assert.ok(authorPage.items.some((item) => item.kind === 'visual_story_comment'));
    assert.ok(readerPage.items.some((item) => item.kind === 'visual_story_reply'));
  });
  await check('Admin can hide and restore a story with an audit reason', async () => {
    await api(`/admin/visual-stories/${bookId}/moderation`, adminToken,
      { hidden: true, reason: 'Synthetic hidden state test' }, 200, 'POST');
    assert.equal((await pool.query('SELECT moderation_hidden FROM visual_story_books WHERE id=$1', [bookId])).rows[0].moderation_hidden, true);
    const missing = await fetch(`${base}/visual-stories/${bookId}`);
    assert.equal(missing.status, 404);
    await api(`/admin/visual-stories/${bookId}/moderation`, adminToken,
      { hidden: false, reason: 'Synthetic restore test' }, 200, 'POST');
    assert.equal((await pool.query('SELECT moderation_hidden FROM visual_story_books WHERE id=$1', [bookId])).rows[0].moderation_hidden, false);
  });
  await check('Fifteen free chapters can be created', async () => {
    for (let i = 2; i <= 15; i++) {
      const chapter = await api(`/visual-stories/${bookId}/chapters`, authorToken, {}, 201);
      assert.equal(chapter.chapterNumber, i);
    }
    const rows = await api(`/visual-stories/${bookId}/chapters`, authorToken, undefined, 200);
    assert.equal(rows.length, 15);
  });
  await check('Sixteenth chapter is locked until book-specific approval', async () => {
    await api(`/visual-stories/${bookId}/chapters`, authorToken, {}, 409);
  });
  await check('Invalid chapter request sizes are rejected', async () => api(`/visual-stories/${bookId}/chapter-requests`,
    authorToken, { requestedChapters: 7, note: 'test', clientId: randomUUID() }, 400));
  let chapterRequest;
  const chapterRequestClientId = randomUUID();
  await check('After fifteen chapters the author can request a five-multiple package', async () => {
    chapterRequest = await api(`/visual-stories/${bookId}/chapter-requests`, authorToken,
      { requestedChapters: 10, note: 'Synthetic test request', clientId: chapterRequestClientId }, 201);
    assert.equal(chapterRequest.requestedChapters, 10);
  });
  await check('Chapter request retry does not create a duplicate', async () => {
    const replay = await api(`/visual-stories/${bookId}/chapter-requests`, authorToken,
      { requestedChapters: 10, note: 'Synthetic test request', clientId: chapterRequestClientId }, 201);
    assert.equal(replay.id, chapterRequest.id);
  });
  await check('Regular account cannot offer chapters', async () => api(`/admin/visual-story-chapter-requests/${chapterRequest.id}/offer`,
    readerToken, { decision: 'offer', offeredChapters: 5, offeredPriceTry: 10, reason: 'test' }, 403));
  await check('Admin offers a five-chapter package at an explicit price', async () => {
    const offered = await api(`/admin/visual-story-chapter-requests/${chapterRequest.id}/offer`, adminToken,
      { decision: 'offer', offeredChapters: 5, offeredPriceTry: 10, reason: 'Synthetic test offer' }, 200);
    assert.equal(offered.status, 'offered');
    assert.equal(offered.offeredChapters, 5);
    assert.equal(offered.offeredPriceTry, 10);
  });
  await check('Offer is delivered as a story request notification', async () => {
    const page = await api('/book-notifications', authorToken, undefined, 200);
    assert.ok(page.items.some((item) => item.kind === 'visual_story_request' && item.visualStoryBookId === bookId));
  });
  await check('Chapter package payment resumes the open request', async () => {
    const first = await api(`/visual-story-chapter-requests/${chapterRequest.id}/payment`, authorToken,
      { clientId: randomUUID() }, 201);
    const retry = await api(`/visual-story-chapter-requests/${chapterRequest.id}/payment`, authorToken,
      { clientId: randomUUID() }, 201);
    assert.equal(first.payment.id, retry.payment.id);
    assert.equal(first.bank.amountTry, 10);
    chapterRequest.paymentId = first.payment.id;
  });
  await check('Chapter package payment accepts transfer and validates receipt', async () => {
    const paymentId = chapterRequest.paymentId;
    await api(`/visual-story-payments/${paymentId}/transfer`, authorToken,
      { paymentDate: new Date().toISOString().slice(0, 10), bankReference: `CHAPTER-${marker.slice(0, 10)}` }, 200, 'PUT');
    const receiptId = randomUUID();
    await uploadReceipt(authorToken, paymentId, receiptId, receiptC);
    const approved = await api(`/admin/visual-story-payments/${paymentId}/decision`, adminToken,
      { decision: 'approve', reason: 'Synthetic chapter access approval' }, 200);
    assert.equal(approved.status, 'approved');
  });
  await check('Approved package unlocks only its selected book', async () => {
    const ownBook = await api(`/visual-stories/${bookId}`, authorToken, undefined, 200);
    assert.equal(ownBook.hasUnlimitedAccess, true);
    const otherBook = await api('/visual-stories', authorToken, {
      title: `Second test ${marker.slice(0, 6)}`, description: 'Independent access test',
      categories: ['Dram'], coverMediaId: null,
    }, 201);
    const otherChapters = await api(`/visual-stories/${otherBook.id}/chapters`, authorToken, undefined, 200);
    assert.equal(otherChapters.length, 0);
    assert.equal(otherBook.hasUnlimitedAccess, false);
    await pool.query('DELETE FROM visual_story_books WHERE id=$1', [otherBook.id]);
  });
  await check('Book-specific entitlement allows chapter sixteen', async () => {
    const chapter = await api(`/visual-stories/${bookId}/chapters`, authorToken, {}, 201);
    assert.equal(chapter.chapterNumber, 16);
    const saved = await api(`/visual-stories/${bookId}/chapters/${chapter.id}`, authorToken,
      { title: 'Chapter Sixteen', expectedRevision: chapter.revision, saveId: randomUUID(), scenes: fullScenes('Published scene text') }, 200, 'PUT');
    const published = await api(`/visual-stories/${bookId}/chapters/${chapter.id}/publication`, authorToken,
      { status: 'published' }, 200, 'POST');
    assert.equal(published.status, 'published');
  });
  await check('Published chapter sixteen is readable without chapter purchase', async () => {
    const page = await api(`/visual-stories/${bookId}/chapters`, readerToken, undefined, 200);
    const last = page.find((item) => item.chapterNumber === 16);
    assert.ok(last);
    const readable = await api(`/visual-stories/${bookId}/chapters/${last.id}`, readerToken, undefined, 200);
    assert.equal(readable.id, last.id);
  });
  await check('Isolated API starts without unrelated background worker retries', async () => {
    assert.equal(backgroundWorkersDisabledLogSeen, true);
    assert.equal(backgroundWorkerRetrySeen, false);
  });
  await check('The suite requires an isolated database and blocks production environments', async () => {
    const source = await readFile(new URL(import.meta.url), 'utf8');
    assert.match(source, /REPLIT_DEPLOYMENT === '1'/);
    assert.match(source, /VISUAL_STORY_TEST_DATABASE_URL/);
    assert.match(source, /separate from DATABASE_URL/);
  });
  await check('API shutdown completes active requests and rejects new ones', verifyGracefulApiShutdown);
} catch (error) {
  console.error(`FAILED after ${testCount} passing checks`);
  if (apiServerOutput) console.error(`Isolated API output:\n${apiServerOutput}`);
  throw error;
} finally {
  try {
    const sharedPaymentRequestIds = (await pool.query(
      'SELECT id FROM community_chat_payment_requests WHERE user_id=ANY($1::text[])', [userIds],
    )).rows.map(({ id }) => id);
    if (settingsSnapshot) {
      await pool.query(`UPDATE visual_story_settings SET creator_access_price_try=$1,access_enabled=$2,
        chapter_requests_enabled=$3,updated_by=$4,updated_at=$5 WHERE id=true`,
      [settingsSnapshot.creator_access_price_try, settingsSnapshot.access_enabled,
        settingsSnapshot.chapter_requests_enabled, settingsSnapshot.updated_by, settingsSnapshot.updated_at]);
    } else if (createdSettings) {
      await pool.query('DELETE FROM visual_story_settings WHERE id=true');
    }
    if (bankSnapshot) {
      await pool.query(`UPDATE community_chat_membership_settings SET bank_name=$1,iban=$2,payee_name=$3,
        payment_description=$4,updated_by=$5,updated_at=$6 WHERE id=true`,
      [bankSnapshot.bank_name, bankSnapshot.iban, bankSnapshot.payee_name,
        bankSnapshot.payment_description, bankSnapshot.updated_by, bankSnapshot.updated_at]);
    } else if (createdBank) {
      await pool.query('DELETE FROM community_chat_membership_settings WHERE id=true');
    }
    await pool.query('DELETE FROM social_notifications WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])', [userIds]);
    await pool.query(`DELETE FROM push_notification_deliveries d USING push_notification_events e
      WHERE d.event_id=e.id AND e.recipient_id=ANY($1::text[]) AND e.event_key=ANY($2::text[])`,
    [pushWorkerUserIds, pushWorkerEventKeys]);
    await pool.query('DELETE FROM push_notification_events WHERE recipient_id=ANY($1::text[]) AND event_key=ANY($2::text[])',
      [pushWorkerUserIds, pushWorkerEventKeys]);
    await pool.query('DELETE FROM push_subscriptions WHERE id=ANY($1::uuid[]) AND owner_id=ANY($2::text[])',
      [pushWorkerSubscriptionIds, pushWorkerUserIds]);
    await pool.query('DELETE FROM push_notification_preferences WHERE user_id=ANY($1::text[])', [pushWorkerUserIds]);
    await pool.query('DELETE FROM social_notifications WHERE id=ANY($1::uuid[]) AND recipient_id=ANY($2::text[])',
      [pushWorkerNotificationIds, pushWorkerUserIds]);
    await pool.query('DELETE FROM conversations WHERE id=ANY($1::uuid[])', [pushWorkerConversationIds]);
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [pushWorkerUserIds]);
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [pushWorkerUserIds]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [pushWorkerUserIds]);
    await pool.query('DELETE FROM visual_story_admin_events WHERE actor_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM visual_story_creator_access WHERE user_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM visual_story_book_access WHERE user_id=ANY($1::text[])', [userIds]);
    await pool.query(`DELETE FROM community_chat_payment_events WHERE request_id IN (
      SELECT id FROM community_chat_payment_requests WHERE user_id=ANY($1::text[]))`, [userIds]);
    await pool.query('DELETE FROM community_chat_payment_requests WHERE user_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM visual_story_payments WHERE user_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM visual_story_chapter_requests WHERE requester_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM visual_story_books WHERE owner_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM book_publication_actions WHERE book_id=ANY($1::uuid[])', [workerBookIds]);
    await pool.query('DELETE FROM authored_books WHERE author_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM visual_story_media WHERE owner_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [userIds]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [userIds]);
    const { visualStorySourceObject, visualStoryCanonicalObject, communityChatRoomProofObject } =
      await import('../src/lib/bulletin-storage.ts');
    const storyObjects = [...mediaIds].flatMap((id) => [
      visualStorySourceObject(id),
      visualStoryCanonicalObject(id),
    ]);
    const sharedReceiptObjects = sharedPaymentUploads.flatMap(({ paymentId, clientId }) => [
      communityChatRoomProofObject(`${paymentId}/${clientId}/source`),
      communityChatRoomProofObject(`${paymentId}/${clientId}/receipt.jpg`),
    ]);
    const testMediaObjects = [...storyObjects, ...sharedReceiptObjects];
    const deletionResults = await Promise.allSettled(
      testMediaObjects.map((object) => object.delete({ ignoreNotFound: true })),
    );
    const leftoverRows = (await pool.query(`
      SELECT 'community_users' AS source, count(*)::int AS count FROM community_users WHERE id=ANY($1::text[])
      UNION ALL SELECT 'afilli_auth_accounts', count(*)::int FROM afilli_auth_accounts
        WHERE user_id=ANY($1::text[]) OR email=ANY($2::text[])
      UNION ALL SELECT 'afilli_auth_sessions', count(*)::int FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])
      UNION ALL SELECT 'authored_books', count(*)::int FROM authored_books WHERE author_id=ANY($1::text[])
      UNION ALL SELECT 'visual_story_books', count(*)::int FROM visual_story_books WHERE owner_id=ANY($1::text[])
      UNION ALL SELECT 'visual_story_media', count(*)::int FROM visual_story_media
        WHERE owner_id=ANY($1::text[]) OR id=ANY($3::uuid[])
      UNION ALL SELECT 'visual_story_payments', count(*)::int FROM visual_story_payments WHERE user_id=ANY($1::text[])
      UNION ALL SELECT 'visual_story_chapter_requests', count(*)::int FROM visual_story_chapter_requests
        WHERE requester_id=ANY($1::text[])
      UNION ALL SELECT 'visual_story_creator_access', count(*)::int FROM visual_story_creator_access
        WHERE user_id=ANY($1::text[])
      UNION ALL SELECT 'visual_story_book_access', count(*)::int FROM visual_story_book_access
        WHERE user_id=ANY($1::text[])
      UNION ALL SELECT 'community_chat_payment_requests', count(*)::int FROM community_chat_payment_requests
        WHERE user_id=ANY($1::text[])
      UNION ALL SELECT 'community_chat_payment_events', count(*)::int FROM community_chat_payment_events
        WHERE actor_id=ANY($1::text[]) OR request_id=ANY($4::uuid[])
      UNION ALL SELECT 'worker_authored_books', count(*)::int FROM authored_books WHERE id=ANY($5::uuid[])
      UNION ALL SELECT 'worker_publication_actions', count(*)::int FROM book_publication_actions WHERE book_id=ANY($5::uuid[])
      UNION ALL SELECT 'social_notifications', count(*)::int FROM social_notifications
        WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])
      UNION ALL SELECT 'visual_story_admin_events', count(*)::int FROM visual_story_admin_events
        WHERE actor_id=ANY($1::text[])
      UNION ALL SELECT 'admin_audit', count(*)::int FROM admin_audit WHERE actor_id=ANY($1::text[])
       UNION ALL SELECT 'push_worker_users', count(*)::int FROM community_users WHERE id=ANY($6::text[])
       UNION ALL SELECT 'push_worker_notifications', count(*)::int FROM social_notifications
         WHERE id=ANY($7::uuid[]) OR recipient_id=ANY($6::text[]) OR actor_id=ANY($6::text[])
       UNION ALL SELECT 'push_worker_subscriptions', count(*)::int FROM push_subscriptions
         WHERE id=ANY($8::uuid[]) OR owner_id=ANY($6::text[])
        UNION ALL SELECT 'push_worker_preferences', count(*)::int FROM push_notification_preferences
          WHERE user_id=ANY($6::text[])
       UNION ALL SELECT 'push_worker_events', count(*)::int FROM push_notification_events
         WHERE recipient_id=ANY($6::text[]) AND event_key=ANY($9::text[])
       UNION ALL SELECT 'push_worker_deliveries', count(*)::int FROM push_notification_deliveries d
         JOIN push_notification_events e ON e.id=d.event_id
         WHERE e.recipient_id=ANY($6::text[]) AND e.event_key=ANY($9::text[])
       UNION ALL SELECT 'push_worker_conversations', count(*)::int FROM conversations WHERE id=ANY($10::uuid[])
       UNION ALL SELECT 'push_worker_messages', count(*)::int FROM direct_messages WHERE id=ANY($11::uuid[])
       UNION ALL SELECT 'push_worker_mutes', count(*)::int FROM conversation_push_mutes
         WHERE conversation_id=ANY($10::uuid[]) OR user_id=ANY($6::text[])
       UNION ALL SELECT 'push_worker_auth_accounts', count(*)::int FROM afilli_auth_accounts
         WHERE user_id=ANY($6::text[])
       UNION ALL SELECT 'push_worker_auth_sessions', count(*)::int FROM afilli_auth_sessions
         WHERE user_id=ANY($6::text[])
    `, [userIds, emails, [...mediaIds], sharedPaymentRequestIds, workerBookIds,
      pushWorkerUserIds, pushWorkerNotificationIds, pushWorkerSubscriptionIds, pushWorkerEventKeys,
      pushWorkerConversationIds, pushWorkerMessageIds])).rows
      .filter(({ count }) => count !== 0);
    assert.deepEqual(leftoverRows, [], `Synthetic database rows remain after cleanup: ${JSON.stringify(leftoverRows)}`);

    const existenceResults = await Promise.allSettled(testMediaObjects.map((object) => object.exists()));
    const remainingObjects = existenceResults.flatMap((result, index) => {
      if (result.status === 'rejected') {
        return [`${testMediaObjects[index].name} (check failed: ${result.reason.message})`];
      }
      return result.value[0] ? [testMediaObjects[index].name] : [];
    });
    const deletionErrors = deletionResults.flatMap((result, index) =>
      result.status === 'rejected'
        ? [`${testMediaObjects[index].name} (delete failed: ${result.reason.message})`]
        : [],
    );
    assert.deepEqual(
      [...deletionErrors, ...remainingObjects],
      [],
      `Test media cleanup failed: ${[...deletionErrors, ...remainingObjects].join(', ')}`,
    );

    cleanupSucceeded = true;
    console.log(`Cleanup complete; removed ${userIds.length} synthetic users and ${mediaIds.size} test media objects.`);
  } catch (cleanupError) {
    console.error('Isolated Visual Story test cleanup failed:', cleanupError);
    process.exitCode = 1;
  } finally {
    try {
      await stopIsolatedApi();
    } finally {
      try {
        if (testSuiteLockHeartbeat) clearInterval(testSuiteLockHeartbeat);
        if (testSuiteLockAcquired) {
          await pool.query('DELETE FROM visual_story_test_locks WHERE lock_name=$1 AND owner_id=$2',
            [testSuiteLockName, marker]);
        }
      } finally {
        await pool.end();
      }
    }
  }
}

if (testCount >= 55 && cleanupSucceeded) {
  console.log(`Isolated Visual Story suite complete: ${testCount} checks passed.`);
} else {
  console.log(`Isolated Visual Story suite stopped: ${testCount} checks passed; cleanup ${cleanupSucceeded ? 'succeeded' : 'did not verify successfully'}.`);
}
