import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pool } from '@workspace/db';
import { GetAdminBookRemovalHealthResponse } from '@workspace/api-zod';
import { getBookRemovalHealth } from '../src/lib/book-publication.ts';
import { BookRemovalWorkerHealth, bookRemovalHealthStatus } from '../src/lib/book-removal-worker-health.ts';
import { publicBook } from '../src/lib/book-access.ts';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { assertDevelopmentDatabaseTarget } from '../tools/development-db-guard.ts';

assertDevelopmentDatabaseTarget('Synthetic removal health checks');
let checks = 0;
const eq = (a, b, label) => { assert.deepEqual(a, b, label); checks++; };
const ok = (v, label) => { assert.ok(v, label); checks++; };
const at = n => new Date(1_800_000_000_000 + n * 1000);
const worker = new BookRemovalWorkerHealth();
eq(worker.snapshot().workerLastAttemptAt, null, 'no invented worker success after restart');
worker.started(at(0));
eq(worker.snapshot().workerRunning, true, 'running worker exposed');
worker.failed(at(1));
eq(worker.snapshot().workerConsecutiveFailures, 1, 'first failed sweep counted');
eq(worker.snapshot().workerFailureSince, at(1).toISOString(), 'failure onset recorded');
worker.started(at(15)); worker.failed(at(16)); worker.started(at(30)); worker.failed(at(31));
eq(worker.snapshot().workerConsecutiveFailures, 3, 'consecutive failures counted');
eq(worker.snapshot().workerFailureSince, at(1).toISOString(), 'failure onset preserved');
const copy = worker.snapshot(); copy.workerConsecutiveFailures = 0;
eq(worker.snapshot().workerConsecutiveFailures, 3, 'callers cannot clear worker errors');
for (const [count, age, failures, expected] of [
  [0, 0, 0, 'healthy'], [1, 0, 0, 'pending'], [2, 29, 0, 'pending'],
  [1, 30, 0, 'warning'], [1, 299, 0, 'warning'], [1, 300, 0, 'critical'],
  [0, 0, 1, 'warning'], [0, 0, 2, 'warning'], [0, 0, 3, 'critical'],
]) eq(bookRemovalHealthStatus(count, age, failures), expected, `severity ${count}/${age}/${failures}`);
worker.started(at(45)); worker.succeeded(at(46));
eq(worker.snapshot().workerConsecutiveFailures, 0, 'successful retry clears streak');
eq(worker.snapshot().workerFailureSince, null, 'successful retry clears failure onset');
eq(worker.snapshot().workerLastSuccessAt, at(46).toISOString(), 'actual success recorded');
eq(worker.snapshot().workerRunning, false, 'worker finishes');

const db = await pool.connect();
try {
  await db.query('BEGIN');
  // Shadow only this connection. ROLLBACK removes all synthetic rows and tables.
  await db.query('SET LOCAL search_path=pg_temp,public');
  await db.query(`CREATE TEMP TABLE authored_books(id uuid,deleted_at timestamptz DEFAULT NULL,removal_scheduled_at timestamptz,
    admin_removed_at timestamptz,moderation_hidden boolean DEFAULT false,
    publication text DEFAULT 'published',writer_data jsonb DEFAULT '{}'::jsonb)`);
  await db.query('CREATE TEMP TABLE bulletins(book_id uuid,moderation_hidden boolean)');
  const empty = GetAdminBookRemovalHealthResponse.parse(await getBookRemovalHealth(db, worker));
  eq(empty.pendingCount, 0, 'empty backlog counted correctly');
  eq(empty.oldestScheduledAt, null, 'no invented oldest plan');
  eq(empty.oldestDelaySeconds, 0, 'empty delay is zero');
  eq(empty.status, 'healthy', 'empty backlog healthy');
  const ids = Array.from({ length: 6 }, () => randomUUID());
  await db.query(`INSERT INTO authored_books(id,removal_scheduled_at,admin_removed_at) VALUES
    ($1,clock_timestamp()-interval '10 seconds',NULL),
    ($2,clock_timestamp()-interval '45 seconds',NULL),
    ($3,clock_timestamp()-interval '600 seconds',NULL),
    ($4,clock_timestamp()+interval '1 hour',NULL),
    ($5,clock_timestamp()-interval '1 day',clock_timestamp()-interval '1 day'),
    ($6,NULL,NULL)`, ids);
  const snapshot = async () => (await db.query('SELECT * FROM authored_books ORDER BY id')).rows;
  const before = await snapshot();
  const health = GetAdminBookRemovalHealthResponse.parse(await getBookRemovalHealth(db, worker));
  eq(health.pendingCount, 3, 'only due, incomplete removals counted');
  ok(health.oldestDelaySeconds >= 600 && health.oldestDelaySeconds < 610, 'oldest real delay computed by PostgreSQL clock');
  eq(health.oldestScheduledAt, before.find(b => b.id === ids[2]).removal_scheduled_at.toISOString(), 'original deadline reported unchanged');
  eq(health.status, 'critical', 'long-lived backlog is critical despite local successful sweep');
  eq((await getBookRemovalHealth(db, new BookRemovalWorkerHealth())).status, 'critical', 'another/restarted API sees the same durable backlog');
  eq(await snapshot(), before, 'monitoring did not process, rewrite or erase plans');
  const visible = (await db.query(`SELECT b.id FROM authored_books b WHERE ${publicBook('b')} ORDER BY b.id`)).rows.map(b => b.id).sort();
  eq(visible, [ids[3], ids[5]].sort(), 'SQL access filter hides overdue books before history processing');
  await db.query(`UPDATE authored_books SET admin_removed_at=removal_scheduled_at,removal_scheduled_at=NULL
    WHERE removal_scheduled_at<=clock_timestamp() AND admin_removed_at IS NULL`);
  eq((await getBookRemovalHealth(db, worker)).pendingCount, 0, 'completed synthetic backlog disappears');
  eq((await getBookRemovalHealth(db, worker)).status, 'healthy', 'recovery returns healthy status');
  worker.started(at(60)); worker.failed(at(61)); worker.started(at(75)); worker.failed(at(76)); worker.started(at(90)); worker.failed(at(91));
  eq((await getBookRemovalHealth(db, worker)).status, 'critical', 'repeated failures remain visible even without a backlog');
  await assert.rejects(() => getBookRemovalHealth({ query: async () => { throw new Error('synthetic unavailable database'); } }, worker), /synthetic unavailable database/);
  checks++;
} finally {
  await db.query('ROLLBACK');
  db.release();
}

