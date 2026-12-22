import assert from 'node:assert/strict';
import test from 'node:test';
import {
  openPublicationNotification,
  publicationNotificationTarget,
} from '../lib/publication-notification-navigation.ts';

test('follow, chapter-like, and comment notifications target their exact destinations', () => {
  assert.deepEqual(publicationNotificationTarget({
    id: 'follow-notice', kind: 'follow', actorId: 'writer-7',
    bookId: null, bulletinId: null, videoId: null, chapterId: null, commentId: null,
  }), { pathname: '/people/[id]', params: { id: 'writer-7' } });

  assert.deepEqual(publicationNotificationTarget({
    id: 'like-notice', kind: 'book_like', actorId: 'reader-4',
    bookId: 'book-9', bulletinId: null, videoId: null, chapterId: 'chapter-2', commentId: null,
  }), { pathname: '/authored-book/[id]', params: { id: 'book-9', chapter: 'chapter-2' } });

  assert.deepEqual(publicationNotificationTarget({
    id: 'comment-notice', kind: 'comment_reply', actorId: 'writer-7',
    bookId: 'book-9', bulletinId: null, videoId: null, chapterId: 'chapter-2', commentId: 'comment-5',
  }), {
    pathname: '/authored-book/[id]',
    params: { id: 'book-9', chapter: 'chapter-2', focusComment: 'comment-5' },
  });
});

test('opening a notice marks it read and refreshes the unread count before navigation', async () => {
  const events = [];
  const result = await openPublicationNotification({
    id: 'comment-notice', kind: 'book_comment', actorId: 'reader-4',
    bookId: 'book-9', bulletinId: null, videoId: null, chapterId: 'chapter-2', commentId: 'comment-5',
  }, {
    isCurrentOwner: () => true,
    markRead: async (id) => { events.push(['read', id]); },
    refresh: () => events.push(['refresh']),
    navigate: (target) => events.push(['navigate', target]),
  });

  assert.equal(result, 'opened');
  assert.deepEqual(events, [
    ['read', 'comment-notice'],
    ['refresh'],
    ['navigate', {
      pathname: '/authored-book/[id]',
      params: { id: 'book-9', chapter: 'chapter-2', focusComment: 'comment-5' },
    }],
  ]);
});
