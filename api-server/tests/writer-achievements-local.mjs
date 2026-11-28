import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import {
  recordWriterPopularitySnapshot, syncWriterPopularityBadgeNotifications,
  writerBadgesSql, writerPopularityHistory, writerRecentReadRankSql,
} from '../src/lib/writer-achievements.ts';
import { PERSON_WITH_WRITER_BADGES, profileData } from '../src/lib/social.ts';
import { threads } from '../src/lib/direct-messages.ts';
import { bookData } from '../src/lib/community.ts';
import { bookNotifications, readBookNotification } from '../src/lib/book-notifications.ts';
import { authoredCards } from '../src/lib/writer-service.ts';

if (process.env.NODE_ENV === 'production') throw new Error('Development tests only');
const marker = randomUUID().replaceAll('-', '');
const authorId = `badge_author_${marker}`;
const isolatedAuthorId = `badge_isolated_${marker}`;
const readerPrefix = `badge_reader_${marker}_`;
const readerIds = Array.from({ length: 50_010 }, (_, i) => `${readerPrefix}${i + 1}`);
const rivalIds = Array.from({ length: 10 }, (_, i) => `badge_rival_${marker}_${i + 1}`);
const bookIds = Array.from({ length: 13 }, () => randomUUID());
const isolatedBookId = randomUUID();
const previousBillingSetting = process.env.AFILLI_BILLING_ENABLED;
process.env.AFILLI_BILLING_ENABLED = 'false';

