import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { accounts } from './helpers/accounts.mjs';
import {
  changeWriterPublication,
  getWriterBook,
  getWriterLibrary,
  patchWriterBook,
  saveWriterBook,
  setAuthTokenGetter,
  setBaseUrl,
} from '../../api-client-react/src/index.ts';

if (process.env.NODE_ENV === 'production') {
  throw new Error('Writer cross-platform tests are development-only.');
}

const requireDb = createRequire(new URL('../../db/package.json', import.meta.url));
const { Pool } = requireDb('pg');
const pool = new Pool();
const tag = randomUUID().replaceAll('-', '');
const actors = [];
const bookIds = new Set();
const apiBase = 'http://localhost:80';

setBaseUrl(apiBase);

async function createActor(label) {
  const user = await accounts.users.createUser({
    emailAddress: [`writer-cross-platform-${tag}-${label}@example.com`],
    firstName: `Writer sync ${label}`,
  });
  const value = { id: user.id, sessionId: null, token: null };
  actors.push(value);
  const session = await accounts.sessions.createSession({ userId: value.id });
  value.sessionId = session.id;
  value.token = (await accounts.sessions.getToken(session.id)).jwt;
  return value;
}

async function asClient(actor, client, run) {
  setAuthTokenGetter(() => actor.token);
  const headers = { 'X-Afilli-Actor': actor.id };
  if (client === 'app') headers['X-Afilli-Client'] = 'native';
  return run({ headers });
}

async function expectStatus(run, expectedStatus, message) {
  try {
    await run();
  } catch (error) {
    assert.equal(error?.status, expectedStatus, message);
    return;
  }
  assert.fail(message);
}

