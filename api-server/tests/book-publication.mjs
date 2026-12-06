import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { sweepScheduledBookRemovals } from '../src/lib/book-publication.ts';
import { assertDevelopmentDatabaseTarget } from '../tools/development-db-guard.ts';

assertDevelopmentDatabaseTarget('Synthetic book publication checks');
const marker = randomUUID().replaceAll('-', ''), password = `Synthetic ${randomUUID()}`;
const users = [], books = [], roles = ['user', 'admin', 'management', 'superadmin', 'operator'];
const base = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;
const prefix = 'Yayin-' + marker;
let checks = 0;
const ok = (value, label) => { assert.ok(value, label); checks++; };
const eq = (actual, expected, label) => { assert.deepEqual(actual, expected, label); checks++; };
async function api(path, token, method = 'GET', data, expected = 200) {
  const response = await fetch(base + path, { method,
    headers: { 'Content-Type': 'application/json', 'X-Afilli-Client': 'native', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const text = await response.text(), result = text ? JSON.parse(text) : null;
  eq(response.status, expected, `${method} ${path}: ${result?.error ?? text.slice(0, 80)}`);
  return result;
}
const path = id => `/admin/books/${id}/publication`;
const change = (id, token, data, expected = 200) => api(path(id), token, 'POST', data, expected);
const existingBooks = async () => (await pool.query(`SELECT count(*)::int AS n,
  coalesce(sum(hashtextextended(to_jsonb(b)::text,0)::numeric),0)::text AS fingerprint
  FROM authored_books b WHERE NOT(id=ANY($1::uuid[]))`, [books])).rows[0];
const document = title => ({ title, description: 'Synthetic publication lifecycle check', genres: ['Aşk'],
  ageRating: 'all', language: 'Türkçe', completion: 'ongoing', cover: 'preset:paper',
  chapters: [{ id: randomUUID(), title: 'Bölüm', html: '<p>Kalıcı örnek içerik.</p>', status: 'published' }] });
let original;
try {
  original = await existingBooks();
  const hash = await hashPassword(password), tokens = {};
  for (const role of roles) {
    const id = `af_pub_${marker}_${role}`, email = `pub-${marker}-${role}@example.com`;
    users.push(id);
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, `${role}Denetim`]);
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified) VALUES($1,$2,$3,$4,true)`,
      [id, email, hash, role]);
    tokens[role] = (await api('/auth/login', null, 'POST', { email, password })).token;
  }
  const owner = users[0];
  for (let n = 0; n < 4; n++) {
    const id = randomUUID(), doc = document(`${prefix}-${n}`); books.push(id);
    await pool.query(`INSERT INTO authored_books(id,author_id,local_id,title,body,writer_data,published_data,
      publication,published_at,writer_revision,created_at)
      VALUES($1::uuid,$2,$1::text,$3,'Kalıcı örnek içerik.',$4,$4,$5,now()-interval '1 hour',1,now()-interval '2 hours')`,
    [id, owner, doc.title, doc, n === 3 ? 'draft' : 'published']);
  }
  const [book, timed, raced, draft] = books;
  await pool.query(`INSERT INTO book_promotion_requests(book_id,author_id,client_request_id,book_title,author_nickname,
    duration_days,status,decision,starts_at,expires_at) VALUES($1,$2,$3,$4,'OkurDenetim',3,'active','free',now(),now()+interval '3 days')`,
  [book, owner, randomUUID(), `${prefix}-0`]);
  await api(path(book), null, 'GET', undefined, 401);
  for (const token of [tokens.user, tokens.operator]) {
    await api(path(book), token, 'GET', undefined, 403);
    await change(book, token, { action: 'remove', reason: 'other' }, 403);
    await change(book, token, { action: 'republish' }, 403);
    await change(book, token, { action: 'schedule', reason: 'other', scheduledFor: new Date(Date.now() + 60000).toISOString() }, 403);
  }
  for (const role of ['admin', 'management', 'superadmin']) {
    const state = await api(path(book), tokens[role]);
    ok(state.canRemove, `${role} can manage released books`);
  }
  const admin = tokens.admin;
  await api('/admin/content/book/' + book, admin, 'PATCH', { hidden: true, reason: 'Use structured removal' }, 400);
  await change(book, admin, { action: 'remove' }, 400);
  await change(book, admin, { action: 'remove', reason: 'invalid' }, 400);
  await change(book, admin, { action: 'remove', reason: 'other', explanation: 'x'.repeat(2001) }, 400);
  await change(book, admin, { action: 'schedule', reason: 'other' }, 400);
  await change(book, admin, { action: 'schedule', reason: 'other', scheduledFor: new Date(Date.now() - 60000).toISOString() }, 400);
  await change(draft, admin, { action: 'remove', reason: 'other' }, 409);
  await change(book, admin, { action: 'republish' }, 409);
  eq((await api(path(book), admin)).history.length, 0, 'rejected operations do not create history');

  async function visible(id, expected) {
    const cards = await api('/discovery/book-cards?ids=' + id);
    eq(cards.some(c => c.id === id), expected, 'home-card visibility');
    const discovery = await api('/discovery/books?search=' + encodeURIComponent(prefix));
    eq(discovery.items.some(c => c.id === id), expected, 'all-books/discovery visibility');
    if (id === book) {
      const promoted = await api('/discovery/promoted-books');
      eq(promoted.some(c => c.id === id), expected, 'Afilli recommendations visibility');
    }
    await api('/authored-books/' + id, null, 'GET', undefined, expected ? 200 : 404);
  }
  await visible(book, true);
  const snapshot = (await pool.query('SELECT body,writer_data,published_data FROM authored_books WHERE id=$1', [book])).rows[0];
  let state = await change(book, admin, { action: 'remove', reason: 'copyright', explanation: 'Sentetik izin kontrolü' });
  ok(state.removedAt, 'immediate removal timestamp');
  eq(state.history.length, 1, 'one durable removal record');
  const removal = state.history[0], first = state.firstPublishedAt;
  eq(removal.status, 'removed');
  eq(removal.reason, 'copyright'); eq(removal.explanation, 'Sentetik izin kontrolü');
  eq(removal.actorId, users[1]); eq(removal.authorId, owner); eq(removal.title, `${prefix}-0`);
  ok(removal.actorName && removal.authorName);
  ok(removal.publishedSeconds >= 3599 && removal.publishedSeconds < 3630, 'historical duration uses existing publication');
  eq(removal.totalPublishedSeconds, state.totalPublishedSeconds);
  await visible(book, false);
  await change(book, admin, { action: 'remove', reason: 'other' }, 409);
  eq((await api(path(book), admin)).history.length, 1, 'repeated removal does not duplicate history');

  // The author cannot bypass the administrator removal by publishing again.
  const authorBook = await api(`/writer-books/${book}`, tokens.user);
  const authorRetried = await api(`/writer-books/${book}/publication`, tokens.user, 'POST', { action: 'publish', expectedRevision: authorBook.revision });
  await visible(book, false);
  eq((await pool.query('SELECT body,writer_data,published_data FROM authored_books WHERE id=$1', [book])).rows[0], snapshot,
    'manuscript and released snapshot survive removal and author retry');
  await api(`/writer-books/${book}/publication`, tokens.user, 'POST', { action: 'unpublish', expectedRevision: authorRetried.revision });
  ok((await api(path(book), admin)).canRepublish, 'administrator can restore the preserved release snapshot without publishing new draft edits');
  await pool.query('UPDATE authored_books SET moderation_hidden=true WHERE id=$1', [book]);
  await change(book, admin, { action: 'republish' }, 409);
  ok((await api(path(book), admin)).moderationHidden, 'independent moderation cannot be bypassed by republication');
  await pool.query('UPDATE authored_books SET moderation_hidden=false WHERE id=$1', [book]);
  state = await change(book, tokens.management, { action: 'republish' });
  eq(state.removedAt, null); eq(state.firstPublishedAt, first); eq(state.history.length, 1);
  ok(new Date(state.publishedAt) > new Date(first), 'republication has a new timestamp');
  eq(state.history[0].republishedById, users[2]);
  ok(state.totalPublishedSeconds >= removal.totalPublishedSeconds && state.totalPublishedSeconds <= removal.totalPublishedSeconds + 3,
    'removed interval not included in published duration');
  eq(state.history[0].removedAt, removal.removedAt, 'original removal timestamp survives republication');
  await visible(book, true);
  await pool.query('UPDATE authored_books SET publication_cycle_at=now()-interval \'2 minutes\' WHERE id=$1', [book]);
  state = await change(book, tokens.superadmin, { action: 'remove', reason: 'user_report' });
  eq(state.history.length, 2, 'second cycle appended, not replaced');
  ok(state.totalPublishedSeconds >= removal.totalPublishedSeconds + 119, 'total includes both publication cycles');
  await change(book, admin, { action: 'republish' });

  // Plans can be changed and cancelled without erasing earlier plans.
  const future = new Date(Date.now() + 3600000).toISOString();
  state = await change(timed, admin, { action: 'schedule', reason: 'content_rules', scheduledFor: future });
  eq(state.scheduledAt, future); eq(state.history[0].removedAt, null);
  await visible(timed, true);
  state = await change(timed, admin, { action: 'schedule', reason: 'book_information', scheduledFor: new Date(Date.now() + 7200000).toISOString() });
  eq(state.history.length, 2); eq(state.history.filter(r => r.status === 'cancelled').length, 1);
  state = await change(timed, admin, { action: 'cancel' });
  eq(state.scheduledAt, null); eq(state.history.filter(r => r.status === 'cancelled').length, 2);
  ok(state.history.every(r => r.cancelledAt && r.cancelledById === users[1]));
  await change(timed, admin, { action: 'cancel' }, 409);

  const deadline = new Date(Date.now() + 1200).toISOString();
  await change(timed, admin, { action: 'schedule', reason: 'admin_decision', scheduledFor: deadline });
  await new Promise(resolve => setTimeout(resolve, 1250));
  await visible(timed, false); // SQL access predicate enforces the boundary without waiting for the worker.
  await Promise.all([sweepScheduledBookRemovals(), sweepScheduledBookRemovals()]);
  state = await api(path(timed), admin);
  eq(state.removedAt, deadline, 'effective removal occurs at the scheduled deadline');
  eq(state.history.filter(r => r.status === 'removed').length, 1, 'multiple workers record only one removal');
  await change(timed, admin, { action: 'republish' });
  await visible(timed, true);

  const concurrent = await Promise.all([tokens.admin, tokens.management].map(async token => {
    const response = await fetch(base + path(raced), { method: 'POST', headers: {
      'Content-Type': 'application/json', 'X-Afilli-Client': 'native', Authorization: `Bearer ${token}`,
    }, body: JSON.stringify({ action: 'remove', reason: 'other' }) });
    return response.status;
  }));
  eq(concurrent.sort(), [200, 409], 'two API administrators cannot remove the same book twice');
  eq((await api(path(raced), admin)).history.length, 1);
  await change(raced, admin, { action: 'republish' });
  const workerDeadline = new Date(Date.now() + 1200).toISOString();
  await change(raced, admin, { action: 'schedule', reason: 'other', scheduledFor: workerDeadline });
  // Do not call the lifecycle GET or the sweep: only the actual running
  // API worker may complete this removal.
  const workerTimeout = Date.now() + 19000;
  let workerRow;
  do {
    workerRow = (await pool.query('SELECT admin_removed_at FROM authored_books WHERE id=$1', [raced])).rows[0];
    if (workerRow.admin_removed_at) break;
    await new Promise(resolve => setTimeout(resolve, 250));
  } while (Date.now() < workerTimeout);
  eq(workerRow.admin_removed_at?.toISOString(), workerDeadline, 'the real API background timer executes the plan');
  await pool.query("UPDATE afilli_auth_accounts SET role='user' WHERE user_id=$1", [users[1]]);
  await change(book, admin, { action: 'remove', reason: 'other' }, 403);
  await api(path(book), admin, 'GET', undefined, 403);
  const audit = (await pool.query(`SELECT count(*)::int AS n FROM admin_audit WHERE target_id=ANY($1::text[])`, [books])).rows[0].n;
  ok(audit >= 10, 'lifecycle writes have administrative audit records');
  eq(await existingBooks(), original, 'all pre-existing book rows and values are unchanged');
  console.log(`PASS ${checks} book publication checks: authorization, required reasons, immediate/scheduled removal, exact deadline, concurrency, cancellation, author bypass prevention, republication, cumulative durations, persistent history, home/discovery/recommendation exclusions and real-book preservation.`);
} finally {
  // Only IDs generated by this test are eligible. No application/user data is touched.
  await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM book_publication_actions WHERE book_id=ANY($1::uuid[])', [books]);
  await pool.query('DELETE FROM book_promotion_requests WHERE book_id=ANY($1::uuid[])', [books]);
  await pool.query('DELETE FROM authored_books WHERE id=ANY($1::uuid[])', [books]);
  for (const table of ['afilli_auth_codes', 'afilli_auth_sessions', 'afilli_auth_accounts']) {
    await pool.query(`DELETE FROM ${table} WHERE user_id=ANY($1::text[])`, [users]);
  }
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
  await pool.end();
}