async function badgeKeys(ownerId = authorId, db = pool) {
  const result = await db.query(`SELECT ${writerBadgesSql('$1')} AS badges`, [ownerId]);
  return result.rows[0].badges;
}
async function seedReads(bookId, count) {
  await pool.query(`INSERT INTO book_reads(book_id,reader_id,day,created_at)
    SELECT $1::uuid,$2||i::text,CURRENT_DATE,now() FROM generate_series(1,$3::int) i`,
  [bookId, readerPrefix, count]);
}
async function assertStableTieCutoff() {
  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query('BEGIN');
    inTransaction = true;
    await client.query(`CREATE TEMP TABLE authored_books(
      id uuid,author_id text,publication text,moderation_hidden boolean
    ) ON COMMIT DROP`);
    await client.query(`CREATE TEMP TABLE book_reads(
      book_id uuid,reader_id text,created_at timestamptz
    ) ON COMMIT DROP`);

    const tieAuthors = Array.from({ length: 11 }, (_, index) =>
      `badge_tie_${marker}_${String(index + 1).padStart(2, '0')}`);
    const tieBooks = tieAuthors.map(() => randomUUID());
    await client.query(`INSERT INTO authored_books(id,author_id,publication,moderation_hidden)
      SELECT source.id,source.author_id,'published',false
      FROM unnest($1::uuid[],$2::text[]) AS source(id,author_id)`, [tieBooks, tieAuthors]);
    await client.query(`INSERT INTO book_reads(book_id,reader_id,created_at)
      SELECT b.id,b.author_id||'_reader_'||reader.i::text,now()
      FROM authored_books b CROSS JOIN generate_series(1,25) AS reader(i)`);

    const queryRanks = () => client.query(`SELECT authors.author_id,
        ${writerRecentReadRankSql('authors.author_id')} AS rank,
        ${writerBadgesSql('authors.author_id')} AS badges
      FROM unnest($1::text[]) AS authors(author_id)
      ORDER BY authors.author_id`, [tieAuthors]);
    const result = await queryRanks();
    const expected = tieAuthors.map((authorId, index) => ({
      authorId,
      rank: index < 10 ? index + 1 : null,
      popular: index < 10,
    }));
    const summarize = rows => rows.map(row => ({
      authorId: row.author_id,
      rank: row.rank,
      popular: row.badges.includes('popular'),
    }));
    assert.deepEqual(summarize(result.rows), expected,
      'equal counts are ordered by author ID; rank 10 receives the badge and rank 11 does not');
    assert.deepEqual(summarize((await queryRanks()).rows), expected,
      'repeated calculations keep the same top-ten authors');

    await client.query('ROLLBACK');
    inTransaction = false;
  } catch (error) {
    if (inTransaction) await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
async function assertWriterPopularityBadgeTransitions() {
  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query('BEGIN');
    inTransaction = true;
    await client.query(`CREATE TEMP TABLE authored_books(
      id uuid,author_id text,publication text,moderation_hidden boolean
    ) ON COMMIT DROP`);
    await client.query(`CREATE TEMP TABLE book_reads(
      book_id uuid,reader_id text,created_at timestamptz
    ) ON COMMIT DROP`);
    await client.query(`CREATE TEMP TABLE writer_popular_badge_authors(
      author_id text PRIMARY KEY,is_popular boolean NOT NULL,updated_at timestamptz NOT NULL DEFAULT now()
    ) ON COMMIT DROP`);
    await client.query(`CREATE TEMP TABLE writer_popular_badge_sync(
      id boolean PRIMARY KEY,initialized_at timestamptz NOT NULL DEFAULT now()
    ) ON COMMIT DROP`);
    await client.query(`CREATE TEMP TABLE social_notifications(
      recipient_id text NOT NULL,actor_id text NOT NULL,kind text NOT NULL,event_key text NOT NULL,
      notification_body text,UNIQUE(recipient_id,event_key)
    ) ON COMMIT DROP`);

    const authors = Array.from({ length: 11 }, (_, index) =>
      `badge_notice_${marker}_${String(index + 1).padStart(2, '0')}`);
    const books = authors.map(() => randomUUID());
    await client.query(`INSERT INTO authored_books(id,author_id,publication,moderation_hidden)
      SELECT source.id,source.author_id,'published',false
      FROM unnest($1::uuid[],$2::text[]) AS source(id,author_id)`, [books, authors]);
    await client.query(`INSERT INTO book_reads(book_id,reader_id,created_at)
      SELECT b.id,b.author_id||'_reader_'||reader.i::text,now()
      FROM authored_books b CROSS JOIN generate_series(1,25) AS reader(i)`);

    assert.equal(await syncWriterPopularityBadgeNotifications(client), 0,
      'the first run establishes the baseline without sending misleading notices');
    assert.equal((await client.query(
      'SELECT count(*)::int AS count FROM writer_popular_badge_authors WHERE is_popular=true',
    )).rows[0].count, 10);
    assert.equal((await client.query('SELECT count(*)::int AS count FROM social_notifications')).rows[0].count, 0);

    await client.query(`INSERT INTO book_reads(book_id,reader_id,created_at)
      VALUES($1,$2,now())`, [books[10], `${authors[10]}_extra_reader`]);
    assert.equal(await syncWriterPopularityBadgeNotifications(client), 2,
      'one author enters and the displaced tenth author leaves');
    const firstTransitions = await client.query(`SELECT recipient_id,notification_body
      FROM social_notifications ORDER BY recipient_id`);
    assert.deepEqual(firstTransitions.rows.map(row => row.recipient_id), [authors[9], authors[10]]);
    assert.match(firstTransitions.rows.find(row => row.recipient_id === authors[10]).notification_body, /kazandın/);
    assert.match(firstTransitions.rows.find(row => row.recipient_id === authors[9]).notification_body, /kaldırıldı/);
    assert.equal(await syncWriterPopularityBadgeNotifications(client), 0,
      'recalculating an unchanged top ten does not repeat notices');
    assert.equal((await client.query('SELECT count(*)::int AS count FROM social_notifications')).rows[0].count, 2);

    await client.query('DELETE FROM book_reads WHERE book_id=$1 AND reader_id=$2',
      [books[10], `${authors[10]}_extra_reader`]);
    assert.equal(await syncWriterPopularityBadgeNotifications(client), 2,
      'the reverse ranking transition sends one new notice to each affected author');
    assert.equal(await syncWriterPopularityBadgeNotifications(client), 0,
      'recalculating the restored ranking does not repeat notices');
    assert.equal((await client.query('SELECT count(*)::int AS count FROM social_notifications')).rows[0].count, 4);

    await client.query('ROLLBACK');
    inTransaction = false;
  } catch (error) {
    if (inTransaction) await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
async function assertWriterBadgeInboxVisibility(ownerId) {
  const eventKey = `writer-badge-inbox-test:${marker}`;
  const body = 'Afilli Popüler Yazar rozetini kazandın. Son 30 günlük sıralamada ilk 10 yazar arasındasın.';
  try {
    await pool.query(`INSERT INTO social_notifications
      (recipient_id,actor_id,kind,event_key,notification_body)
      VALUES($1,$1,'writer_badge',$2,$3)`, [ownerId, eventKey, body]);
    const page = await bookNotifications(ownerId);
    const item = page.items.find(notification => notification.kind === 'writer_badge'
      && notification.body === body);
    assert.ok(item, 'writer badge changes are visible in the existing notification inbox');
    await readBookNotification(ownerId, item.id);
    const refreshed = await bookNotifications(ownerId);
    assert.equal(refreshed.items.find(notification => notification.id === item.id)?.read, true,
      'writer badge notifications can be marked read through the existing inbox');
  } finally {
    await pool.query('DELETE FROM social_notifications WHERE recipient_id=$1 AND event_key=$2', [ownerId, eventKey]);
  }
}
async function publicApi(path) {
  const response = await fetch(`http://localhost:80/api${path}`);
  const text = await response.text();
  assert.equal(response.status, 200, `${path}: ${text}`);
  return text ? JSON.parse(text) : null;
}

try {
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [authorId, 'Yazar test']);
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [isolatedAuthorId, 'İkinci yazar test']);
  await pool.query(`INSERT INTO community_users(id,nickname)
    SELECT $1||i::text,'Okur test' FROM generate_series(1,50010) i`, [readerPrefix]);
  await pool.query(`INSERT INTO community_users(id,nickname)
    SELECT id,'Rakip test' FROM unnest($1::text[]) AS id`, [rivalIds]);
  await pool.query(`INSERT INTO authored_books(id,author_id,local_id,title,body,publication,created_at)
    SELECT id,$1,id::text,'Rozet testi','', 'published',now()
    FROM unnest($2::uuid[]) AS id`, [authorId, bookIds.slice(0, 3)]);
  await pool.query(`INSERT INTO authored_books(id,author_id,local_id,title,body,publication,created_at)
    VALUES($1,$2,$3,'Diğer yazar kitabı','','published',now())`,
  [isolatedBookId, isolatedAuthorId, `isolated-${marker}`]);
  await pool.query(`INSERT INTO book_reads(book_id,reader_id,day,created_at)
    SELECT $1::uuid,$2||i::text,CURRENT_DATE,now() FROM generate_series(1,25000) i
    UNION ALL
    SELECT $3::uuid,$2||i::text,CURRENT_DATE,now() FROM generate_series(25001,40000) i
    UNION ALL
    SELECT $4::uuid,$2||i::text,CURRENT_DATE,now() FROM generate_series(40001,50000) i`,
  [bookIds[0], readerPrefix, bookIds[1], bookIds[2]]);

  assert.deepEqual((await badgeKeys()).sort(), ['master', 'popular', 'successful']);
  const authorProfile = await profileData(authorId, authorId);
  assert.deepEqual(authorProfile.writerBadges, ['successful', 'master', 'popular'],
    'earned badges remain available while billing is disabled');
  assert.equal(authorProfile.publishedBookCount, 3);
  assert.equal(authorProfile.lifetimeReadCount, 50_000);
  assert.equal(authorProfile.popularReadCount, 50_000);
  assert.ok(authorProfile.popularReadRank !== null
    && authorProfile.popularReadRank >= 1 && authorProfile.popularReadRank <= 10);
  const viewerProfile = await profileData(authorId, isolatedAuthorId);
  assert.deepEqual(viewerProfile.writerBadges, authorProfile.writerBadges);
  assert.equal(viewerProfile.publishedBookCount, null, 'published-book progress is private to the author');
  assert.equal(viewerProfile.lifetimeReadCount, null, 'lifetime-read progress is private to the author');
  assert.equal(viewerProfile.popularReadCount, null);
  assert.equal(viewerProfile.popularReadRank, null);
  const [apiProfile, peopleResults, profileContent] = await Promise.all([
    publicApi(`/profiles/${encodeURIComponent(authorId)}`),
    publicApi(`/profiles?search=${encodeURIComponent('Yazar test')}`),
    publicApi(`/profiles/${encodeURIComponent(authorId)}/content?tab=books`),
  ]);
  await assertWriterBadgeInboxVisibility(authorId);
  assert.deepEqual(apiProfile.writerBadges, authorProfile.writerBadges,
    'profile endpoint returns the earned badges');
  assert.deepEqual(peopleResults.items.find(person => person.id === authorId)?.writerBadges, authorProfile.writerBadges,
    'people search endpoint returns the earned badges');
  assert.deepEqual(profileContent.books.find(book => book.id === bookIds[0])?.author.writerBadges, authorProfile.writerBadges,
    'profile book list returns the earned badges');

  const profileBookAuthor = (await pool.query(
    `SELECT ${PERSON_WITH_WRITER_BADGES} AS author FROM community_users u WHERE u.id=$1`, [authorId],
  )).rows[0].author;
  assert.deepEqual(profileBookAuthor.writerBadges, authorProfile.writerBadges,
    'profile book rows use the same badges as the profile header');
  const bookCards = await authoredCards(authorId);
  assert.deepEqual(bookCards.find(book => book.id === bookIds[0])?.author.writerBadges, authorProfile.writerBadges);
  assert.deepEqual((await bookData(bookIds[0])).author.writerBadges, authorProfile.writerBadges);
  const peopleSearchAuthor = (await pool.query(
    `SELECT ${writerBadgesSql('u.id')} AS "writerBadges" FROM community_users u WHERE u.id=$1`, [authorId],
  )).rows[0].writerBadges;
  assert.deepEqual(peopleSearchAuthor, authorProfile.writerBadges,
    'people search rows expose the same achievement calculation');
  const threadId = (await pool.query(`INSERT INTO conversations(user_low,user_high)
    VALUES(least($1::text,$2::text),greatest($1::text,$2::text)) RETURNING id`,
  [authorId, isolatedAuthorId])).rows[0].id;
  const chatPeer = (await threads(isolatedAuthorId, threadId))[0].peer;
  assert.deepEqual(chatPeer.writerBadges, authorProfile.writerBadges,
    'conversation detail exposes the same badges as profile and book screens');
  const historyClient = await pool.connect();
  try {
    await historyClient.query('BEGIN');
    const snapshotDate = (daysAgo) => {
      const date = new Date();
      date.setUTCDate(date.getUTCDate() - daysAgo);
      return date.toISOString().slice(0, 10);
    };
    const firstDate = snapshotDate(2);
    const secondDate = snapshotDate(1);
    assert.ok(await recordWriterPopularitySnapshot(historyClient, firstDate));
    assert.equal(await recordWriterPopularitySnapshot(historyClient, firstDate), 0);
    await historyClient.query(`INSERT INTO writer_popularity_snapshots
      (author_id,snapshot_date,rank,recent_read_count) VALUES($1,$2,11,40000)`,
    [authorId, secondDate]);
    const ownHistory = await writerPopularityHistory(authorId, historyClient);
    assert.deepEqual(ownHistory.map((item) => item.date), [secondDate, firstDate]);
    assert.equal(ownHistory[0].rank, null, 'past ranks outside the top ten are not exposed');
    assert.equal(ownHistory[0].recentReadCount, 40_000);
    assert.equal(ownHistory[1].rank, authorProfile.popularReadRank);
    assert.deepEqual(await writerPopularityHistory(isolatedAuthorId, historyClient), [],
      'authors without a recorded position have a genuine empty history');
    await historyClient.query('ROLLBACK');
  } catch (error) {
    await historyClient.query('ROLLBACK');
    throw error;
  } finally {
    historyClient.release();
  }
  assert.deepEqual(await badgeKeys(isolatedAuthorId), []);
  await pool.query(`INSERT INTO book_reads(book_id,reader_id,day,created_at)
    SELECT $1,id,CURRENT_DATE,now() FROM unnest($2::text[]) AS id`,
  [isolatedBookId, readerIds.slice(0, 10_000)]);
  assert.deepEqual((await badgeKeys(isolatedAuthorId)).sort(), ['popular', 'successful']);
  assert.deepEqual((await badgeKeys()).sort(), ['master', 'popular', 'successful']);
  const firstAuthorRank = (await profileData(authorId, authorId)).popularReadRank;
  const secondAuthorRank = (await profileData(isolatedAuthorId, isolatedAuthorId)).popularReadRank;
  assert.ok(firstAuthorRank !== null && secondAuthorRank !== null && firstAuthorRank < secondAuthorRank);
  await pool.query('DELETE FROM book_reads WHERE book_id=$1', [isolatedBookId]);
  assert.deepEqual(await badgeKeys(isolatedAuthorId), []);
  await pool.query(`INSERT INTO book_reads(book_id,reader_id,day,created_at)
    SELECT $1::uuid,$2||i::text,CURRENT_DATE,now()
    FROM generate_series(1,50_000) i`, [isolatedBookId, readerPrefix]);
  const realReaderProfile = await profileData(isolatedAuthorId, isolatedAuthorId);
  const realReaderBadges = await badgeKeys(isolatedAuthorId);
  assert.equal(realReaderProfile.publishedBookCount, 1);
  assert.equal(realReaderProfile.lifetimeReadCount, 50_000);
  assert.equal(realReaderProfile.popularReadCount, 50_000);
  assert.ok(realReaderProfile.popularReadRank !== null
    && realReaderProfile.popularReadRank >= 1 && realReaderProfile.popularReadRank <= 10);
  assert.deepEqual(realReaderBadges.sort(), ['popular', 'successful'],
    'real readers can earn the Popular Writer badge');

  await pool.query(`INSERT INTO book_reads(book_id,reader_id,day,created_at)
    SELECT $1::uuid,$2::text,CURRENT_DATE - i::int,now() - i::int * interval '1 day'
    FROM generate_series(0,29) i`, [isolatedBookId, isolatedAuthorId]);
  const withSelfReads = await profileData(isolatedAuthorId, isolatedAuthorId);
  assert.equal(withSelfReads.popularReadCount, realReaderProfile.popularReadCount,
    'the author’s own reads do not change the 30-day count');
  assert.equal(withSelfReads.lifetimeReadCount, realReaderProfile.lifetimeReadCount,
    'the author’s own reads do not change lifetime achievement progress');
  assert.equal(withSelfReads.popularReadRank, realReaderProfile.popularReadRank,
    'the author’s own reads do not change the ranking');
  assert.deepEqual((await badgeKeys(isolatedAuthorId)).sort(), realReaderBadges.sort());

  await pool.query('DELETE FROM book_reads WHERE book_id=$1 AND reader_id=ANY($2::text[])',
    [isolatedBookId, readerIds.slice(0, 50_000)]);
  const selfOnlyProfile = await profileData(isolatedAuthorId, isolatedAuthorId);
  assert.equal(selfOnlyProfile.popularReadCount, 0);
  assert.equal(selfOnlyProfile.popularReadRank, null);
  assert.deepEqual(await badgeKeys(isolatedAuthorId), [],
    'self-reads alone cannot place an author in the top ten');

  await pool.query('DELETE FROM book_reads WHERE book_id=$1', [isolatedBookId]);
  await pool.query(`INSERT INTO book_reads(book_id,reader_id,day,created_at)
    SELECT $1,id,CURRENT_DATE,now() FROM unnest($2::text[]) AS id`,
  [isolatedBookId, readerIds.slice(0, 9_999)]);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM book_reads WHERE book_id=$1', [isolatedBookId])).rows[0].count, 9_999);
  assert.equal((await badgeKeys(isolatedAuthorId)).includes('successful'), false,
    '9,999 distinct eligible daily reads remain below the successful-writer threshold');
  const sameDayRetry = await pool.query(`INSERT INTO book_reads(book_id,reader_id,day,created_at)
    VALUES($1,$2,CURRENT_DATE,now()) ON CONFLICT DO NOTHING RETURNING book_id`,
  [isolatedBookId, readerIds[0]]);
  assert.equal(sameDayRetry.rowCount, 0, 'a same-reader, same-book, same-day retry is idempotent');
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM book_reads WHERE book_id=$1', [isolatedBookId])).rows[0].count, 9_999);
  assert.equal((await badgeKeys(isolatedAuthorId)).includes('successful'), false,
    'a duplicate does not push the author over the badge threshold');

  const nextDayRead = await pool.query(`INSERT INTO book_reads(book_id,reader_id,day,created_at)
    VALUES($1,$2,CURRENT_DATE-1,now()-interval '1 day') ON CONFLICT DO NOTHING RETURNING book_id`,
  [isolatedBookId, readerIds[0]]);
  assert.equal(nextDayRead.rowCount, 1, 'the same reader can contribute a new read on a different day');
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM book_reads WHERE book_id=$1', [isolatedBookId])).rows[0].count, 10_000);
  assert.equal((await badgeKeys(isolatedAuthorId)).includes('successful'), true,
    'the genuine new-day read reaches the successful-writer threshold');

  await pool.query('DELETE FROM book_reads WHERE book_id=$1 AND reader_id=$2', [bookIds[2], readerIds[49999]]);
  await pool.query(`INSERT INTO book_reads(book_id,reader_id,day,created_at)
    VALUES($1,$2,CURRENT_DATE,now())`, [bookIds[2], authorId]);
  assert.deepEqual((await badgeKeys()).sort(), ['popular', 'successful']);
  await pool.query('DELETE FROM book_reads WHERE book_id=$1 AND reader_id=$2', [bookIds[2], authorId]);
  await pool.query(`INSERT INTO book_reads(book_id,reader_id,day,created_at)
    VALUES($1,$2,CURRENT_DATE,now())`, [bookIds[2], readerIds[49999]]);
  assert.deepEqual((await badgeKeys()).sort(), ['master', 'popular', 'successful']);

  await pool.query(`DELETE FROM book_reads WHERE book_id=ANY($1::uuid[])
    AND reader_id <> ALL($2::text[])`, [bookIds.slice(0, 3), readerIds.slice(0, 10_000)]);
  assert.deepEqual((await badgeKeys()).sort(), ['popular', 'successful']);
  await pool.query('DELETE FROM book_reads WHERE book_id=$1 AND reader_id=$2', [bookIds[0], readerIds[0]]);
  await pool.query(`INSERT INTO book_reads(book_id,reader_id,day,created_at)
    VALUES($1,$2,CURRENT_DATE,now())`, [bookIds[0], authorId]);
  assert.deepEqual(await badgeKeys(), ['popular']);
  await pool.query('DELETE FROM book_reads WHERE book_id=$1 AND reader_id=$2', [bookIds[0], authorId]);
  await pool.query(`INSERT INTO book_reads(book_id,reader_id,day,created_at)
    VALUES($1,$2,CURRENT_DATE,now())`, [bookIds[0], readerIds[0]]);
  assert.deepEqual((await badgeKeys()).sort(), ['popular', 'successful']);

  const cutoffClient = await pool.connect();
  try {
    await cutoffClient.query('BEGIN');
    await cutoffClient.query(`UPDATE book_reads SET created_at=now()-interval '31 days'
      WHERE book_id=ANY($1::uuid[])`, [bookIds.slice(0, 3)]);
    await cutoffClient.query(`UPDATE book_reads SET created_at=now()-interval '30 days'
      WHERE book_id=$1 AND reader_id=$2`, [bookIds[0], readerIds[0]]);
    assert.deepEqual((await badgeKeys(authorId, cutoffClient)).sort(), ['popular', 'successful']);
    await cutoffClient.query(`UPDATE book_reads SET created_at=now()-interval '30 days'-interval '1 microsecond'
      WHERE book_id=$1 AND reader_id=$2`, [bookIds[0], readerIds[0]]);
    assert.deepEqual((await badgeKeys(authorId, cutoffClient)).sort(), ['successful']);
    await cutoffClient.query(`UPDATE book_reads SET created_at=now()
      WHERE book_id=ANY($1::uuid[])`, [bookIds.slice(0, 3)]);
    await cutoffClient.query('COMMIT');
  } catch (error) {
    await cutoffClient.query('ROLLBACK');
    throw error;
  } finally {
    cutoffClient.release();
  }

  await pool.query("UPDATE book_reads SET created_at=now()-interval '31 days' WHERE book_id=ANY($1::uuid[])", [bookIds.slice(0, 3)]);
  assert.deepEqual((await badgeKeys()).sort(), ['successful']);
  await pool.query('UPDATE book_reads SET created_at=now() WHERE book_id=$1 AND reader_id=$2', [bookIds[0], readerIds[0]]);
  assert.deepEqual((await badgeKeys()).sort(), ['popular', 'successful']);

  await pool.query(`INSERT INTO authored_books(id,author_id,local_id,title,body,publication,created_at)
    SELECT b.id,r.id,b.id::text,'Rakip kitap','', 'published',now()
    FROM unnest($1::uuid[]) WITH ORDINALITY b(id,ord)
    JOIN unnest($2::text[]) WITH ORDINALITY r(id,ord) USING(ord)`, [bookIds.slice(3), rivalIds]);
  await pool.query(`INSERT INTO book_reads(book_id,reader_id,day,created_at)
    SELECT b.id,readerPrefix.id,CURRENT_DATE,now()
    FROM unnest($1::uuid[]) WITH ORDINALITY b(id,ord)
    JOIN unnest($2::text[]) WITH ORDINALITY readerPrefix(id,ord) ON true
    WHERE readerPrefix.ord<=2`, [bookIds.slice(3), readerIds.slice(0, 2)]);
  assert.deepEqual((await badgeKeys()).sort(), ['successful']);
  assert.equal((await profileData(authorId, authorId)).popularReadRank, null);
  await pool.query(`UPDATE book_reads SET created_at=now()-interval '31 days'
    WHERE book_id=ANY($1::uuid[])`, [bookIds.slice(3)]);
  assert.deepEqual((await badgeKeys()).sort(), ['popular', 'successful']);
  const reenteredProfile = await profileData(authorId, authorId);
  assert.ok(reenteredProfile.popularReadRank !== null
    && reenteredProfile.popularReadRank >= 1 && reenteredProfile.popularReadRank <= 10);
  assert.ok(reenteredProfile.writerBadges.includes('popular'));
  await pool.query(`UPDATE book_reads SET created_at=now()
    WHERE book_id=ANY($1::uuid[])`, [bookIds.slice(3)]);
  assert.deepEqual((await badgeKeys()).sort(), ['successful']);
  assert.equal((await profileData(authorId, authorId)).popularReadRank, null);

  await pool.query("UPDATE authored_books SET publication='draft' WHERE id=$1", [bookIds[0]]);
  assert.deepEqual(await badgeKeys(), [], 'reads on a draft book do not earn any badge');
  const draftProfile = await profileData(authorId, authorId);
  assert.equal(draftProfile.popularReadCount, 0, 'draft reads are excluded from the visible read total');
  assert.equal(draftProfile.lifetimeReadCount, 0, 'reads on a draft book do not count toward lifetime achievement progress');
  assert.equal(draftProfile.popularReadRank, null, 'draft reads do not enter the popularity ranking');
  await pool.query("UPDATE authored_books SET publication='published' WHERE id=$1", [bookIds[0]]);
  assert.deepEqual(await badgeKeys(), ['successful'],
    'eligible lifetime reads count again when the draft book is published');
  assert.equal((await profileData(authorId, authorId)).lifetimeReadCount, 10_000);

  await pool.query('DELETE FROM book_reads WHERE book_id=ANY($1::uuid[])', [bookIds.slice(0, 3)]);
  await seedReads(bookIds[0], 50_000);
  await pool.query(`UPDATE authored_books SET publication='published',moderation_hidden=false
    WHERE id=ANY($1::uuid[])`, [bookIds.slice(0, 3)]);
  assert.deepEqual((await badgeKeys()).sort(), ['master', 'popular', 'successful']);

  await pool.query("UPDATE authored_books SET publication='draft' WHERE id=ANY($1::uuid[])", [bookIds.slice(1, 3)]);
  assert.deepEqual((await badgeKeys()).sort(), ['popular', 'successful'],
    'draft books do not count toward the three-published-book badge requirement');
  const draftAchievementProfile = await profileData(authorId, authorId);
  assert.equal(draftAchievementProfile.publishedBookCount, 1);
  assert.equal(draftAchievementProfile.lifetimeReadCount, 50_000);
  assert.equal(draftAchievementProfile.popularReadCount, 50_000);

  await pool.query("UPDATE authored_books SET publication='published',moderation_hidden=true WHERE id=ANY($1::uuid[])",
    [bookIds.slice(1, 3)]);
  assert.deepEqual((await badgeKeys()).sort(), ['popular', 'successful'],
    'moderation-hidden books do not count toward the three-published-book badge requirement');
  const hiddenAchievementProfile = await profileData(authorId, authorId);
  assert.equal(hiddenAchievementProfile.publishedBookCount, 1);
  assert.equal(hiddenAchievementProfile.lifetimeReadCount, 50_000);

  await pool.query('UPDATE authored_books SET moderation_hidden=true WHERE id=$1', [bookIds[0]]);
  assert.deepEqual(await badgeKeys(), [], 'reads from a moderation-hidden book do not earn badges');
  const moderatedProfile = await profileData(authorId, authorId);
  assert.equal(moderatedProfile.publishedBookCount, 0);
  assert.equal(moderatedProfile.lifetimeReadCount, 0);
  assert.equal(moderatedProfile.popularReadCount, 0, 'moderation-hidden reads are excluded from the visible read total');
  assert.equal(moderatedProfile.popularReadRank, null, 'moderation-hidden reads do not enter the popularity ranking');

  await pool.query('UPDATE authored_books SET moderation_hidden=false WHERE id=$1', [bookIds[0]]);
  assert.deepEqual((await badgeKeys()).sort(), ['popular', 'successful'],
    'eligible reads count again when the hidden book is restored');
  const restoredAchievementProfile = await profileData(authorId, authorId);
  assert.equal(restoredAchievementProfile.publishedBookCount, 1);
  assert.equal(restoredAchievementProfile.lifetimeReadCount, 50_000);
  assert.equal(restoredAchievementProfile.popularReadCount, 50_000);

  await pool.query('UPDATE authored_books SET moderation_hidden=false WHERE id=ANY($1::uuid[])', [bookIds.slice(1, 3)]);
  assert.deepEqual((await badgeKeys()).sort(), ['master', 'popular', 'successful'],
    'restoring all published books recalculates the full badge set');
  const fullAchievementProfile = await profileData(authorId, authorId);
  assert.equal(fullAchievementProfile.publishedBookCount, 3);
  assert.equal(fullAchievementProfile.lifetimeReadCount, 50_000);
  await assertStableTieCutoff();
  await assertWriterPopularityBadgeTransitions();
  console.log('PASS Popular Writer transitions notify on entry/exit, deduplicate recalculations, and appear in the inbox.');
} finally {
  await pool.query('DELETE FROM conversations WHERE user_low=ANY($1::text[]) OR user_high=ANY($1::text[])', [[authorId, isolatedAuthorId]]);
  await pool.query('DELETE FROM book_reads WHERE book_id=ANY($1::uuid[]) OR reader_id=ANY($2::text[])', [[...bookIds, isolatedBookId], readerIds]);
  await pool.query('DELETE FROM authored_books WHERE id=ANY($1::uuid[])', [[...bookIds, isolatedBookId]]);
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [[authorId, isolatedAuthorId, ...readerIds, ...rivalIds]]);
  if (previousBillingSetting === undefined) delete process.env.AFILLI_BILLING_ENABLED;
  else process.env.AFILLI_BILLING_ENABLED = previousBillingSetting;
  await pool.end();
}
