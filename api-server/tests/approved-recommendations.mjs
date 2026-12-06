import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1' || !process.env.REPLIT_DEV_DOMAIN) throw new Error('Development-only fixtures');
const base = 'http://localhost:80/api', marker = randomUUID().replaceAll('-', '');
const users = ['author', 'other', 'admin'].map(role => `rec_${marker}_${role}`);
const emails = users.map((_, i) => `rec-${marker}-${i}@example.com`);
const books = [randomUUID(), randomUUID()], streams = [];
const password = `Synthetic ${randomUUID()}`;
let checks = 0, before;
const ok = (value, message) => { assert.ok(value, message); checks++; };
async function api(path, token, method = 'GET', body, expected = 200) {
  const response = await fetch(base + path, { method, headers: {
    'Content-Type': 'application/json', 'X-Afilli-Client': 'native', ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json();
  assert.equal(response.status, expected, `${method} ${path}: ${result?.error ?? 'unexpected status'}`);
  checks++;
  return result;
}
const feed = async () => (await api('/discovery/promoted-books')).filter(book => books.includes(book.id));
const decide = (id, token, decision) => api(`/admin/book-promotion-requests/${id}/decision`, token, 'POST', { decision, reason: 'Synthetic verification' });
async function fingerprint() {
  const result = await pool.query(`SELECT
    (SELECT md5(coalesce(jsonb_agg(to_jsonb(b) ORDER BY id)::text,'')) FROM authored_books b WHERE NOT(id=ANY($1::uuid[]))) AS books,
    (SELECT md5(coalesce(jsonb_agg(jsonb_build_array(id,nickname,avatar) ORDER BY id)::text,'')) FROM community_users WHERE NOT(id=ANY($2::text[]))) AS profiles,
    (SELECT md5(coalesce(jsonb_agg(to_jsonb(s) ORDER BY id)::text,'')) FROM book_promotion_settings s) AS settings,
    (SELECT count(*)::int FROM writer_likes) AS likes,
    (SELECT count(*)::int FROM writer_comments) AS comments`, [books, users]);
  return result.rows[0];
}
async function until(predicate, message) {
  const limit = Date.now() + 6000;
  while (!predicate() && Date.now() < limit) await new Promise(resolve => setTimeout(resolve, 25));
  ok(predicate(), message);
}
async function subscribe() {
  const controller = new AbortController();
  const response = await fetch(base + '/discovery/promoted-books/events', { signal: controller.signal });
  assert.equal(response.status, 200);
  const stream = { controller, changes: 0, error: null };
  streams.push(stream);
  stream.task = (async () => {
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf('\n\n')) !== -1) {
          if (buffer.slice(0, index).includes('event: change')) stream.changes++;
          buffer = buffer.slice(index + 2);
        }
      }
    } catch (error) { if (!controller.signal.aborted) stream.error = error; }
  })();
  await until(() => stream.changes > 0, 'Recommendation stream connects and requests fresh approvals');
  return stream;
}

