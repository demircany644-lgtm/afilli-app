import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createNativeNotificationResponseHandler, nativeNotificationResponsePath } from '../lib/native-push-routing.ts';

const mobile = new URL('../', import.meta.url);
const root = new URL('../../', import.meta.url);
const web = new URL('../afilli-web/', import.meta.url);
const [social, profiles, readerInteractions, inbox, mobileScreen, webHome, mobilePush, webPush, mobileBulletin, webBulletin, webHandoff, pushBuilder, nativePushRouting, nativeRoot] = await Promise.all([
  readFile(new URL('api-server/src/lib/social.ts', root), 'utf8'),
  readFile(new URL('api-server/src/routes/profiles.ts', root), 'utf8'),
  readFile(new URL('api-server/src/lib/reader-interactions.ts', root), 'utf8'),
  readFile(new URL('api-server/src/lib/book-notifications.ts', root), 'utf8'),
  readFile(new URL('app/(tabs)/saved.tsx', mobile), 'utf8'),
  readFile(new URL('src/pages/home.tsx', web), 'utf8'),
  readFile(new URL('components/PushNotificationsControl.tsx', mobile), 'utf8'),
  readFile(new URL('src/components/push-notifications.tsx', web), 'utf8'),
  readFile(new URL('components/bulletins/BulletinCard.tsx', mobile), 'utf8'),
  readFile(new URL('src/pages/bulletins.tsx', web), 'utf8'),
  readFile(new URL('src/pages/web-handoff.tsx', web), 'utf8'),
  readFile(new URL('api-server/src/lib/push-notifications.ts', root), 'utf8'),
  readFile(new URL('lib/native-push-routing.ts', mobile), 'utf8'),
  readFile(new URL('app/_layout.tsx', mobile), 'utf8'),
]);

test('follow and chapter-like events have idempotent server producers and inbox eligibility', () => {
  assert.match(social, /'comment_reply', 'follow'/);
  assert.match(profiles, /socialNotify\(client, id, actor\.id, 'follow', `follow:\$\{actor\.id\}:\$\{randomUUID\(\)\}`\)/);
  assert.match(readerInteractions, /ON CONFLICT DO NOTHING RETURNING user_id/);
  assert.match(readerInteractions, /chapter_like:\$\{book\}:\$\{chapter\}:\$\{actor\}/);
  assert.match(inbox, /n\.kind='follow'[\s\S]*n\.event_key LIKE 'follow:'/);
  assert.match(inbox, /n\.kind='book_like' AND n\.chapter_id IS NOT NULL/);
  assert.match(inbox, /json_build_object\('id',u\.id,'nickname',u\.nickname,'avatar',u\.avatar\)/);
  assert.match(inbox, /n\.kind='message'[\s\S]*direct_message_blocks/);
});

