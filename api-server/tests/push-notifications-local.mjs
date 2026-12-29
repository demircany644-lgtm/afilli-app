import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { buildDirectMessagePushNotification, buildSocialPushNotification, sendExpo } from '../src/lib/push-notifications.ts';
import { resolveExpoProjectId, safeNativePushPath } from '../../lib/native-push-routing.ts';
import { deviceProofMatches, isAllowedWebPushEndpoint } from '../src/lib/push-notification-security.ts';

const bookId = randomUUID();
const chapterId = randomUUID();
const commentId = randomUUID();
const videoId = randomUUID();
const bulletinId = randomUUID();
const notificationId = randomUUID();
const privateText = 'PRIVATE_COMMENT_TEXT_MUST_NOT_APPEAR';
const buildEvent = (kind, overrides = {}) => buildSocialPushNotification({
  id: randomUUID(),
  recipientId: 'reader',
  actorId: 'writer_9',
  actorName: 'Yazar',
  kind,
  eventKey: `${kind}:${randomUUID()}`,
  threadId: null,
  bookId: null,
  videoId: null,
  bulletinId: null,
  commentId: null,
  chapterId: null,
  notificationBody: null,
  createdAt: new Date(),
  ...overrides,
});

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

const followNotice = buildEvent('follow');
assert.equal(followNotice.data.mobileTarget, '/people/writer_9');
assert.equal(followNotice.data.webTarget, '/profil/writer_9');
const broadcastNotice = buildEvent('admin_broadcast', { notificationBody: 'Kitap duyurusu — Yeni bölüm yayımlandı.' });
assert.equal(broadcastNotice.title, 'Kitap duyurusu');
assert.equal(broadcastNotice.body, 'Yeni bölüm yayımlandı.');
assert.equal(broadcastNotice.data.channelId, 'system');
const feedbackReply = buildEvent('feedback_reply', {
  notificationBody: 'Afilli ekibi şikâyetine yanıt verdi.',
});
assert.equal(feedbackReply.body, 'Afilli ekibi şikâyetine yanıt verdi.');
assert.equal(feedbackReply.data.mobileTarget, '/feedback');
assert.equal(feedbackReply.data.webTarget, '/profil/ayarlar');
assert.equal(safeNativePushPath(feedbackReply.data.mobileTarget), '/feedback');

const notificationCases = [
  ['chapter', 'Yazar, takip ettiğin kitaba yeni bölüm ekledi.'],
  ['book_published', 'Yazar, yeni bir kitap yayınladı.'],
  ['book_like', 'Yazar, kitabını beğendi.'],
  ['book_comment', 'Yazar, kitabına yorum yaptı.'],
  ['comment_reply', 'Yazar, yorumuna yanıt verdi.'],
  ['follow', 'Yazar seni takip etmeye başladı.'],
  ['video_like', 'Yazar, videonu beğendi.'],
  ['video_comment', 'Yazar, videona yorum yaptı.'],
  ['admin_publication', 'Afilli’de yeni bir yönetici paylaşımı var.'],
  ['premium_status', 'Üyelik durumunla ilgili yeni bir karar var.'],
  ['profile_product', 'Profil ürününle ilgili yeni bir durum var.'],
  ['book_promotion', 'Kitap tanıtım talebinle ilgili yeni bir karar var.'],
  ['store_order', 'Mağaza siparişinle ilgili yeni bir durum var.'],
  ['account_appeal', 'Hesap başvurunla ilgili yeni bir karar var.'],
  ['writer_badge', 'Yazar rozeti durumun güncellendi.'],
  ['wallet', 'Cüzdan hareketinle ilgili yeni bir bildirim var.', { notificationBody: 'Cüzdan bakiyesi güncellendi.' }],
];
for (const [kind, body, overrides] of notificationCases) {
  assert.equal(buildEvent(kind, overrides).body, body, `push copy for ${kind}`);
}