try {
  before = await fingerprint();
  const settings = (await pool.query('SELECT enabled,allowed_durations FROM book_promotion_settings WHERE id=true')).rows[0];
  if (!settings?.enabled || !settings.allowed_durations.length) throw new Error('Submission settings must already allow testing; no real settings were changed');
  const durationDays = settings.allowed_durations[0], hash = await hashPassword(password);
  for (let i = 0; i < users.length; i++) {
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [users[i], `RecTest${i}-${marker}`]);
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified)
      VALUES($1,$2,$3,$4,true)`, [users[i], emails[i], hash, i === 2 ? 'admin' : 'user']);
  }
  for (const id of books) {
    const document = { title: `Recommendation ${id}`, description: 'Synthetic approval-only fixture', cover: 'preset:paper',
      genres: ['Roman'], ageRating: 'all', completion: 'ongoing', language: 'Türkçe',
      chapters: [{ id: randomUUID(), title: 'Bölüm', html: '<p>Test metni.</p>', status: 'published' }] };
    await pool.query(`INSERT INTO authored_books(id,author_id,local_id,title,body,writer_data,published_data,publication,published_at,writer_revision)
      VALUES($1::uuid,$2,$1::text,$3,'',$4,$4,'published',now(),1)`, [id, users[0], document.title, document]);
  }
  const tokens = await Promise.all(emails.map(async email => (await api('/auth/login', null, 'POST', { email, password })).token));
  const [author, other, admin] = tokens;
  ok((await feed()).length === 0, 'Published catalog books without approval never appear as recommendations');
  const catalog = await api(`/discovery/books?search=${encodeURIComponent(books[0])}`);
  ok(catalog.items.some(book => book.id === books[0]), 'Ordinary published catalog remains functional');
  const clientRequestId = randomUUID();
  const pending = await api(`/authored-books/${books[0]}/promotion-requests`, author, 'POST', { durationDays, clientRequestId }, 201);
  ok(pending.status === 'pending', 'Submission waits for administrator approval');
  ok((await api(`/authored-books/${books[0]}/promotion-requests`, author, 'POST', { durationDays, clientRequestId }, 201)).id === pending.id, 'Submission retry is idempotent');
  ok((await feed()).length === 0, 'Pending submission is excluded');
  await api(`/admin/book-promotion-requests/${pending.id}/decision`, other, 'POST', { decision: 'approve_free' }, 403);
  await api(`/admin/book-promotion-requests/${pending.id}/decision`, null, 'POST', { decision: 'approve_free' }, 401);
  ok((await api('/admin/book-promotion-requests?status=pending', admin)).items.some(row => row.id === pending.id), 'Administrator receives pending request');
  await decide(pending.id, admin, 'reject');
  ok((await feed()).length === 0, 'Rejected submission is excluded');
  const first = await subscribe(), second = await subscribe();
  const eventBefore = [first.changes, second.changes];
  const approved = await decide(pending.id, admin, 'approve_free');
  ok(approved.status === 'active', 'Administrator can approve a previously rejected request');
  await until(() => first.changes > eventBefore[0] && second.changes > eventBefore[1], 'Both open screens receive committed approval event');
  let list = await feed();
  ok(list.length === 1 && list[0].id === books[0], 'Only explicitly approved book appears once');
  ok(Date.parse(list[0].recommendationExpiresAt) > Date.now(), 'Feed supplies server-controlled placement deadline');
  const response = await fetch(base + '/discovery/promoted-books');
  ok(response.headers.get('cache-control')?.includes('no-store'), 'HTTP intermediaries cannot reuse stale approvals');
  await response.arrayBuffer();
  const retries = await Promise.all(Array.from({ length: 5 }, () => decide(pending.id, admin, 'approve_free')));
  ok(retries.every(row => row.expiresAt === approved.expiresAt), 'Concurrent approval retries neither duplicate nor extend an active placement');
  const eventCount = first.changes;
  await decide(pending.id, admin, 'reject');
  await until(() => first.changes > eventCount, 'Removal invalidates other open screens immediately');
  ok((await feed()).length === 0, 'Admin removal excludes book without deleting the book');
  ok((await pool.query('SELECT count(*)::int AS n FROM authored_books WHERE id=$1', [books[0]])).rows[0].n === 1, 'Removed recommendation retains its book record');
  await decide(pending.id, admin, 'approve_free');
  ok((await feed()).length === 1, 'Reapproval restores recommendation');
  const publication = `/admin/books/${books[0]}/publication`;
  await api(publication, admin, 'POST', { action: 'remove', reason: 'admin_decision', explanation: 'Synthetic test' });
  ok((await feed()).length === 0, 'Unpublished book is excluded even with an active recommendation');
  await api(`/admin/book-promotion-requests/${pending.id}/decision`, admin, 'POST', { decision: 'approve_free' }, 409);
  await api(publication, admin, 'POST', { action: 'republish' });
  ok((await feed()).length === 1, 'Republished approved book returns within its existing valid placement');
  const scheduledFor = new Date(Date.now() + 60_000).toISOString();
  await api(publication, admin, 'POST', { action: 'schedule', reason: 'admin_decision', scheduledFor });
  list = await feed();
  ok(Date.parse(list[0].recommendationExpiresAt) <= Date.parse(scheduledFor), 'Client visibility deadline never exceeds scheduled book removal');
  await api(publication, admin, 'POST', { action: 'cancel' });
  await pool.query(`UPDATE book_promotion_requests SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1`, [pending.id]);
  ok((await feed()).length === 0, 'Expired placement is excluded at query time');
  await decide(pending.id, admin, 'approve_free');
  await pool.query(`UPDATE book_promotion_requests SET decision=NULL WHERE id=$1`, [pending.id]);
  ok((await feed()).length === 0, 'Active status alone cannot bypass missing administrator approval evidence');
  await pool.query(`UPDATE book_promotion_requests SET status='rejected',decision='reject' WHERE id=$1`, [pending.id]);
  await decide(pending.id, admin, 'approve_free');
  ok((await feed()).length === 1, 'A genuine new admin decision restores approval evidence');
  await decide(pending.id, admin, 'reject');
  const newer = await api(`/authored-books/${books[0]}/promotion-requests`, author, 'POST', { durationDays, clientRequestId: randomUUID() }, 201);
  await api(`/admin/book-promotion-requests/${pending.id}/decision`, admin, 'POST', { decision: 'approve_free' }, 409);
  await decide(newer.id, admin, 'approve_free');
  ok((await feed()).length === 1, 'A newer pending application cannot be bypassed by reactivating an older one');
  ok(!first.error && !second.error, 'Recommendation event streams remain healthy');
  console.log(`PASS: ${checks} authenticated API, SQL, concurrent retry and live recommendation checks.`);
} finally {
  for (const stream of streams) stream.controller.abort();
  await Promise.all(streams.map(stream => stream.task));
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('DELETE FROM book_promotion_requests WHERE author_id=ANY($1::text[])', [users]);
    await db.query('DELETE FROM book_publication_actions WHERE book_id=ANY($1::uuid[])', [books]);
    await db.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[])', [users]);
    await db.query('DELETE FROM authored_books WHERE id=ANY($1::uuid[]) AND author_id=ANY($2::text[])', [books, users]);
    await db.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [users]);
    await db.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [users]);
    await db.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
    await db.query('COMMIT');
    if (before) assert.deepEqual(await fingerprint(), before, 'Real books, profiles, settings, likes and comments must remain unchanged');
    console.log('Synthetic fixtures cleaned; real book/profile fingerprints, settings, likes and comments unchanged. No production database accessed.');
  } catch (error) { await db.query('ROLLBACK'); throw error; }
  finally { db.release(); await pool.end(); }
}