test('mobile and web show actor photos and use the same unread-count endpoint', () => {
  assert.match(mobileScreen, /follow: \{ icon: 'user-plus'/);
  assert.match(mobileScreen, /<Avatar person=\{n\.actor\}/);
  assert.match(webHome, /useGetBookNotifications/);
  assert.match(webHome, /bookNotifs\.data\?\.unreadCount/);
  assert.match(webHome, /<Avatar name=\{item\.actor\?\.nickname/);
  assert.match(webHome, /notification\.kind === 'follow'[\s\S]*\/profil\//);
  assert.match(webHome, /\/oku\/\$\{bookId\}\/\$\{encodeURIComponent\(notification\.chapterId\)\}/);
  assert.match(webPush, /Bu tarayıcı push bildirimlerini desteklemiyor/);
  assert.match(mobilePush, /Uzaktan bildirimler Expo Go önizlemesinde kullanılamaz/);
  assert.match(mobileScreen, /message: \{ icon: 'message-circle', label: 'Yeni özel mesaj' \}/);
  assert.match(webHome, /notification\.kind === 'message'/);
});

test('book promotion decisions open the exact promotion status on web and in the mobile web handoff', () => {
  assert.match(inbox, /n\.kind='book_promotion'[\s\S]*book-promotion-payment:/);
  assert.match(pushBuilder, /row\.kind === 'book_promotion' && validId\(row\.bookId\)[\s\S]*mobileTarget = `\/web-purchase\?kind=book_promotion&bookId=\$\{bookId\}`/);
  assert.match(pushBuilder, /mobilePath: `\/\(tabs\)\/saved\?pushNotificationId=\$\{notificationId\}&pushTarget=\$\{encodeURIComponent\(mobileTarget\)\}`/);
  assert.match(nativePushRouting, /web-purchase\\\?kind=book_promotion&bookId=/);
  assert.match(nativeRoot, /currentRouter\.current\.navigate\(path as never\)/);
  assert.match(mobileScreen, /book_promotion: \{ icon: 'award', label: 'Kitap tanıtımı kararı' \}/);
  assert.match(webHome, /notification\.kind === 'book_promotion'[\s\S]*\/yazar\/kitap\/\$\{encodeURIComponent\(notification\.bookId\)\}\?purchase=promotion/);
  assert.match(webHandoff, /kind === 'book_promotion'[\s\S]*bookId[\s\S]*purchase=promotion/);
  assert.match(webHandoff, /nativeBridge\.postMessage\('afilli:retry-web-handoff'\)/);
  assert.ok(webHome.includes("|| /^\\/yazar\\/kitap\\/[A-Za-z0-9_-]{1,128}$/.test(url.pathname)"));
});

test('cold-start promotion taps restore the exact book target from the initial notification response', () => {
  const bookId = '2f9a58de-37e0-4b74-85a4-aad91e122492';
  const notificationId = 'promotion-notification-cold-start';
  const target = `/web-purchase?kind=book_promotion&bookId=${bookId}`;
  const path = `/(tabs)/saved?pushNotificationId=${notificationId}&pushTarget=${encodeURIComponent(target)}`;
  const response = {
    notification: {
      request: {
        content: { data: { notificationId, mobilePath: path } },
      },
    },
  };

  assert.equal(nativeNotificationResponsePath(response), path);
  assert.equal(new URLSearchParams(path.split('?')[1]).get('pushNotificationId'), notificationId);
  const pushTarget = new URLSearchParams(path.split('?')[1]).get('pushTarget');
  assert.equal(pushTarget, target);
  assert.equal(new URLSearchParams(pushTarget.split('?')[1]).get('bookId'), bookId,
    'the cold-start destination retains the promoted book ID');
  assert.equal(nativeNotificationResponsePath(null), null);
  assert.equal(nativeNotificationResponsePath({
    notification: { request: { content: { data: { mobilePath: '//unexpected.example/book' } } } },
  }), null, 'an invalid initial notification response does not fall back to another book');

  assert.match(nativeRoot, /getLastNotificationResponseAsync\(\)\.then\(\(response\) => \{\s*if \(response\) handleResponse\(response\);/);
  assert.match(nativeRoot, /notificationResponseHandler\(response\)/);
  assert.match(nativeRoot, /currentRouter\.current\.navigate\(path as never\)/);
  assert.match(nativeRoot, /clearLastNotificationResponseAsync\(\)/);
  assert.match(pushBuilder, /mobileTarget = `\/web-purchase\?kind=book_promotion&bookId=\$\{bookId\}`/);
});

test('Okey VIP reminder taps open the native Okey lobby once', () => {
  const response = {
    actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
    notification: {
      request: {
        identifier: 'okey-vip-reminder-request',
        content: { data: { notificationId: 'okey-vip-reminder-event', sourceType: 'okey_vip_expiry', mobilePath: '/okey' } },
      },
    },
  };
  const routes = [];
  const handleResponse = createNativeNotificationResponseHandler((path) => routes.push(path));

  assert.equal(nativeNotificationResponsePath(response), '/okey');
  assert.equal(handleResponse(response), true);
  assert.deepEqual(routes, ['/okey']);
  assert.equal(handleResponse(response), false, 'a repeated tap response does not navigate twice');
  assert.match(nativeRoot, /currentRouter\.current\.navigate\(path as never\)/);
});

test('attached bulletin books render their published cover and keep the book link', () => {
  assert.match(mobileBulletin, /useCoverUri\(post\.book\?\.coverUrl \?\? post\.book\?\.cover, null, 'published'\)/);
  assert.match(mobileBulletin, /<WriterCover uri=\{bookCoverUri\}/);
  assert.match(mobileBulletin, /pathname: '\/authored-book\/\[id\]'/);
  assert.match(webBulletin, /Cover title=\{b\.book\.title\} author=\{b\.book\.author\.nickname\} url=\{b\.book\.coverUrl \?\? b\.book\.cover\}/);
  assert.match(webBulletin, /href=\{`\/kitap\/\$\{b\.book\.id\}`\}/);
});