const bookLikeNotice = buildEvent('book_like', { bookId });
assert.equal(bookLikeNotice.data.mobileTarget, `/authored-book/${bookId}`);
assert.equal(bookLikeNotice.data.webTarget, `/kitap/${bookId}`);
const promotionPush = buildEvent('book_promotion', { bookId });
assert.equal(promotionPush.data.mobileTarget, `/web-purchase?kind=book_promotion&bookId=${bookId}`);
assert.equal(promotionPush.data.webTarget, `/yazar/kitap/${bookId}?purchase=promotion`);
assert.ok(promotionPush.data.mobilePath.startsWith('/(tabs)/saved?pushNotificationId='));
assert.equal(new URL(promotionPush.data.mobilePath, 'https://afilli.site').searchParams.get('pushTarget'), promotionPush.data.mobileTarget);
assert.equal(safeNativePushPath(promotionPush.data.mobilePath), promotionPush.data.mobilePath);
assert.equal(safeNativePushPath(promotionPush.data.mobileTarget), promotionPush.data.mobileTarget);
const videoNotice = buildEvent('video_comment', { videoId });
assert.equal(videoNotice.data.mobileTarget, `/video/${videoId}`);
assert.equal(videoNotice.data.webTarget, '/bultenler');
const bulletinNotice = buildEvent('admin_publication', { bulletinId });
assert.equal(bulletinNotice.data.mobileTarget, `/bulletin/${bulletinId}`);
assert.equal(bulletinNotice.data.webTarget, '/bultenler');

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
const optedInMessage = buildDirectMessagePushNotification({
  id: randomUUID(), threadId: randomUUID(), recipientId: 'reader', actorName: 'Yazar',
  messageBody: privateText, soundEnabled: true, createdAt: new Date(),
});
assert.equal(optedInMessage.body, `Yazar: ${privateText}`);
assert.equal(optedInMessage.data.channelId, 'messages-sound');
assert.equal(safeNativePushPath(bookNotice.data.mobilePath), bookNotice.data.mobilePath);
assert.equal(safeNativePushPath(message.data.mobilePath), message.data.mobilePath);
assert.equal(safeNativePushPath('/people/writer_9'), '/people/writer_9');
assert.equal(safeNativePushPath('https://evil.example/steal'), null);
assert.equal(safeNativePushPath('//evil.example/steal'), null);
assert.equal(safeNativePushPath('/untrusted/path'), null);
assert.equal(resolveExpoProjectId('configured-id', 'server-id'), 'configured-id');
assert.equal(resolveExpoProjectId(null, 'server-id'), 'server-id');
assert.equal(resolveExpoProjectId(null, null), null);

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

const expoDelivery = {
  id: randomUUID(),
  attempts: 1,
  platform: 'expo',
  endpoint: null,
  p256dhKey: null,
  authKey: null,
  expoPushToken: `ExpoPushToken[${randomUUID()}]`,
  title: 'Afilli',
  body: 'Yeni takip',
  data: { mobilePath: '/people/writer_9' },
  expiresAt: new Date(Date.now() + 60_000),
  recipientId: 'reader',
};
const originalFetch = globalThis.fetch;
let expoRequest;
try {
  globalThis.fetch = async (url, init) => {
    expoRequest = { url: String(url), init, body: JSON.parse(String(init?.body)) };
    return new Response(JSON.stringify({ data: { status: 'ok' } }), { status: 200 });
  };
  await sendExpo(expoDelivery);
} finally {
  globalThis.fetch = originalFetch;
}
assert.equal(expoRequest.url, 'https://exp.host/--/api/v2/push/send');
assert.equal(expoRequest.body.to, expoDelivery.expoPushToken);
assert.equal(expoRequest.body.channelId, 'system');
assert.equal(expoRequest.body.data.mobilePath, '/people/writer_9');
assert.ok(expoRequest.body.ttl >= 60);
try {
  globalThis.fetch = async () => new Response(JSON.stringify({
    data: { status: 'error', details: { error: 'DeviceNotRegistered' } },
  }), { status: 200 });
  await assert.rejects(sendExpo(expoDelivery), error => error.statusCode === 410);
} finally {
  globalThis.fetch = originalFetch;
}

