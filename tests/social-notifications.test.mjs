import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const mobile = new URL('../', import.meta.url);
const root = new URL('../../', import.meta.url);
const web = new URL('../../afilli-web/', import.meta.url);
const [social, profiles, readerInteractions, inbox, mobileScreen, webHome, mobilePush, webPush, mobileBulletin, webBulletin] = await Promise.all([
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
]);

test('follow and chapter-like events have idempotent server producers and inbox eligibility', () => {
  assert.match(social, /'comment_reply', 'follow'/);
  assert.match(profiles, /socialNotify\(client, id, actor\.id, 'follow', `follow:\$\{actor\.id\}:\$\{randomUUID\(\)\}`\)/);
  assert.match(readerInteractions, /ON CONFLICT DO NOTHING RETURNING user_id/);
  assert.match(readerInteractions, /chapter_like:\$\{book\}:\$\{chapter\}:\$\{actor\}/);
  assert.match(inbox, /n\.kind='follow'[\s\S]*n\.event_key LIKE 'follow:'/);
  assert.match(inbox, /n\.kind='book_like' AND n\.chapter_id IS NOT NULL/);
  assert.match(inbox, /json_build_object\('id',u\.id,'nickname',u\.nickname,'avatar',u\.avatar\)/);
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
});

test('book promotion decisions open the exact promotion status on web and in the mobile web handoff', () => {
  assert.match(inbox, /n\.kind='book_promotion'[\s\S]*book-promotion-payment:/);
  assert.match(mobileScreen, /book_promotion[\s\S]*readBookNotification\(n\.id[\s\S]*pathname: '\/web-purchase'[\s\S]*kind: 'book_promotion', bookId: n\.bookId/);
  assert.match(webHome, /notification\.kind === 'book_promotion'[\s\S]*\/yazar\/kitap\/\$\{encodeURIComponent\(notification\.bookId\)\}\?purchase=promotion/);
  assert.ok(webHome.includes("|| /^\\/yazar\\/kitap\\/[A-Za-z0-9_-]{1,128}$/.test(url.pathname)"));
});

test('attached bulletin books render their published cover and keep the book link', () => {
  assert.match(mobileBulletin, /useCoverUri\(post\.book\?\.coverUrl \?\? post\.book\?\.cover, null, 'published'\)/);
  assert.match(mobileBulletin, /<WriterCover uri=\{bookCoverUri\}/);
  assert.match(mobileBulletin, /pathname: '\/authored-book\/\[id\]'/);
  assert.match(webBulletin, /Cover title=\{b\.book\.title\} author=\{b\.book\.author\.nickname\} url=\{b\.book\.coverUrl \?\? b\.book\.cover\}/);
  assert.match(webBulletin, /href=\{`\/kitap\/\$\{b\.book\.id\}`\}/);
});
