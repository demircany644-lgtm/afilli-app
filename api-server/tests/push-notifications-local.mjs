import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { buildDirectMessagePushNotification, buildSocialPushNotification } from '../src/lib/push-notifications.ts';
import { deviceProofMatches, isAllowedWebPushEndpoint } from '../src/lib/push-notification-security.ts';
import { safeNativePushPath } from '../../lib/native-push-routing.ts';

const bookId = randomUUID();
const chapterId = randomUUID();
const commentId = randomUUID();
const notificationId = randomUUID();
const privateText = 'PRIVATE_COMMENT_TEXT_MUST_NOT_APPEAR';
const bookNotice = buildSocialPushNotification({
  id: notificationId,
  recipientId: 'reader',
  actorId: 'writer_9',
  actorName: 'Yazar',
  kind: 'book_comment',
  eventKey: 'comment:one',
  threadId: null,
  bookId,
  videoId: null,
  bulletinId: null,
  commentId,
  chapterId,
  notificationBody: privateText,
  createdAt: new Date(),
});
assert.equal(bookNotice.data.mobileTarget, `/authored-book/${bookId}?chapter=${chapterId}&focusComment=${commentId}`);
assert.equal(bookNotice.data.webTarget, `/oku/${bookId}/${chapterId}?focusComment=${commentId}`);
assert.equal(bookNotice.data.notificationId, notificationId);
assert.ok(bookNotice.data.mobilePath.startsWith('/(tabs)/saved?pushNotificationId='));
assert.ok(bookNotice.data.webPath.startsWith('/?notifications=1&pushNotificationId='));
assert.equal(bookNotice.body.includes(privateText), false, 'push copy never includes a private comment excerpt');

const followNotice = buildSocialPushNotification({
  id: randomUUID(),
  recipientId: 'reader',
  actorId: 'writer_9',
  actorName: 'Yazar',
  kind: 'follow',
  eventKey: 'follow:writer',
  threadId: null,
  bookId: null,
  videoId: null,
  bulletinId: null,
  commentId: null,
  chapterId: null,
  notificationBody: null,
  createdAt: new Date(),
});
assert.equal(followNotice.data.mobileTarget, '/people/writer_9');
assert.equal(followNotice.data.webTarget, '/profil/writer_9');

const message = buildDirectMessagePushNotification({
  id: randomUUID(),
  threadId: randomUUID(),
  recipientId: 'reader',
  actorName: 'Yazar',
  createdAt: new Date(),
});
assert.match(message.body, /Yazar/);
assert.equal(message.body.includes(privateText), false);
assert.equal(message.data.mobilePath, `/chat/${message.data.threadId}`);
assert.equal(message.data.webPath, `/mesajlar/${message.data.threadId}`);
assert.equal(message.data.sourceType, 'direct_message');
assert.equal(safeNativePushPath(bookNotice.data.mobilePath), bookNotice.data.mobilePath);
assert.equal(safeNativePushPath(message.data.mobilePath), message.data.mobilePath);
assert.equal(safeNativePushPath('/people/writer_9'), '/people/writer_9');
assert.equal(safeNativePushPath('https://evil.example/steal'), null);
assert.equal(safeNativePushPath('//evil.example/steal'), null);
assert.equal(safeNativePushPath('/untrusted/path'), null);

const secret = `${randomUUID()}${randomUUID()}`;
const secretHash = createHash('sha256').update(secret).digest('hex');
assert.equal(deviceProofMatches(secretHash, secret), true);
assert.equal(deviceProofMatches(secretHash, `${secret}x`), false);
assert.equal(deviceProofMatches('not-a-hash', secret), false);

assert.equal(isAllowedWebPushEndpoint('https://fcm.googleapis.com/fcm/send/test'), true);
assert.equal(isAllowedWebPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/test'), true);
assert.equal(isAllowedWebPushEndpoint('https://web.push.apple.com/test'), true);
assert.equal(isAllowedWebPushEndpoint('https://attacker.example/push'), false);
assert.equal(isAllowedWebPushEndpoint('http://fcm.googleapis.com/push'), false);
assert.equal(isAllowedWebPushEndpoint('https://user@fcm.googleapis.com/push'), false);
assert.equal(isAllowedWebPushEndpoint('https://fcm.googleapis.com:8443/push'), false);

const workerSource = await readFile(new URL('../../afilli-web/public/sw.js', import.meta.url), 'utf8');
const handlers = new Map();
const shown = [];
const opened = [];
const worker = {
  location: { origin: 'https://afilli.site' },
  addEventListener: (name, callback) => handlers.set(name, callback),
  registration: { showNotification: async (title, options) => shown.push({ title, options }) },
  clients: {
    matchAll: async () => [],
    openWindow: async (url) => { opened.push(url); return { focus: async () => {} }; },
  },
};
runInNewContext(workerSource, { self: worker, URL, Promise });
let pushCompletion;
handlers.get('push')({
  data: { json: () => ({ title: 'Afilli', body: 'Test', data: { url: '/kitap/example' } }) },
  waitUntil: (promise) => { pushCompletion = promise; },
});
await pushCompletion;
assert.equal(shown[0].title, 'Afilli');
assert.equal(shown[0].options.data.url, '/kitap/example');

let clickCompletion;
handlers.get('notificationclick')({
  notification: { data: { url: 'https://evil.example/steal' }, close() {} },
  waitUntil: (promise) => { clickCompletion = promise; },
});
await clickCompletion;
assert.deepEqual(opened, ['/']);
handlers.get('notificationclick')({
  notification: { data: { url: bookNotice.data.webPath }, close() {} },
  waitUntil: (promise) => { clickCompletion = promise; },
});
await clickCompletion;
assert.equal(opened[1], bookNotice.data.webPath);
console.log('PASS push routing/privacy, device proof, Web Push endpoint allowlist, native deep-link safety, and service-worker click safety.');
