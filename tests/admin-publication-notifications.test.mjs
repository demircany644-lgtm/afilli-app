import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { publicationNotificationTarget, openPublicationNotification } from '../lib/publication-notification-navigation.ts';

const root = new URL('../../', import.meta.url);
const [screen, inbox, apiSpec] = await Promise.all([
  readFile(new URL('app/(tabs)/saved.tsx', new URL('../', import.meta.url)), 'utf8'),
  readFile(new URL('api-server/src/lib/book-notifications.ts', root), 'utf8'),
  readFile(new URL('../api-spec/openapi.yaml', root), 'utf8'),
]);

test('Superadmin publication notices display in the inbox and open their published content', () => {
  assert.match(screen, /admin_publication: \{ icon: 'bell', label: 'Yeni yönetici paylaşımı' \}/);
  assert.match(screen, /openPublicationNotification\(n, \{/);
  assert.match(screen, /n\.videoId[\s\S]*\/video\/\[id\]/);
  assert.match(screen, /markRead: id => readBookNotification\(id, actorRequest\(userId\)\)/);
});

const notice = (extra = {}) => ({ id: 'notice-a', kind: 'admin_publication', bookId: 'book-a',
  actorId: 'actor-a', bulletinId: null, videoId: null, chapterId: null, commentId: null, ...extra });
const recordActions = (extra = {}) => {
  const calls = { reads: [], routes: [], refreshes: 0 };
  return { calls, actions: {
    isCurrentOwner: () => true,
    markRead: async id => { calls.reads.push(id); },
    refresh: () => { calls.refreshes++; },
    navigate: target => { calls.routes.push(target); },
    ...extra,
  } };
};
test('valid book and bulletin notices open exactly their own source', async () => {
  for (const [n, pathname, id] of [
    [notice(), '/authored-book/[id]', 'book-a'],
    [notice({ bookId: null, bulletinId: 'bulletin-b' }), '/bulletin/[id]', 'bulletin-b'],
  ]) {
    const { calls, actions } = recordActions();
    assert.equal(await openPublicationNotification(n, actions), 'opened');
    assert.deepEqual(calls.reads, ['notice-a']);
    assert.deepEqual(calls.routes, [{ pathname, params: { id } }]);
    assert.equal(calls.refreshes, 1);
  }
});
test('already-read cached notices are still revalidated on every click', async () => {
  const { calls, actions } = recordActions();
  await openPublicationNotification(notice({ read: true }), actions);
  assert.deepEqual(calls.reads, ['notice-a']);
});
test('unavailable or offline notices refresh the inbox and never navigate elsewhere', async () => {
  for (const status of [404, 403, 500]) {
    const error = Object.assign(new Error('unavailable'), { status });
    const { calls, actions } = recordActions({ markRead: async () => { throw error; } });
    await assert.rejects(() => openPublicationNotification(notice(), actions), e => e === error);
    assert.deepEqual(calls.routes, []);
    assert.equal(calls.refreshes, 1);
  }
});
test('missing and ambiguous source references never mark another notice or choose a fallback', async () => {
  for (const n of [notice({ bookId: null }), notice({ bulletinId: 'different-bulletin' })]) {
    assert.equal(publicationNotificationTarget(n), null);
    const { calls, actions } = recordActions();
    assert.equal(await openPublicationNotification(n, actions), 'invalid');
    assert.deepEqual(calls.reads, []);
    assert.deepEqual(calls.routes, []);
    assert.equal(calls.refreshes, 1);
  }
});
test('chapter and comment notices preserve the exact book and focus identifiers', () => {
  for (const kind of ['chapter', 'book_like', 'book_comment', 'comment_reply']) {
    assert.deepEqual(publicationNotificationTarget(notice({ kind, chapterId: 'chapter-c', commentId: 'comment-d' })), {
      pathname: '/authored-book/[id]', params: { id: 'book-a', chapter: 'chapter-c', focusComment: 'comment-d' },
    });
  }
});

test('follow notices open the exact follower profile', () => {
  assert.deepEqual(publicationNotificationTarget(notice({
    kind: 'follow', bookId: null, actorId: 'follower-a',
  })), { pathname: '/people/[id]', params: { id: 'follower-a' } });
});
test('account switches stop late responses from opening or refreshing another account', async () => {
  let current = true;
  const { calls, actions } = recordActions({ isCurrentOwner: () => current, markRead: async () => { current = false; } });
  assert.equal(await openPublicationNotification(notice(), actions), 'owner-changed');
  assert.deepEqual(calls.routes, []);
  assert.equal(calls.refreshes, 0);
  const blocked = recordActions({ isCurrentOwner: () => false });
  assert.equal(await openPublicationNotification(notice(), blocked.actions), 'owner-changed');
  assert.deepEqual(blocked.calls.reads, []);
});

test('only existing visible publications remain eligible and the API identifies their source', () => {
  assert.match(inbox, /n\.bulletin_id AS "bulletinId"/);
  assert.match(inbox, /n\.kind='admin_publication' AND n\.notification_body IS NOT NULL AND n\.bulletin_id IS NOT NULL/);
  assert.match(inbox, /p\.id=n\.bulletin_id AND NOT p\.moderation_hidden/);
  assert.match(inbox, /n\.kind='admin_publication' AND v\.author_id=n\.actor_id/);
  assert.match(inbox, /n\.kind='admin_publication' AND n\.actor_id=b\.author_id/);
  assert.match(apiSpec, /admin_publication/);
  assert.match(apiSpec, /bulletinId: \{ type: string, format: uuid, nullable: true \}/);
});
