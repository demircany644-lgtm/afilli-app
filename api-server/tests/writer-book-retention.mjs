import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { transaction } from '../src/lib/community.ts';
import { assertDevelopmentDatabaseTarget } from '../tools/development-db-guard.ts';
import { purgeExpiredWriterBooks, WRITER_BOOK_RETENTION_DAYS } from '../src/lib/writer-book-retention.ts';
import { restoreWriter } from '../src/lib/writer-service.ts';

assertDevelopmentDatabaseTarget('2-day writer-book retention tests');
assert.equal(WRITER_BOOK_RETENTION_DAYS, 2);

const schema = `writer_book_retention_${randomUUID().replaceAll('-', '')}`;
const originalOptions = pool.options.options;
const originalApplicationName = pool.options.application_name;
pool.options.options = `-c search_path=${schema}`;
pool.options.application_name = schema;
const admin = await pool.connect();
await admin.query(`CREATE SCHEMA ${schema}`);
await admin.query(`SET search_path TO ${schema}`);
admin.release();

const owner = `retention-test-${randomUUID()}`;
const makeId = () => randomUUID();
const addBook = async ({ id = makeId(), deletedDays = 3, tombstoneDays = deletedDays, deleted = true, tombstone = true } = {}) => {
  await pool.query(`INSERT INTO authored_books(id,author_id,deleted_at)
    VALUES($1,$2,CASE WHEN $3 THEN now()-$4::interval ELSE NULL END)`,
  [id, owner, deleted, `${deletedDays} days`]);
  if (tombstone) {
    await pool.query(`INSERT INTO writer_book_deletions(book_id,owner_id,deleted_at)
      VALUES($1,$2,now()-$3::interval)`, [id, owner, `${tombstoneDays} days`]);
  }
  return id;
};
const addMedia = async (id = makeId()) => {
  await pool.query('INSERT INTO writer_uploads(id) VALUES($1)', [id]);
  return id;
};
const addReference = async (bookId, mediaId) => {
  await pool.query('INSERT INTO writer_media_refs(book_id,media_id) VALUES($1,$2)', [bookId, mediaId]);
};

