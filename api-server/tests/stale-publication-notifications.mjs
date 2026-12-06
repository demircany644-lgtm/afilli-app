import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { bookNotifications, readBookNotification, readAllBookNotifications } from '../src/lib/book-notifications.ts';
import { openPublicationNotification } from '../../lib/publication-notification-navigation.ts';
import { assertDevelopmentDatabaseTarget } from '../tools/development-db-guard.ts';

assertDevelopmentDatabaseTarget('Isolated stale book/bulletin notification checks');
const schema = `notif291_${randomUUID().replaceAll('-', '')}`;
assert.match(schema, /^notif291_[a-f0-9]{32}$/);
const db = await pool.connect();
let checks = 0;
const eq = (a, b, message) => { assert.deepEqual(a, b, message); checks++; };
const ok = (v, message) => { assert.ok(v, message); checks++; };
const missing = async action => { await assert.rejects(action, error => error.status === 404); checks++; };
const owner = 'synthetic-reader', other = 'synthetic-other', actor = 'synthetic-admin';
const ids = Object.fromEntries(['bookA', 'bookB', 'bookC', 'bulletinA', 'bulletinB', 'chapter', 'comment',
  'adminA', 'adminC', 'bulletinNoticeA', 'bulletinNoticeB', 'chapterNotice', 'likeNotice', 'commentNotice', 'replyNotice', 'otherNotice']
  .map(key => [key, randomUUID()]));
