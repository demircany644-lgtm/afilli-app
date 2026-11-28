import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { accounts } from './helpers/accounts.mjs';
import {
  setBaseUrl, setAuthTokenGetter, saveWriterBook, patchWriterBook, getWriterBook,
  getWriterLibrary, copyWriterBook, deleteWriterBook,
  getSaveWriterBookUrl, getPatchWriterBookUrl, getDeleteWriterBookUrl, getCopyWriterBookUrl,
} from '../../api-client-react/src/index.ts';

if (process.env.NODE_ENV === 'production') throw new Error('Development-only test');
const require = createRequire(new URL('../../db/package.json', import.meta.url));
const { Pool } = require('pg');
const pool = new Pool();
const ids = new Set();
let actor;
const id = randomUUID();
// Use generated URLs and generated operations, not hand-written fetch paths:
// direct server tests alone missed PATCH and DELETE being generated under /copy.
assert.equal(getSaveWriterBookUrl(id), `/api/writer-books/${id}`);
assert.equal(getPatchWriterBookUrl(id), `/api/writer-books/${id}`);
assert.equal(getDeleteWriterBookUrl(id), `/api/writer-books/${id}`);
assert.equal(getCopyWriterBookUrl(id), `/api/writer-books/${id}/copy`);
setBaseUrl('http://localhost:80');
try {
  actor = await accounts.users.createUser({
    emailAddress: [`writer-routing-${randomUUID()}@example.com`], firstName: 'Routing test',
  });
  const session = await accounts.sessions.createSession({ userId: actor.id });
  const { jwt } = await accounts.sessions.getToken(session.id);
  setAuthTokenGetter(() => jwt);
  const options = { headers: { 'X-Afilli-Actor': actor.id, 'X-Afilli-Client': 'native' } };
  const document = {
    title: `Routing-${randomUUID()}`, description: 'Isolated draft', cover: 'preset:forest',
    genres: ['Roman'], ageRating: 'all', language: 'Türkçe', completion: 'ongoing',
    chapters: [{ id: randomUUID(), title: 'İlk bölüm', html: '<p>Korunan taslak.</p>', status: 'draft' }],
  };
  ids.add(id);
  const saved = await saveWriterBook(id, {
    document, expectedRevision: 0, saveId: randomUUID(), localId: `routing-${id}`,
  }, options);
  assert.equal(saved.revision, 1);
  const updatedChapter = { ...document.chapters[0], html: '<p>Güncellenen taslak.</p>' };
  const { chapters: _chapters, ...metadata } = document;
  const delta = { expectedRevision: saved.revision, saveId: randomUUID(),
    upserts: [updatedChapter], deletedChapterIds: [], metadata: { ...metadata, description: 'Kaydedilen açıklama' } };
  const receipt = await patchWriterBook(id, delta, options);
  assert.equal(receipt.revision, saved.revision + 1);
  assert.deepEqual(await patchWriterBook(id, delta, options), receipt, 'same request remains idempotent');
  const reopened = await getWriterBook(id, options);
  assert.equal(reopened.document.title, document.title);
  assert.equal(reopened.document.chapters[0].html, updatedChapter.html);
  assert.equal(reopened.document.chapters[0].title, document.chapters[0].title);
  assert.equal(reopened.document.chapters[0].status, 'draft');
  assert.deepEqual(reopened.document.genres, document.genres);
  assert.equal(reopened.document.description, 'Kaydedilen açıklama');
  assert.equal(reopened.document.cover, document.cover);
  assert.equal(reopened.publication, 'draft');
  const shelf = await getWriterLibrary(options);
  assert.ok(shelf.some(book => book.id === id));
  assert.equal(shelf.find(book => book.id === id).title, document.title);
  assert.equal(shelf.find(book => book.id === id).chapterCount, 1);
  const copy = await copyWriterBook(id, { clientRequestId: randomUUID() }, options);
  ids.add(copy.id);
  assert.notEqual(copy.id, id);
  assert.equal(copy.document.chapters[0].html, updatedChapter.html);
  await deleteWriterBook(copy.id, { expectedRevision: copy.revision }, options);
  assert.equal((await getWriterBook(id, options)).revision, reopened.revision, 'deleting copy preserves source');
  await deleteWriterBook(id, { expectedRevision: reopened.revision }, options);
  assert.ok(!(await getWriterLibrary(options)).some(book => ids.has(book.id)));
  console.log('PASS generated writer client: correct URLs, create, PATCH save/retry, reopen, library, copy and independent delete. Synthetic PostgreSQL data only.');
} finally {
  setAuthTokenGetter(null);
  setBaseUrl(null);
  try {
    if (actor) {
      // Restrict cleanup to this process's synthetic identity and tracked IDs.
      await pool.query('DELETE FROM authored_books WHERE author_id=$1 AND id=ANY($2::uuid[])', [actor.id, [...ids]]);
      await pool.query('DELETE FROM writer_book_deletions WHERE owner_id=$1 AND book_id=ANY($2::uuid[])', [actor.id, [...ids]]);
      await accounts.users.deleteUser(actor.id);
      await pool.query('DELETE FROM community_users WHERE id=$1', [actor.id]);
    }
  } finally { await pool.end(); }
}