try {
  await pool.query(`
    CREATE TABLE authored_books (
      id uuid PRIMARY KEY, author_id text NOT NULL, deleted_at timestamptz,
      writer_data jsonb, published_data jsonb, supporter_data jsonb, cover text, body text
    );
    CREATE TABLE writer_book_deletions (
      book_id uuid PRIMARY KEY, owner_id text NOT NULL, deleted_at timestamptz NOT NULL
    );
    CREATE TABLE writer_uploads (
      id uuid PRIMARY KEY, released_at timestamptz, orphaned_at timestamptz
    );
    CREATE TABLE writer_media_refs (
      book_id uuid NOT NULL REFERENCES authored_books(id) ON DELETE CASCADE,
      media_id uuid NOT NULL, PRIMARY KEY(book_id,media_id)
    );
    CREATE TABLE writer_media_reservations (
      media_id uuid NOT NULL, reservation_id uuid NOT NULL, released_at timestamptz,
      PRIMARY KEY(media_id,reservation_id)
    );
    CREATE TABLE bulletins (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      book_id uuid REFERENCES authored_books(id),
      body text NOT NULL DEFAULT '',
      photo_ids uuid[] NOT NULL DEFAULT '{}',
      deep_link text,
      CHECK(length(trim(body))>0 OR cardinality(photo_ids)>0 OR book_id IS NOT NULL)
    );
  `);

  const expiredExclusive = await addBook();
  const exclusiveMedia = await addMedia();
  await addReference(expiredExclusive, exclusiveMedia);
  const preservedBulletin = makeId();
  await pool.query(`INSERT INTO bulletins(id,book_id,body,deep_link)
    VALUES($1,$2,'Shared quote','https://afilli.site/book/example')`, [preservedBulletin, expiredExclusive]);
  const linkOnlyBulletin = makeId();
  await pool.query('INSERT INTO bulletins(id,book_id) VALUES($1,$2)', [linkOnlyBulletin, expiredExclusive]);

  const expiredShared = await addBook();
  const activeSharedBook = await addBook({ deleted: false, tombstone: false });
  const sharedMedia = await addMedia();
  await addReference(expiredShared, sharedMedia);
  await addReference(activeSharedBook, sharedMedia);

  const expiredReserved = await addBook();
  const reservedMedia = await addMedia();
  await addReference(expiredReserved, reservedMedia);
  await pool.query(`INSERT INTO writer_media_reservations(media_id,reservation_id,released_at)
    VALUES($1,$2,NULL)`, [reservedMedia, makeId()]);

  const expiredBoundary = await addBook({ deletedDays: 2, tombstoneDays: 2 });
  const recent = await addBook({ deletedDays: 1, tombstoneDays: 1 });
  const deletedWithoutTombstone = await addBook({ deletedDays: 3, tombstone: false });
  const activeWithOldTombstone = await addBook({ deleted: false, tombstoneDays: 3 });

  await assert.rejects(
    transaction(db => restoreWriter(db, expiredExclusive, owner)),
    error => error.status === 410 && /2 gün/.test(error.message),
    'an expired tombstone cannot be restored before the hourly purge',
  );
  await assert.rejects(
    transaction(db => restoreWriter(db, expiredBoundary, owner)),
    error => error.status === 410,
    'the restore window closes at the exact two-day boundary',
  );

  const first = await purgeExpiredWriterBooks();
  assert.deepEqual(first, { scanned: 4, purged: 4, skipped: 0 });

  for (const id of [expiredExclusive, expiredShared, expiredReserved, expiredBoundary]) {
    assert.equal((await pool.query('SELECT id FROM authored_books WHERE id=$1', [id])).rowCount, 0);
    assert.equal((await pool.query('SELECT book_id FROM writer_book_deletions WHERE book_id=$1', [id])).rowCount, 1,
      'the tombstone remains after the book content is purged');
  }
  for (const id of [recent, deletedWithoutTombstone, activeWithOldTombstone, activeSharedBook]) {
    assert.equal((await pool.query('SELECT id FROM authored_books WHERE id=$1', [id])).rowCount, 1,
      'recent, untracked, or non-deleted books are not purged');
  }
  await assert.rejects(
    transaction(db => restoreWriter(db, expiredExclusive, owner)),
    error => error.status === 410,
    'a stale client still cannot recreate a purged book',
  );

  const exclusive = (await pool.query('SELECT released_at,orphaned_at FROM writer_uploads WHERE id=$1', [exclusiveMedia])).rows[0];
  assert.ok(exclusive.released_at);
  assert.ok(exclusive.orphaned_at);
  const shared = (await pool.query('SELECT released_at,orphaned_at FROM writer_uploads WHERE id=$1', [sharedMedia])).rows[0];
  assert.equal(shared.released_at, null, 'media referenced by another book is retained');
  assert.equal(shared.orphaned_at, null);
  assert.equal((await pool.query('SELECT book_id FROM writer_media_refs WHERE book_id=$1 AND media_id=$2', [activeSharedBook, sharedMedia])).rowCount, 1);
  const reserved = (await pool.query('SELECT released_at,orphaned_at FROM writer_uploads WHERE id=$1', [reservedMedia])).rows[0];
  assert.equal(reserved.released_at, null, 'active offline reservations remain protected');
  assert.equal(reserved.orphaned_at, null);

  const posts = (await pool.query(`SELECT id,book_id,body,deep_link FROM bulletins
    WHERE id=ANY($1::uuid[]) ORDER BY id`, [[preservedBulletin, linkOnlyBulletin]])).rows;
  assert.equal(posts.length, 2, 'shared bulletin history remains');
  for (const post of posts) {
    assert.equal(post.book_id, null, 'the permanently deleted book is detached from old posts');
    assert.equal(post.deep_link, null, 'old posts no longer link to the missing book');
  }
  assert.equal(posts.find(post => post.id === preservedBulletin).body, 'Shared quote');
  assert.equal(posts.find(post => post.id === linkOnlyBulletin).body, 'Kitap bağlantısı kaldırıldı.');

  const repeated = await purgeExpiredWriterBooks();
  assert.deepEqual(repeated, { scanned: 0, purged: 0, skipped: 0 }, 'the cleanup is idempotent');

  const lockCandidate = await addBook({ deletedDays: 3, tombstoneDays: 3 });
  const locker = await pool.connect();
  await locker.query('BEGIN');
  try {
    await locker.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`writer-book:${lockCandidate}`]);
    const started = Date.now();
    const blockedRun = await purgeExpiredWriterBooks(1);
    const elapsed = Date.now() - started;
    assert.deepEqual(blockedRun, { scanned: 1, purged: 0, skipped: 1 });
    assert.ok(elapsed < 2_000, `a concurrent author action should not block the scheduler (${elapsed}ms)`);
  } finally {
    await locker.query('ROLLBACK').catch(() => undefined);
    locker.release();
  }

  assert.deepEqual(await purgeExpiredWriterBooks(1), { scanned: 1, purged: 1, skipped: 0 },
    'a later hourly run can retry after the author lock is released');
  assert.equal((await pool.query('SELECT id FROM authored_books WHERE id=$1', [lockCandidate])).rowCount, 0);
  console.log('PASS 2-day book retention, restore cutoff, safe media handling, bulletin detachment, idempotency, and lock retry');
} finally {
  const cleanup = await pool.connect();
  try {
    await cleanup.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  } finally {
    cleanup.release();
    pool.options.options = originalOptions;
    pool.options.application_name = originalApplicationName;
  }
}