const list = cursor => bookNotifications(owner, cursor, false, db);
const read = id => readBookNotification(owner, id, false, db);
const realFingerprints = async () => {
  const result = {};
  for (const table of ['authored_books', 'bulletins', 'social_notifications']) {
    result[table] = (await db.query(`SELECT count(*)::int AS n,
      coalesce(sum(hashtextextended(to_jsonb(t)::text,0)::numeric),0)::text AS fingerprint
      FROM public.${table} t`)).rows[0];
  }
  return result;
};
let original;
try {
  original = await realFingerprints();
  await db.query(`CREATE SCHEMA "${schema}"`);
  await db.query(`SET search_path="${schema}",public`);
  eq((await db.query('SELECT current_schema() AS name')).rows[0].name, schema, 'fixtures cannot resolve to public writes');
  await db.query(`CREATE TABLE community_users(id text PRIMARY KEY,nickname text NOT NULL);
    CREATE TABLE authored_books(id uuid PRIMARY KEY,author_id text,title text,
      publication text DEFAULT 'published',moderation_hidden boolean DEFAULT false,
      admin_removed_at timestamptz,removal_scheduled_at timestamptz,
      writer_data jsonb DEFAULT '{}'::jsonb,published_data jsonb);
    CREATE TABLE bulletins(id uuid PRIMARY KEY,author_id text,book_id uuid,moderation_hidden boolean DEFAULT false);
    CREATE TABLE writer_comments(id uuid PRIMARY KEY,book_id uuid,body text);
    CREATE TABLE writer_comment_nodes(id uuid PRIMARY KEY,parent_id uuid,moderation_hidden boolean DEFAULT false);
    CREATE TABLE social_notifications(id uuid PRIMARY KEY,recipient_id text,actor_id text,kind text,event_key text,
      notification_body text,book_id uuid,bulletin_id uuid,video_id uuid,comment_id uuid,chapter_id uuid,application_id uuid,
      read boolean NOT NULL DEFAULT false,created_at timestamptz DEFAULT clock_timestamp(),
      UNIQUE(recipient_id,event_key))`);
  // Orphan references are deliberately retained to prove filtering, not deletion,
  // prevents stale history from entering the inbox. No production FK is changed.
  await db.query('INSERT INTO community_users VALUES($1,$1),($2,$2),($3,$3)', [owner, other, actor]);
  await db.query(`INSERT INTO authored_books(id,author_id,title,published_data) VALUES
    ($1,$4,'Kitap A','{"chapters":[]}'),($2,$5,'Kitap B',$6),($3,$4,'Kitap C','{"chapters":[]}')`,
  [ids.bookA, ids.bookB, ids.bookC, actor, owner, JSON.stringify({ chapters: [{ id: ids.chapter }] })]);
  await db.query('INSERT INTO bulletins(id,author_id) VALUES($1,$3),($2,$3)', [ids.bulletinA, ids.bulletinB, actor]);
  await db.query('INSERT INTO writer_comments VALUES($1,$2,$3)', [ids.comment, ids.bookB, 'Sentetik yorum']);
  await db.query('INSERT INTO writer_comment_nodes(id) VALUES($1)', [ids.comment]);
  const add = (id, kind, book, bulletin, chapter = null, comment = null, recipient = owner) => db.query(`
    INSERT INTO social_notifications(id,recipient_id,actor_id,kind,event_key,notification_body,book_id,bulletin_id,chapter_id,comment_id)
    VALUES($1,$2,$3,$4,$5,'Sentetik bildirim',$6,$7,$8,$9)`,
  [id, recipient, actor, kind, kind === 'admin_publication'
    ? `admin-publication:${bulletin ? 'bulletin' : 'book'}:${bulletin ?? book}` : `synthetic:${id}`, book, bulletin, chapter, comment]);
  await add(ids.adminA, 'admin_publication', ids.bookA, null);
  await add(ids.adminC, 'admin_publication', ids.bookC, null);
  await add(ids.bulletinNoticeA, 'admin_publication', null, ids.bulletinA);
  await add(ids.bulletinNoticeB, 'admin_publication', null, ids.bulletinB);
  await add(ids.chapterNotice, 'chapter', ids.bookB, null, ids.chapter);
  await add(ids.likeNotice, 'book_like', ids.bookB, null);
  await add(ids.commentNotice, 'book_comment', ids.bookB, null, ids.chapter, ids.comment);
  await add(ids.replyNotice, 'comment_reply', ids.bookB, null, ids.chapter, ids.comment);
  await add(ids.otherNotice, 'admin_publication', ids.bookA, null, null, null, other);
  const initial = await list(), baseline = initial.items.map(n => n.id);
  eq(initial.items.length, 8, 'all valid book/bulletin notices visible');
  eq(initial.unreadCount, 8, 'only this recipient contributes to unread count');
  const oldBook = initial.items.find(n => n.id === ids.adminA);
  const oldBulletin = initial.items.find(n => n.id === ids.bulletinNoticeA);
  const visibleExcept = async (excluded, message) => {
    const page = await list();
    eq(page.items.map(n => n.id).sort(), baseline.filter(id => !excluded.includes(id)).sort(), message);
    eq(page.unreadCount, page.items.filter(n => !n.read).length, `${message}: unread matches eligibility`);
    return page;
  };
  const oldClick = async (notice, expectedStatus = 404) => {
    const routes = [], reads = []; let refreshes = 0;
    await assert.rejects(() => openPublicationNotification(notice, {
      isCurrentOwner: () => true,
      markRead: id => { reads.push(id); return read(id); },
      refresh: () => { refreshes++; }, navigate: route => routes.push(route),
    }), error => error.status === expectedStatus);
    checks++;
    eq(reads, [notice.id], 'stale click validates only its own notice ID');
    eq(routes, [], 'stale click never navigates or falls back to another publication');
    eq(refreshes, 1, 'stale click invalidates inbox and badge caches');
  };
  const rawRead = async id => (await db.query('SELECT read FROM social_notifications WHERE id=$1', [id])).rows[0].read;
  for (const [change, restore, label] of [
    ['moderation_hidden=true', 'moderation_hidden=false', 'moderated book'],
    ["publication='draft'", "publication='published'", 'unpublished book'],
    ['admin_removed_at=clock_timestamp()', 'admin_removed_at=NULL', 'admin-removed book'],
    ["removal_scheduled_at=clock_timestamp()-interval '1 second'", 'removal_scheduled_at=NULL', 'deadline already elapsed before worker completion'],
  ]) {
    await db.query(`UPDATE authored_books SET ${change} WHERE id=$1`, [ids.bookA]);
    await visibleExcept([ids.adminA], label);
    await oldClick(oldBook);
    eq(await rawRead(ids.adminA), false, `${label}: hidden notice not marked read`);
    eq(await rawRead(ids.adminC), false, `${label}: unrelated notice not marked read`);
    await db.query(`UPDATE authored_books SET ${restore} WHERE id=$1`, [ids.bookA]);
  }
  await db.query("UPDATE authored_books SET publication='draft' WHERE id=$1", [ids.bookB]);
  await visibleExcept([ids.chapterNotice, ids.likeNotice, ids.commentNotice, ids.replyNotice], 'all book activity disappears with its book');
  await missing(() => read(ids.likeNotice));
  await db.query("UPDATE authored_books SET publication='published' WHERE id=$1", [ids.bookB]);
  await db.query('UPDATE bulletins SET moderation_hidden=true WHERE id=$1', [ids.bulletinA]);
  await visibleExcept([ids.bulletinNoticeA], 'hidden bulletin');
  await oldClick(oldBulletin);
  await db.query('UPDATE bulletins SET moderation_hidden=false WHERE id=$1', [ids.bulletinA]);
  await db.query('UPDATE social_notifications SET bulletin_id=$2 WHERE id=$1', [ids.adminA, ids.bulletinA]);
  await visibleExcept([ids.adminA], 'ambiguous source references');
  await missing(() => read(ids.adminA));
  await db.query('UPDATE social_notifications SET bulletin_id=NULL WHERE id=$1', [ids.adminA]);
  await db.query('UPDATE social_notifications SET bulletin_id=$2 WHERE id=$1', [ids.bulletinNoticeA, ids.bulletinB]);
  await visibleExcept([ids.bulletinNoticeA], 'a notice cannot be retargeted to another bulletin');
  await missing(() => read(ids.bulletinNoticeA));
  await db.query('UPDATE social_notifications SET bulletin_id=$2,actor_id=$3 WHERE id=$1', [ids.bulletinNoticeA, ids.bulletinA, other]);
  await visibleExcept([ids.bulletinNoticeA], 'publication actor must match its author');
  await db.query('UPDATE social_notifications SET actor_id=$2 WHERE id=$1', [ids.bulletinNoticeA, actor]);
  await missing(() => readBookNotification(other, ids.adminA, false, db));
  eq(await rawRead(ids.adminA), false, 'another account cannot mark this recipient notice read');
  await missing(() => readBookNotification(owner, ids.adminA, true, db));
  for (const [notice, pathname, target] of [
    [oldBook, '/authored-book/[id]', ids.bookA],
    [oldBulletin, '/bulletin/[id]', ids.bulletinA],
  ]) {
    const routes = [];
    eq(await openPublicationNotification(notice, { isCurrentOwner: () => true, markRead: read,
      refresh: () => {}, navigate: value => routes.push(value) }), 'opened', 'valid original publication still opens');
    eq(routes, [{ pathname, params: { id: target } }], 'exact source retained');
    eq(await rawRead(notice.id), true, 'only clicked notice marked read');
  }
  eq(await rawRead(ids.adminC), false, 'valid clicks leave unrelated notice unread');
  await db.query(`DELETE FROM "${schema}".authored_books WHERE id=$1`, [ids.bookA]);
  await visibleExcept([ids.adminA], 'deleted book with retained orphan history');
  await oldClick({ ...oldBook, read: true });
  await db.query(`DELETE FROM "${schema}".bulletins WHERE id=$1`, [ids.bulletinA]);
  await visibleExcept([ids.adminA, ids.bulletinNoticeA], 'deleted bulletin with retained orphan history');
  await oldClick({ ...oldBulletin, read: true });
  await db.query('UPDATE social_notifications SET read=false WHERE id=$1', [ids.adminA]);

  const a = await pool.connect(), b = await pool.connect();
  let replay;
  try {
    for (const client of [a, b]) {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path="${schema}",public`);
      await client.query("SET LOCAL lock_timeout='5s'");
    }
    const pid = (await b.query('SELECT pg_backend_pid() AS id')).rows[0].id;
    await a.query('SELECT id FROM social_notifications WHERE id=$1 FOR UPDATE', [ids.adminC]);
    replay = readBookNotification(owner, ids.adminC, false, b);
    replay.catch(() => {});
    let blocked = false;
    for (const until = Date.now() + 2000; Date.now() < until;) {
      blocked = (await db.query("SELECT wait_event_type='Lock' AS blocked FROM pg_stat_activity WHERE pid=$1", [pid])).rows[0]?.blocked;
      if (blocked) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    ok(blocked, 'independent database clients genuinely contend on the same notice');
    await readBookNotification(owner, ids.adminC, false, a);
    await a.query('COMMIT'); // Release the winner before awaiting the blocked replay.
    await replay; await b.query('COMMIT');
    eq(await rawRead(ids.adminC), true, 'concurrent reads converge');
    eq(await rawRead(ids.bulletinNoticeB), false, 'concurrent replay does not mark another notice');
    eq(await rawRead(ids.otherNotice), false, 'concurrent replay does not affect another recipient');
  } finally {
    await Promise.all([a.query('ROLLBACK'), b.query('ROLLBACK')]);
    if (replay) await replay.catch(() => {});
    for (const client of [a, b]) { await client.query('RESET search_path'); client.release(); }
  }
  for (let i = 0; i < 33; i++) await add(randomUUID(), 'book_like', ids.bookB, null);
  const first = await list(), second = await list(first.nextCursor);
  eq(first.items.length, 30, 'first page stays bounded');
  eq(new Set([...first.items, ...second.items].map(n => n.id)).size, 39, 'cursor visits every eligible notice without duplicates');
  eq(first.unreadCount, second.unreadCount, 'unread total is global, not per-page');
  ok(![...first.items, ...second.items].some(n => [ids.adminA, ids.bulletinNoticeA].includes(n.id)), 'older pages never expose orphaned publications');
  await readAllBookNotifications(owner, false, db);
  eq((await list()).unreadCount, 0, 'mark-all clears only eligible unread total');
  eq(await rawRead(ids.adminA), false, 'mark-all preserves unavailable history');
  eq(await rawRead(ids.otherNotice), false, 'mark-all preserves another recipient');
  eq((await db.query('SELECT count(*)::int AS n FROM social_notifications')).rows[0].n, 42, 'no history rows deleted by filtering or reading');
  eq(await realFingerprints(), original, 'real books, bulletins and notification rows unchanged');
} finally {
  await db.query('RESET search_path');
  await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  db.release();
  await pool.end();
}
console.log(`PASS ${checks} isolated stale book/bulletin notification checks: visibility, deletion/orphans, unread counts, validated navigation, ownership, contended reads, pagination and real-data fingerprints. Synthetic schema cleaned.`);
