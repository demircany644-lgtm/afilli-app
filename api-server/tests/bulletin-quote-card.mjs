import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { accounts as clerkClient } from './helpers/accounts.mjs';

const requireDb = createRequire(new URL('../../db/package.json', import.meta.url));
const { Pool } = requireDb('pg');
const pool = new Pool();
const actors = [];
const posts = [];
const books = [];
const base = 'http://localhost:80/api';

async function actor() {
  const user = await clerkClient.users.createUser({
    emailAddress: [`afilli-quote-card-${randomUUID()}@example.com`],
    firstName: 'Alıntı Kartı Kontrolü',
    skipPasswordRequirement: true,
  });
  const value = { userId: user.id, sessionId: null };
  actors.push(value);
  const session = await clerkClient.sessions.createSession({ userId: user.id });
  value.sessionId = session.id;
  return value;
}

async function api(who, route, method = 'GET', body, expected = 200) {
  const headers = { 'Content-Type': 'application/json' };
  if (who) headers.Authorization = `Bearer ${(await clerkClient.sessions.getToken(who.sessionId)).jwt}`;
  const response = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = response.status === 204 ? null : await response.json();
  const expectedStatuses = Array.isArray(expected) ? expected : [expected];
  assert.ok(expectedStatuses.includes(response.status), `${method} ${route}: expected ${expectedStatuses.join('/')} but received ${result?.error ?? response.status}`);
  return result;
}

try {
  const writer = await actor();
  await api(writer, '/community-profile', 'POST', { nickname: 'Alıntı Kartı Kontrolü' });
  const book = await api(writer, '/authored-books', 'POST', {
    localId: randomUUID(),
    title: 'Yayımlanmış deneme kitabı',
    body: 'Görsel kart API denemesi.',
  });
  books.push(book.id);

  const chapterId = randomUUID();
  const document = {
    title: book.title,
    description: '',
    genres: ['Hikaye'],
    ageRating: 'all',
    language: 'Türkçe',
    completion: 'ongoing',
    cover: null,
    chapters: [{ id: chapterId, title: 'İlk bölüm', html: '<p>Gerçek bölüm metni.</p>', status: 'published' }],
  };
  await pool.query(
    "UPDATE authored_books SET publication='published', published_at=now(), published_data=$2::jsonb WHERE id=$1",
    [book.id, JSON.stringify(document)],
  );

  await api(writer, '/bulletins', 'POST', {
    clientId: randomUUID(),
    body: '',
    photoIds: [],
    bookId: book.id,
    quoteCard: { chapterId: randomUUID(), quote: 'Bölümde olmayan alıntı.' },
  }, 400);

  const quoteCard = { chapterId, chapterTitle: 'İlk bölüm', quote: 'Gerçek bölüm metni.' };
  const request = {
    clientId: randomUUID(),
    body: '',
    photoIds: [],
    bookId: book.id,
    quoteCard: { chapterId, quote: quoteCard.quote },
  };
  const concurrent = await Promise.all([
    api(writer, '/bulletins', 'POST', request, [200, 201]),
    api(writer, '/bulletins', 'POST', request, [200, 201]),
  ]);
  assert.equal(concurrent.filter((item) => item.created === true).length, 1,
    'concurrent requests with one account-scoped client ID create exactly one bulletin');
  assert.equal(concurrent.filter((item) => item.created === false).length, 1);
  assert.equal(concurrent[0].id, concurrent[1].id);
  const post = concurrent.find((item) => item.created === true);
  posts.push(post.id);
  assert.deepEqual(post.quoteCard, quoteCard);
  assert.equal(post.book.id, book.id);

  const reloadRetry = await api(writer, '/bulletins', 'POST', request, 200);
  assert.equal(reloadRetry.created, false, 'a later request using the persisted draft client ID is a retry');
  assert.equal(reloadRetry.id, post.id);
  const secondClientRetry = await api(writer, '/bulletins', 'POST', request, 200);
  assert.equal(secondClientRetry.created, false, 'another client for the same account cannot count the post as new');
  assert.equal(secondClientRetry.id, post.id);
  assert.equal((await pool.query(
    'SELECT count(*)::int AS n FROM bulletins WHERE author_id=$1 AND client_id=$2',
    [writer.userId, request.clientId],
  )).rows[0].n, 1);

  const freshPost = await api(writer, '/bulletins', 'POST', {
    ...request,
    clientId: randomUUID(),
    body: 'A new client key creates a new quote-card bulletin.',
  }, 201);
  posts.push(freshPost.id);
  assert.equal(freshPost.created, true);
  assert.notEqual(freshPost.id, post.id);

  const publicPost = await api(null, `/bulletins/${post.id}`);
  assert.deepEqual(publicPost.quoteCard, quoteCard);
  assert.equal(publicPost.book.id, book.id);

  const edited = await api(writer, `/bulletins/${post.id}`, 'PATCH', {
    clientId: randomUUID(),
    body: 'Alıntı kartı korunmalı.',
    photoIds: [],
    bookId: book.id,
  });
  assert.deepEqual(edited.quoteCard, quoteCard);
  console.log('PASS: quote cards validate published chapters, persist server-derived titles, deduplicate concurrent/reloaded retries, and render publicly');
} finally {
  for (const id of posts) await pool.query('DELETE FROM bulletins WHERE id=$1', [id]).catch(() => {});
  for (const id of books) await pool.query('DELETE FROM authored_books WHERE id=$1', [id]).catch(() => {});
  const users = actors.map((item) => item.userId);
  if (users.length) {
    for (const table of ['afilli_auth_codes', 'afilli_auth_sessions', 'afilli_auth_accounts', 'community_users']) {
      const column = table === 'community_users' ? 'id' : 'user_id';
      await pool.query(`DELETE FROM ${table} WHERE ${column}=ANY($1::text[])`, [users]).catch(() => {});
    }
  }
  for (const item of actors) await clerkClient.users.deleteUser(item.userId).catch(() => {});
  await pool.end();
}