const users = [], marker = randomUUID().replaceAll('-', ''), password = `Synthetic ${randomUUID()}`;
const base = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;
async function api(path, token, expected, data) {
  const response = await fetch(base + path, {
    method: data ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Afilli-Client': 'native', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: data ? JSON.stringify(data) : undefined,
  });
  eq(response.status, expected, `authorization for ${path}`);
  return { response, body: await response.json() };
}
try {
  await api('/admin/book-removals/health', null, 401);
  const hash = await hashPassword(password);
  for (const role of ['user', 'operator', 'admin', 'management', 'superadmin']) {
    const id = `af_removal_health_${marker}_${role}`, email = `removal-health-${marker}-${role}@example.com`;
    users.push(id);
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, `${role}Test${marker.slice(0, 6)}`]);
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified)
      VALUES($1,$2,$3,$4,true)`, [id, email, hash, role]);
    const login = await api('/auth/login', null, 200, { email, password });
    const allowed = ['admin', 'management', 'superadmin'].includes(role);
    const result = await api('/admin/book-removals/health', login.body.token, allowed ? 200 : 403);
    if (allowed) {
      ok(GetAdminBookRemovalHealthResponse.safeParse(result.body).success, `${role} receives valid health metrics`);
      eq(result.response.headers.get('cache-control'), 'private, no-store', 'authenticated metrics never cached');
      ok(!('error' in result.body) && !('message' in result.body), 'no raw worker SQL error or personal data leaked');
    }
  }
  const card = readFileSync(new URL('../../components/BookRemovalHealthCard.tsx', import.meta.url), 'utf8');
  ok(card.indexOf('health.isError ?') < card.indexOf('labels[data.status]'), 'failed refetch cannot display cached healthy status');
  ok(card.includes('refetchInterval: live ? 15_000 : false') && card.includes('scoped(getGetAdminBookRemovalHealthQueryKey(), userId)'), 'UI refreshes while focused and isolates accounts');
  ok(card.includes('accessibilityRole={alarm') && card.includes('accessibilityRole=\"alert\"'), 'critical and unavailable states expose accessible warnings');
} finally {
  // Only synthetic IDs created in this run are eligible for cleanup.
  for (const table of ['afilli_auth_codes', 'afilli_auth_sessions', 'afilli_auth_accounts']) {
    await pool.query(`DELETE FROM ${table} WHERE user_id=ANY($1::text[])`, [users]);
  }
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
  eq((await pool.query('SELECT count(*)::int AS n FROM community_users WHERE id=ANY($1::text[])', [users])).rows[0].n, 0, 'test users cleaned');
  await pool.end();
}
console.log(`PASS ${checks} removal health checks: isolated delayed plans, exact deadline filtering, restart/global visibility, failure/recovery, read-only metrics, administrator authorization, private cache policy, UI source guards and synthetic user cleanup.`);
