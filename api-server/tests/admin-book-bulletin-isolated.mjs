import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pool } from '@workspace/db';
import { CreateBulletinBody } from '@workspace/api-zod';
import { notifyAdminPublication } from '../src/lib/admin-publication-notifications.ts';
import { publishWriter } from '../src/lib/writer-service.ts';
import { bookNotifications, readBookNotification } from '../src/lib/book-notifications.ts';
import { openPublicationNotification } from '../../lib/publication-notification-navigation.ts';
import { assertDevelopmentDatabaseTarget } from '../tools/development-db-guard.ts';

assertDevelopmentDatabaseTarget('Isolated administrator book/bulletin notification checks');
const schema = `adminnotices_${randomUUID().replaceAll('-', '')}`;
assert.match(schema, /^adminnotices_[a-f0-9]{32}$/);
const db = await pool.connect();
const connections = [db];
let created = false, checks = 0, contentions = 0;
const eq = (a, b, label) => { assert.deepEqual(a, b, label); checks++; };
const ok = (v, label) => { assert.ok(v, label); checks++; };
const roles = ['superadmin', 'admin', 'management', 'operator', 'vip', 'master', 'user'];
const uid = role => `synthetic-${role}`;
const root = uid('superadmin'), reader = 'synthetic-reader';
const ids = Object.fromEntries(['bulletin', 'second', 'rollback'].map(k => [k, randomUUID()]));
const recipients = [...roles.filter(r => r !== 'superadmin').map(uid), reader, 'synthetic-legacy'];
const tx = async (client, fn) => {
  await client.query('BEGIN');
  try { const result = await fn(); await client.query('COMMIT'); return result; }
  catch (error) { await client.query('ROLLBACK'); throw error; }
};
const eventCount = async (kind, id) => Number((await db.query(
  'SELECT count(*)::int AS n FROM social_notifications WHERE event_key=$1',
  [`admin-publication:${kind}:${id}`])).rows[0].n);