async function approveCurrentRevision(actor, bookId) {
  const response = await fetch(`${apiBase}/api/writer-books/${bookId}/review`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${actor.token}`, 'X-Afilli-Actor': actor.id },
    body: JSON.stringify({ copyrightAccepted: true }),
  });
  const review = await response.json();
  assert.equal(response.status, 200, review?.error ?? String(response.status));
  await pool.query(`UPDATE writer_book_reviews SET status='approved',reviewer_id=$2,reviewed_at=clock_timestamp()
    WHERE id=$1 AND status='pending'`, [review.id, actor.id]);
}

async function cleanup() {
  const ownerIds = actors.map((actor) => actor.id);
  const ids = [...bookIds];
  try {
    if (ownerIds.length && ids.length) {
      await pool.query(
        `DELETE FROM social_notifications
         WHERE actor_id=ANY($1::text[]) OR recipient_id=ANY($1::text[]) OR book_id=ANY($2::uuid[])`,
        [ownerIds, ids],
      );
      await pool.query('DELETE FROM notified_book_chapters WHERE book_id=ANY($1::uuid[])', [ids]);
      await pool.query(
        'DELETE FROM authored_books WHERE id=ANY($1::uuid[]) AND author_id=ANY($2::text[])',
        [ids, ownerIds],
      );
      await pool.query(
        'DELETE FROM writer_book_deletions WHERE book_id=ANY($1::uuid[]) AND owner_id=ANY($2::text[])',
        [ids, ownerIds],
      );
    }

    for (const actor of actors) {
      await accounts.users.deleteUser(actor.id);
      await pool.query('DELETE FROM community_users WHERE id=$1', [actor.id]);
    }

    if (ownerIds.length) {
      const remaining = await pool.query(
        `SELECT
          (SELECT count(*)::int FROM community_users WHERE id=ANY($1::text[])) AS users,
          (SELECT count(*)::int FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])) AS auth_accounts,
          (SELECT count(*)::int FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])) AS sessions,
          (SELECT count(*)::int FROM authored_books WHERE author_id=ANY($1::text[])) AS books,
          (SELECT count(*)::int FROM writer_book_deletions
            WHERE owner_id=ANY($1::text[]) AND book_id=ANY($2::uuid[])) AS deletion_records,
          (SELECT count(*)::int FROM notified_book_chapters WHERE book_id=ANY($2::uuid[])) AS chapter_notices`,
        [ownerIds, ids],
      );
      assert.deepEqual(remaining.rows[0], {
        users: 0,
        auth_accounts: 0,
        sessions: 0,
        books: 0,
        deletion_records: 0,
        chapter_notices: 0,
      }, 'the test must remove only its synthetic accounts and every related record');
    }
  } finally {
    setAuthTokenGetter(null);
    setBaseUrl(null);
    await pool.end();
  }
}

async function verify() {
  try {
    const [author, other] = await Promise.all([
      createActor('author'),
      createActor('other'),
    ]);
    const bookId = randomUUID();
    bookIds.add(bookId);
    const chapterOneId = randomUUID();
    const chapterTwoId = randomUUID();
    const document = {
      title: `TEST-505 Eşitleme ${tag.slice(0, 8)}`,
      description: 'Yalnızca geliştirme ortamındaki eşitleme testi için oluşturuldu.',
      genres: ['Fantastik'],
      ageRating: 'all',
      language: 'Türkçe',
      completion: 'ongoing',
      cover: 'preset:forest',
      chapters: [
        { id: chapterOneId, title: 'Web’den Yazılan Bölüm', html: '<p>Web testi içeriği.</p>', status: 'draft' },
        { id: chapterTwoId, title: 'İkinci Bölüm', html: '<p>İkinci sentetik bölüm.</p>', status: 'draft' },
      ],
    };

    // Web client creates one private draft through the same generated API used
    // by the web writer screens.
    const webCreated = await asClient(author, 'web', (request) => saveWriterBook(bookId, {
      document,
      expectedRevision: 0,
      saveId: randomUUID(),
      localId: `test-505-${tag}`,
      sourcePlatform: 'web',
    }, request));
    assert.equal(webCreated.publication, 'draft');
    assert.equal(webCreated.sourcePlatform, 'web');

    // Android reads the shared library and complete manuscript from the same
    // generated routes used by WriterShelf and useWriterBook.
    const appLibrary = await asClient(author, 'app', (request) => getWriterLibrary(request));
    assert.equal(appLibrary.filter((book) => book.id === bookId).length, 1, 'Android library must contain one card for this book ID');
    assert.equal(appLibrary.find((book) => book.id === bookId)?.title, document.title);
    assert.equal(appLibrary.find((book) => book.id === bookId)?.chapterCount, 2);
    const appDraft = await asClient(author, 'app', (request) => getWriterBook(bookId, request));
    assert.equal(appDraft.publication, 'draft');
    assert.equal(appDraft.sourcePlatform, 'web');
    assert.equal(appDraft.document.description, document.description);
    assert.equal(appDraft.document.cover, 'preset:forest');
    assert.deepEqual(appDraft.document.chapters, webCreated.document.chapters);

    // Android saves a cover/metadata change and one chapter delta. The web
    // client then refetches the canonical server document.
    const updatedChapterOne = {
      ...appDraft.document.chapters[0],
      html: '<p>Android’den düzenlenen sentetik bölüm.</p>',
    };
    const { chapters: _chapters, ...metadata } = appDraft.document;
    const updatedMetadata = {
      ...metadata,
      description: 'Android tarafından güncellendi; sentetik test verisi.',
      cover: 'preset:night',
    };
    const appSave = await asClient(author, 'app', (request) => patchWriterBook(bookId, {
      expectedRevision: appDraft.revision,
      saveId: randomUUID(),
      upserts: [updatedChapterOne],
      deletedChapterIds: [],
      metadata: updatedMetadata,
    }, request));
    assert.equal(appSave.revision, appDraft.revision + 1);

    const webUpdated = await asClient(author, 'web', (request) => getWriterBook(bookId, request));
    assert.equal(webUpdated.document.description, updatedMetadata.description);
    assert.equal(webUpdated.document.cover, 'preset:night');
    assert.equal(webUpdated.document.chapters.length, 2);
    assert.equal(webUpdated.document.chapters[0].html, updatedChapterOne.html);
    assert.equal(webUpdated.document.chapters[1].html, appDraft.document.chapters[1].html);
    const webLibrary = await asClient(author, 'web', (request) => getWriterLibrary(request));
    assert.equal(webLibrary.filter((book) => book.id === bookId).length, 1, 'web library must not duplicate the same book ID');

    // Publication state is also shared in both directions.
    await approveCurrentRevision(author, bookId);
    const published = await asClient(author, 'app', (request) => changeWriterPublication(bookId, {
      expectedRevision: webUpdated.revision,
      action: 'publish',
    }, request));
    assert.equal(published.publication, 'published');
    const webPublished = await asClient(author, 'web', (request) => getWriterBook(bookId, request));
    assert.equal(webPublished.publication, 'published');
    assert.ok(webPublished.document.chapters.every((chapter) => chapter.status === 'published'));

    const unpublished = await asClient(author, 'web', (request) => changeWriterPublication(bookId, {
      expectedRevision: webPublished.revision,
      action: 'unpublish',
    }, request));
    assert.equal(unpublished.publication, 'draft');
    const appDraftAgain = await asClient(author, 'app', (request) => getWriterBook(bookId, request));
    assert.equal(appDraftAgain.publication, 'draft');
    assert.equal((await asClient(author, 'app', (request) => getWriterLibrary(request))
      .then((books) => books.find((book) => book.id === bookId)?.publication)), 'draft');

    // A second synthetic account cannot list, read, or overwrite the first
    // account's private manuscript.
    const otherLibrary = await asClient(other, 'app', (request) => getWriterLibrary(request));
    assert.equal(otherLibrary.some((book) => book.id === bookId), false);
    await expectStatus(
      () => asClient(other, 'app', (request) => getWriterBook(bookId, request)),
      404,
      'another account must not read the private writer book',
    );
    await expectStatus(
      () => asClient(other, 'app', (request) => saveWriterBook(bookId, {
        document,
        expectedRevision: 0,
        saveId: randomUUID(),
        localId: `other-test-505-${tag}`,
        sourcePlatform: 'app',
      }, request)),
      404,
      'another account must not overwrite the private writer book',
    );

    console.log('TÜM TESTLER GEÇTİ');
  } finally {
    await cleanup();
  }
}

await verify();