const workerSource = await readFile(new URL('../../afilli-web/public/sw.js', import.meta.url), 'utf8');
const appLayout = await readFile(new URL('../../app/_layout.tsx', import.meta.url), 'utf8');
const appConfig = JSON.parse(await readFile(new URL('../../app.json', import.meta.url), 'utf8'));
const nativePush = await readFile(new URL('../../lib/push-notifications.ts', import.meta.url), 'utf8');
const authContext = await readFile(new URL('../../context/AuthContext.tsx', import.meta.url), 'utf8');
const pushRoute = await readFile(new URL('../src/routes/push-notifications.ts', import.meta.url), 'utf8');
const webProfile = await readFile(new URL('../../afilli-web/src/pages/profile.tsx', import.meta.url), 'utf8');
const pushQueue = await readFile(new URL('../src/lib/push-notifications.ts', import.meta.url), 'utf8');
const okeyPage = await readFile(new URL('../../afilli-web/src/pages/okey.tsx', import.meta.url), 'utf8');
const nativePushRouting = await readFile(new URL('../../lib/native-push-routing.ts', import.meta.url), 'utf8');
assert.match(appLayout, /shouldShowBanner:\s*true/);
assert.match(appLayout, /shouldShowList:\s*true/);
assert.match(nativePush, /Notifications\.getPermissionsAsync\(\)/);
assert.match(nativePush, /permission\.canAskAgain/);
assert.match(nativePush, /Notifications\.getExpoPushTokenAsync/);
assert.match(appLayout, /Notifications\.addPushTokenListener/);
assert.match(nativePush, /Constants\.expoConfig\?\.extra\?\.eas\?\.projectId/);
assert.match(nativePush, /serializeNativePush/);
assert.ok(appConfig.expo.plugins.includes('expo-notifications'));
assert.ok(appConfig.expo.extra.eas.projectId);
assert.equal(resolveExpoProjectId(appConfig.expo.extra.eas.projectId, null), appConfig.expo.extra.eas.projectId,
  'the published Expo project ID works without an API-only environment variable');
assert.doesNotMatch(pushRoute, /if\s*\(!process\.env\.EXPO_PROJECT_ID\)/,
  'server registration does not block a valid client token when the public project ID is absent');
assert.match(authContext, /pauseNativePush\(owner\)/);
assert.match(authContext, /logoutAccount\(pushIdentity \?\? undefined, transport\)/);
assert.match(webProfile, /unregisterWebPushSubscription\(\{\s*bestEffort:\s*true\s*\}\)/);
assert.match(pushQueue, /statusCode === 404 \|\| statusCode === 410/);
assert.match(pushQueue, /conversation_push_mutes/);
assert.match(pushQueue, /coalesce\(p\.all_push_enabled,true\) AND coalesce\(p\.messages_enabled,true\)/);
assert.match(pushQueue, /SET revoked_at=now\(\)/);
assert.match(pushQueue, /ON CONFLICT\(event_id,subscription_id\) DO NOTHING/);
assert.match(pushQueue, /okey-vip-expiry:/);
assert.match(pushQueue, /v\.expires_at>now\(\)/);
assert.match(pushQueue, /v\.expires_at<=now\(\)\+\(\$1::int\*interval '1 day'\)/);
assert.match(pushQueue, /ON CONFLICT\(recipient_id,event_key\) DO NOTHING/);
assert.match(pushQueue, /coalesce\(p\.all_push_enabled,true\) AND coalesce\(p\.system_enabled,true\)/);
assert.match(pushQueue, /okey_vip_expiry_not_eligible/);
assert.match(pushQueue, /data->>'vipExpiresAt'/);
assert.ok(okeyPage.includes("new URLSearchParams(window.location.search).get('tab') === 'scores' ? 'scores' : 'open'"));
assert.match(okeyPage, /notice-okey-vip-expiring/);
assert.match(nativePushRouting, /'\/okey'/);
assert.equal(safeNativePushPath('/okey'), '/okey');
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
  data: { json: () => ({ title: 'Afilli', body: 'Test', silent: true, data: { url: '/kitap/example' } }) },
  waitUntil: (promise) => { pushCompletion = promise; },
});
await pushCompletion;
assert.equal(shown[0].title, 'Afilli');
assert.equal(shown[0].options.data.url, '/kitap/example');
assert.equal(shown[0].options.silent, true);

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
console.log('PASS foreground display, push event copy and routing, privacy, device proof, Web Push allowlist, and service-worker click safety.');