const snapshot = async () => {
  const result = {};
  for (const name of ['social_notifications', 'authored_books', 'bulletins', 'afilli_auth_accounts',
    'community_users', 'community_chat_rooms', 'community_chat_messages', 'admin_audit']) {
    result[name] = (await db.query(`SELECT count(*)::int AS n,
      coalesce(sum(hashtextextended(to_jsonb(t)::text,0)::numeric),0)::text AS fingerprint
      FROM public.${name} t`)).rows[0];
  }
  return result;
};
const connectIsolated = async () => {
  const client = await pool.connect();
  connections.push(client);
  await client.query(`SET search_path TO "${schema}",pg_catalog`);
  eq((await client.query('SELECT current_schema() AS name')).rows[0].name, schema, 'connection uses only synthetic tables');
  return client;
};
const addPerson = async (id, role = 'user', disabled = false, account = true) => {
  await db.query('INSERT INTO community_users(id,nickname) VALUES($1,$1)', [id]);
  if (account) await db.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified,disabled)
    VALUES($1,$2,'synthetic-not-a-login-password',$3,true,$4)`, [id, `${id}@example.invalid`, role, disabled]);
};
const bulletin = async (id, author = root) => db.query(
  'INSERT INTO bulletins(id,author_id,client_id,body,photo_ids) VALUES($1,$2,$3,$4,$5)',
  [id, author, randomUUID(), 'İzole sentetik duyuru', []]);
const makeBook = async (author = root, extra = {}) => {
  const id = randomUUID();
  const document = { title: `Sentetik kitap ${id.slice(0, 8)}`, description: 'İzole test',
    genres: ['Aşk Romanı'], ageRating: 'all', language: 'Türkçe', completion: 'ongoing',
    cover: 'preset:paper', chapters: [{ id: randomUUID(), title: 'İlk bölüm',
      html: '<p>Yalnızca sentetik test içeriği.</p>', status: 'draft' }] };
  await db.query(`INSERT INTO authored_books(id,author_id,local_id,title,body,cover,writer_data,publication,
    moderation_hidden,admin_removed_at,removal_scheduled_at)
    VALUES($1,$2,$3,$4,'Sentetik metin','preset:paper',$5,'draft',$6,$7,$8)`,
  [id, author, randomUUID(), document.title, document, !!extra.hidden, extra.removed ? new Date() : null,
    extra.expired ? new Date(Date.now() - 60000) : null]);
  return id;
};
const publish = async (id, author = root, action = 'publish') => {
  const row = (await db.query('SELECT writer_revision,writer_data FROM authored_books WHERE id=$1', [id])).rows[0];
  const revision = row.writer_revision;
  if (action === 'publish') {
    const previous = await db.query(`SELECT id FROM writer_book_reviews WHERE book_id=$1 AND status='approved'
      ORDER BY requested_at DESC LIMIT 1`, [id]);
    if (previous.rowCount) await db.query(`UPDATE writer_book_reviews SET revision=$2,document=$3
      WHERE id=$1`, [previous.rows[0].id, revision, row.writer_data]);
    else await db.query(`INSERT INTO writer_book_reviews(
      book_id,owner_id,revision,document,status,copyright_accepted_at,reviewer_id,reviewed_at
    ) VALUES($1,$2,$3,$4,'approved',now(),$2,now())`, [id, author, revision, row.writer_data]);
  }
  return publishWriter(db, id, author, { action, expectedRevision: revision });
};
let before;
try {
  before = await snapshot();
  await db.query(`CREATE SCHEMA "${schema}"`);
  created = true;
  await db.query(`SET search_path TO "${schema}",pg_catalog`);
  // Copy structure only, never real rows. Shared-inbox structural dependencies
  // stay empty; no publishing or routing cases for other content are exercised.
  const tables = ['community_users', 'afilli_auth_accounts', 'social_notifications', 'authored_books', 'bulletins',
    'writer_book_reviews', 'writer_book_series', 'writer_book_series_books',
    'writer_media_refs', 'notified_book_chapters', 'book_subscriptions', 'writer_comments', 'writer_comment_nodes',
    'premium_applications', 'premium_memberships', 'videos'];
  for (const table of tables) {
    assert.match(table, /^[a-z_]+$/);
    await db.query(`CREATE TABLE "${schema}"."${table}" (LIKE public."${table}" INCLUDING ALL)`);
    eq((await db.query(`SELECT count(*)::int AS n FROM "${table}"`)).rows[0].n, 0, `${table}: no real data copied`);
  }
  const sequences = await db.query(`SELECT column_name FROM information_schema.columns
    WHERE table_schema=$1 AND (column_default LIKE '%nextval%' OR is_identity='YES')`, [schema]);
  eq(sequences.rowCount, 0, 'fixtures cannot advance a shared public sequence');
  const paths = (await db.query('SELECT current_schemas(false)::text[] AS names')).rows[0].names;
  eq(paths, [schema, 'pg_catalog'], 'no public search-path fallback can write real tables');

  for (const role of roles) await addPerson(uid(role), role);
  await addPerson(reader);
  await addPerson('synthetic-legacy', 'user', false, false);
  await addPerson('synthetic-disabled', 'user', true);
  await addPerson('synthetic-disabled-superadmin', 'superadmin', true);
  await bulletin(ids.bulletin);

  for (const role of roles.filter(r => r !== 'superadmin')) {
    const id = randomUUID();
    await bulletin(id, uid(role));
    eq(await tx(db, () => notifyAdminPublication(db, uid(role), 'bulletin', id)), 0,
      `${role}: personal bulletin cannot create an administrator announcement`);
    eq(await eventCount('bulletin', id), 0, `${role}: no global notification inserted`);
    eq((await db.query('SELECT author_id FROM bulletins WHERE id=$1', [id])).rows[0].author_id, uid(role),
      `${role}: personal bulletin is preserved`);
  }
  eq(await tx(db, () => notifyAdminPublication(db, 'synthetic-disabled-superadmin', 'bulletin', ids.bulletin)), 0,
    'disabled Superadmin cannot broadcast');
  eq(await tx(db, () => notifyAdminPublication(db, 'synthetic-legacy', 'bulletin', ids.bulletin)), 0,
    'an account without a privileged role cannot broadcast');
  const forged = CreateBulletinBody.parse({ clientId: randomUUID(), body: 'Sentetik', photoIds: [],
    actorId: root, authorId: root, role: 'superadmin', kind: 'admin_publication' });
  for (const field of ['actorId', 'authorId', 'role', 'kind'])
    eq(forged[field], undefined, `client-supplied ${field} cannot confer publication authority`);
  const route = await readFile(new URL('../src/routes/bulletins.ts', import.meta.url), 'utf8');
  ok(/const person = await requirePerson\(req\)/.test(route)
    && /notifyAdminPublication\(client, person\.id, 'bulletin', id\)/.test(route),
  'route derives the notification actor from authenticated identity');
  ok(/pg_advisory_xact_lock[\s\S]*WHERE author_id=\$1 AND client_id=\$2[\s\S]*if \(previous\.rows\[0\]\) return[\s\S]*INSERT INTO bulletins/.test(route),
    'existing bulletin retries are locked and resolved before creation');
  const paragraphShareStart = route.indexOf("router.post('/bulletins/share-paragraph'");
  const paragraphShareEnd = route.indexOf("router.get('/bulletins/:id/paragraph-card.svg'", paragraphShareStart);
  const paragraphShareRoute = route.slice(paragraphShareStart, paragraphShareEnd);
  const paragraphLock = paragraphShareRoute.indexOf('pg_advisory_xact_lock');
  const paragraphLookup = paragraphShareRoute.indexOf('SELECT id FROM bulletins WHERE');
  const paragraphDuplicateReturn = paragraphShareRoute.indexOf('if (previous.rows[0]) return { id: previous.rows[0].id, alreadyShared: true };');
  const paragraphInsert = paragraphShareRoute.indexOf('INSERT INTO bulletins');
  ok(paragraphShareStart >= 0 && paragraphShareEnd > paragraphShareStart
    && paragraphLock >= 0 && paragraphLock < paragraphLookup
    && paragraphLookup < paragraphDuplicateReturn && paragraphDuplicateReturn < paragraphInsert,
  'paragraph-share retries stay idempotent through the transaction lock and pre-insert lookup');
  const communitySchema = await readFile(new URL('../../db/src/schema/community.ts', import.meta.url), 'utf8');
  ok(/index\('bulletins_paragraph_share_lookup'\)/.test(communitySchema)
    && !/uniqueIndex\('bulletins_paragraph_share_unique'\)/.test(communitySchema),
  'paragraph-share lookups do not add a publish-time unique-index validation');
  const writerRoute = await readFile(new URL('../src/routes/writer.ts', import.meta.url), 'utf8');
  ok(/const owner = await requirePerson\(req\)[\s\S]*publishWriter\(db, id, owner\.id, input\)/.test(writerRoute),
    'book route uses authenticated ownership, not a client-supplied publisher');

  const second = await connectIsolated();
  await db.query('BEGIN'); await second.query('BEGIN');
  const first = await notifyAdminPublication(db, root, 'bulletin', ids.bulletin);
  const pid = (await second.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  await second.query("SET LOCAL lock_timeout='8s'");
  const pending = notifyAdminPublication(second, root, 'bulletin', ids.bulletin);
  const expires = Date.now() + 3000;
  let waiting = false;
  while (Date.now() < expires) {
    waiting = (await db.query('SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1', [pid])).rows[0]?.wait_event_type === 'Lock';
    if (waiting) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  ok(waiting, 'second fan-out really waits on an uncommitted duplicate, not merely Promise.all');
  contentions++;
  await db.query('COMMIT');
  eq(await pending, 0, 'concurrent retry inserts no duplicates');
  await second.query('COMMIT');
  eq(first, recipients.length, 'Superadmin reaches every active synthetic recipient exactly once');
  for (let i = 0; i < 3; i++)
    eq(await tx(db, () => notifyAdminPublication(db, root, 'bulletin', ids.bulletin)), 0, `replay ${i}: no duplicate`);
  const notices = (await db.query('SELECT * FROM social_notifications WHERE bulletin_id=$1', [ids.bulletin])).rows;
  eq(notices.map(n => n.recipient_id).sort(), [...recipients].sort(), 'disabled users and author excluded; legacy reader retained');
  eq(new Set(notices.map(n => n.recipient_id)).size, notices.length, 'at most one notice per recipient/publication');
  ok(notices.every(n => n.actor_id === root && n.book_id === null && n.event_key === `admin-publication:bulletin:${ids.bulletin}`),
    'bulletin notifications have the exact original source and verified actor');
  await db.query("UPDATE afilli_auth_accounts SET role='admin' WHERE user_id=$1", [root]);
  await bulletin(ids.second);
  eq(await tx(db, () => notifyAdminPublication(db, root, 'bulletin', ids.second)), 0, 'role revocation blocks later broadcasts');
  await db.query("UPDATE afilli_auth_accounts SET role='superadmin' WHERE user_id=$1", [root]);
  await db.query('BEGIN');
  await bulletin(ids.rollback);
  await notifyAdminPublication(db, root, 'bulletin', ids.rollback);
  await db.query('ROLLBACK');
  eq(await eventCount('bulletin', ids.rollback), 0, 'rollback removes the announcement fan-out');
  eq((await db.query('SELECT id FROM bulletins WHERE id=$1', [ids.rollback])).rowCount, 0, 'rollback also removes publication');

  // Never COMMIT a writer test: its existing recommendation NOTIFY must also
  // roll back, so neither real inboxes nor live UI subscribers receive a test.
  await db.query('BEGIN');
  const bookA = await makeBook(), bookB = await makeBook();
  await publish(bookA);
  eq(await eventCount('book', bookA), recipients.length, 'first public release creates one notice per recipient');
  await assert.rejects(() => publishWriter(db, bookA, root, { action: 'publish', expectedRevision: 0 }),
    error => error.status === 409); checks++;
  eq(await eventCount('book', bookA), recipients.length, 'a stale publication request cannot resend a broadcast');
  const firstAt = (await db.query('SELECT publication_first_at FROM authored_books WHERE id=$1', [bookA])).rows[0].publication_first_at;
  ok(firstAt instanceof Date, 'first publication date is durably recorded');
  await publish(bookA);
  eq(await eventCount('book', bookA), recipients.length, 'publishing edits does not resend a first-publication notice');
  await publish(bookA, root, 'unpublish');
  await addPerson('synthetic-newcomer');
  await publish(bookA);
  eq(await eventCount('book', bookA), recipients.length, 'republishing is not a new first release for late joiners');
  eq((await db.query('SELECT publication_first_at FROM authored_books WHERE id=$1', [bookA])).rows[0].publication_first_at, firstAt,
    'republishing preserves the original first-publication date');
  await publish(bookB);
  eq(await eventCount('book', bookB), recipients.length + 1, 'the same Superadmin second book has its own first-release notice');
  for (const role of roles.filter(r => r !== 'superadmin')) {
    const book = await makeBook(uid(role));
    await publish(book, uid(role));
    eq(await eventCount('book', book), 0, `${role}: book publication cannot impersonate an administrator broadcast`);
  }
  await db.query('UPDATE afilli_auth_accounts SET disabled=true WHERE user_id=$1', [root]);
  const inactiveBook = await makeBook();
  await publish(inactiveBook);
  eq(await eventCount('book', inactiveBook), 0, 'book broadcaster independently rejects an inactive Superadmin');
  await db.query('UPDATE afilli_auth_accounts SET disabled=false WHERE user_id=$1', [root]);
  for (const flags of [{ hidden: true }, { removed: true }, { expired: true }]) {
    const book = await makeBook(root, flags);
    await publish(book);
    eq(await eventCount('book', book), 0, 'a non-public first release cannot broadcast');
  }
  const historical = await makeBook();
  await db.query("UPDATE authored_books SET publication_first_at=now()-interval '30 days' WHERE id=$1", [historical]);
  await publish(historical);
  eq(await eventCount('book', historical), 0, 'historical publication survives a draft state without a fresh announcement');

  await db.query('UPDATE bulletins SET book_id=$2 WHERE id=$1', [ids.bulletin, bookB]);
  const inbox = await bookNotifications(reader, undefined, false, db);
  eq(inbox.items.length, 3, 'inbox includes only this reader original bulletin and two book announcements');
  eq(inbox.unreadCount, 3, 'unread count agrees with eligible synthetic announcements');
  for (const id of [ids.bulletin, bookA, bookB]) {
    const n = inbox.items.find(n => n.bulletinId === id || n.bookId === id);
    ok(n, 'each actual publication has its own inbox notification');
    const routes = [], reads = [];
    const opened = await openPublicationNotification(n, {
      isCurrentOwner: () => true,
      markRead: async noticeId => { reads.push(noticeId); await readBookNotification(reader, noticeId, false, db); },
      refresh: () => {},
      navigate: target => routes.push(target),
    });
    eq(opened, 'opened', 'real isolated read validation permits the source');
    eq(reads, [n.id], 'only the clicked notification is read');
    eq(routes, [{ pathname: id === ids.bulletin ? '/bulletin/[id]' : '/authored-book/[id]', params: { id } }],
      'navigation uses the original ID, not another book or attached-book substitute');
  }
  eq((await bookNotifications(reader, undefined, false, db)).unreadCount, 0, 'reading does not leave a duplicate red-dot notice');
  eq(await notifyAdminPublication(db, root, 'bulletin', ids.bulletin), 1, 'only the newly joined recipient receives a first delivery');
  eq((await bookNotifications(reader, undefined, false, db)).unreadCount, 0, 'replay does not reset an existing reader read state');
  const n = inbox.items.find(n => n.bookId === bookA);
  await assert.rejects(() => readBookNotification(uid('operator'), n.id, false, db),
    error => error.status === 404); checks++;
  eq((await db.query('SELECT read FROM social_notifications WHERE id=$1', [n.id])).rows[0].read, true,
    'another account cannot read or change this notification');
  for (const [notice, column, replacement, original] of [
    [n, 'book_id', bookB, bookA],
    [inbox.items.find(n => n.bulletinId === ids.bulletin), 'bulletin_id', ids.second, ids.bulletin],
  ]) {
    assert.ok(['book_id', 'bulletin_id'].includes(column));
    await db.query(`UPDATE social_notifications SET ${column}=$2 WHERE id=$1`, [notice.id, replacement]);
    const routes = [], reads = [];
    await assert.rejects(() => openPublicationNotification({ ...notice, read: true }, {
      isCurrentOwner: () => true,
      markRead: async id => { reads.push(id); await readBookNotification(reader, id, false, db); },
      refresh: () => {},
      navigate: target => routes.push(target),
    }), error => error.status === 404); checks++;
    eq(routes, [], 'a retargeted row cannot silently open a different publication');
    eq(reads, [notice.id], 'retarget validation uses only the original clicked notice');
    eq((await db.query('SELECT read FROM social_notifications WHERE id=$1', [notice.id])).rows[0].read, true,
      'failed validation preserves existing read history');
    await db.query(`UPDATE social_notifications SET ${column}=$2 WHERE id=$1`, [notice.id, original]);
  }
  for (const invalid of [{ ...n, bookId: null }, { ...n, bulletinId: ids.bulletin }]) {
    const routes = [], reads = [];
    let refreshes = 0;
    eq(await openPublicationNotification(invalid, {
      isCurrentOwner: () => true,
      markRead: async id => { reads.push(id); },
      refresh: () => { refreshes++; },
      navigate: target => routes.push(target),
    }), 'invalid', 'missing or ambiguous references are rejected');
    eq(reads, [], 'invalid cached references never mark a different notification');
    eq(routes, [], 'invalid references never pick a fallback publication');
    eq(refreshes, 1, 'invalid references refresh only the current account inbox');
  }
  let current = true, refreshed = 0;
  const switchedRoutes = [], switchedReads = [];
  eq(await openPublicationNotification(n, {
    isCurrentOwner: () => current,
    markRead: async id => { switchedReads.push(id); await readBookNotification(reader, id, false, db); current = false; },
    refresh: () => { refreshed++; },
    navigate: target => switchedRoutes.push(target),
  }), 'owner-changed', 'an account switch after asynchronous validation stops navigation');
  eq(switchedRoutes, [], 'a late response cannot open content in another account');
  eq(switchedReads, [n.id], 'only the original account notice was validated');
  eq(refreshed, 0, 'a late response cannot refresh another account inbox');
  await db.query('UPDATE authored_books SET moderation_hidden=true WHERE id=$1', [bookA]);
  const pathsAfterHide = [];
  await assert.rejects(() => openPublicationNotification({ ...n, read: true }, {
    isCurrentOwner: () => true,
    markRead: id => readBookNotification(reader, id, false, db),
    refresh: () => {},
    navigate: target => pathsAfterHide.push(target),
  }), error => error.status === 404); checks++;
  eq(pathsAfterHide, [], 'even a cached already-read notification cannot open a hidden or substitute book');
  const raw = (await db.query('SELECT id,read FROM social_notifications WHERE id=$1', [n.id])).rows[0];
  eq(raw, { id: n.id, read: true }, 'visibility filtering preserves existing notification history');
  await db.query('ROLLBACK');
  eq(await eventCount('book', bookA), 0, 'all writer-test changes and queued recommendation signals were rolled back');
  eq(await snapshot(), before, 'real notifications, books, bulletins, users, chat records and administrator history are unchanged');
  console.log(`PASS: ${checks} isolated book/bulletin checks; ${contentions} proven database contention; no shared API publishing requests or real-user fan-out.`);
} finally {
  for (const client of connections) await client.query('ROLLBACK').catch(() => {});
  await db.query('SET search_path TO public');
  if (created) await db.query(`DROP SCHEMA "${schema}" CASCADE`);
  for (const client of connections) client.release();
  await pool.end();
}
