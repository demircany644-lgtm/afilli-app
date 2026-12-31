import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { isFullscreenChatPath } from '../lib/fullscreen-chat.ts';
import { createNativeNotificationResponseHandler } from '../lib/native-push-routing.ts';
import { buildNativeChatHandoffUrl } from '../lib/native-chat-handoff.ts';

test('full-screen routes hide the persistent menu', () => {
  for (const path of ['/chat/123', '/chat/123/', '/chat/123///', '/chat/af-123', '/writer-chat', '/writer-chat/', '/android-web-chat', '/android-web-premium']) {
    assert.equal(isFullscreenChatPath(path), true, path);
  }
});

test('leaving chat restores the menu on all ordinary routes', () => {
  for (const path of ['/', '/messages', '/messages/', '/profile', '/write', '/library', '/saved',
    '/search', '/people/123', '/sign-in', '/chat', '/chat/', '/chatty/123', '/chats/123',
    '/writer-chat-settings', '/writer-chat/other', '/chat/123/other', '/chat/?id=123', '/chat/#123']) {
    assert.equal(isFullscreenChatPath(path), false, path);
  }
});

test('the root keeps provider order and gates the complete menu, not just its contents', () => {
  const source = readFileSync(new URL('../app/_layout.tsx', import.meta.url), 'utf8');
  assert.match(source, /isFullscreenChatPath\(pathname\)/);
  assert.match(source, /!\w+\s*\?\s*<BottomNavigation\s*\/>\s*:\s*null/);
  const auth = source.indexOf('<AuthProvider>');
  const appearance = source.indexOf('<AppearanceProvider>');
  const community = source.indexOf('<CommunityProvider>');
  const direct = source.indexOf('<DirectMessagesProvider>');
  const keyboard = source.indexOf('<KeyboardProvider>');
  assert.ok(auth > 0 && auth < appearance && appearance < community && community < direct && direct < keyboard);
});

test('the chat-specific header has only the back action and centered peer name', () => {
  const source = readFileSync(new URL('../app/chat/[id].tsx', import.meta.url), 'utf8');
  const header = source.slice(source.indexOf('<View style={[st.header'), source.indexOf('<View style={{ flex: 1, minHeight: 0 }}>{body}'));
  assert.equal((header.match(/testID="chat-back"/g) ?? []).length, 1);
  assert.match(header, /testID="chat-back"/);
  assert.match(header, /goBack\('\/messages-inbox'\)/);
  assert.match(header, /testID="chat-peer-benefits"/);
  assert.match(header, /testID="chat-peer-name"/);
  assert.match(header, /peer\.nickname/);
  assert.doesNotMatch(source, /\b(?:Avatar|StatusLine|TopBar)\b/);
  assert.match(source, /headerTitle:\s*\{[^}]*minWidth: 0,[^}]*textAlign: 'center'/);
});

test('one keyboard container retains the inverted transcript and safe-area composer', () => {
  const source = readFileSync(new URL('../app/chat/[id].tsx', import.meta.url), 'utf8');
  assert.equal((source.match(/<KeyboardAvoidingView\b/g) ?? []).length, 1);
  assert.match(source, /<KeyboardAvoidingView behavior="padding"[^>]*keyboardVerticalOffset=\{0\}/);
  assert.match(source, /testID="chat-list" inverted/);
  assert.match(source, /keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled"/);
  assert.match(source, /t\.loadOlder\(\)/);
  assert.match(source, /Platform\.OS === 'web' \? 34 : ins\.bottom/);
  assert.match(source, /<ChatComposer[^]*?onQueued=\{t\.deliver\}[^]*?bottomInset=\{bottomPad\}/);
  assert.match(source, /<PhotoMessage\b/);
  assert.match(source, /<GifMessage\b/);
  assert.match(source, /Bu mesaj silindi/);
  assert.match(source, /Bu medya süresi dolduğu için silindi/);
});

test('the composer keeps photo, GIF and durable send controls without extra emoji toolbar', () => {
  const source = readFileSync(new URL('../components/profile/ChatComposer.tsx', import.meta.url), 'utf8');
  const controls = ['chat-photo-pick', 'chat-gif', 'chat-input', 'chat-send'].map(id => source.indexOf(`testID="${id}"`));
  assert.ok(controls.every(index => index > 0));
  assert.deepEqual([...controls].sort((a, b) => a - b), controls);
  assert.doesNotMatch(source, /testID="chat-emoji/);
  assert.match(source, /paddingBottom: 10 \+ bottomInset/);
  assert.match(source, /placeholder="Mesaj yaz\.\.\."/);
  assert.ok(source.indexOf('await queuePromise.current') < source.indexOf('onQueuedRef.current(entry)'));
  assert.match(source, /input\.current\?\.focus\(\)/);
  assert.match(source, /testID="chat-reply-preview"/);
  assert.match(source, /testID="chat-photo-preview"/);
  assert.match(source, /testID="chat-gif-preview"/);
});

test('native Android and iOS chat keep the handoff in-app and route Back to its caller', () => {
  const route = readFileSync(new URL('../app/android-web-chat.tsx', import.meta.url), 'utf8');
  const home = readFileSync(new URL('../app/(tabs)/index.tsx', import.meta.url), 'utf8');
  const messages = readFileSync(new URL('../app/messages.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(home, /router\.navigate\('\/messages'\)|key: 'cht', label: 'Mesajlar'/);
  assert.match(messages, /go\('\/android-web-chat\?from=messages'\)/);
  assert.match(route, /setTimeout\(\(\) => setWelcomeVisible\(false\), 2000\)/);
  assert.match(route, /if \(Platform\.OS === 'web'\) \{\s*return <Redirect href="\/community-chat" \/>/);
  assert.match(route, /Platform\.OS === 'ios' \? \([\s\S]*?testID="button-back-in-app-chat"[\s\S]*?onPress=\{goBack\}/);
  assert.match(route, /if \(!userId\) \{\s*openSignIn\(\)/);
  assert.match(route, /mutateAsync\(\{ data: \{\} \}\)/);
  assert.match(route, /setHandoffUrl\(buildNativeChatHandoffUrl\(CHAT_ORIGIN, code, from\)\)/);
  assert.match(route, /sharedCookiesEnabled=\{false\}/);
  assert.match(route, /originWhitelist=\{\[CHAT_ORIGIN\]\}/);
  assert.match(route, /new URL\(request\.url\)\.origin === CHAT_ORIGIN/);
  assert.match(route, /BackHandler\.addEventListener\('hardwareBackPress', \(\) => \{\s*goBack\(\);\s*return true;/);
  assert.match(route, /onMessage=\{\(event\) => \{[\s\S]*new URL\(event\.nativeEvent\.url\)\.origin !== CHAT_ORIGIN[\s\S]*afilli:navigate-profile[\s\S]*router\.replace\('\/profile'\)/);
  assert.match(route, /if \(router\.canGoBack\(\)\) router\.back\(\);\s*else router\.replace\('\/'\)/);
  assert.match(route, /paddingTop: insets\.top, paddingBottom: insets\.bottom/);
  assert.match(route, /webviewFrame: \{ flex: 1, minHeight: 0 \}/);
});

test('native WebView retry requests a newly issued one-time code', () => {
  const nativeRoute = readFileSync(new URL('../app/android-web-chat.tsx', import.meta.url), 'utf8');
  const webHandoff = readFileSync(new URL('../afilli-web/src/pages/web-handoff.tsx', import.meta.url), 'utf8');
  assert.match(webHandoff, /nativeBridge\.postMessage\('afilli:retry-web-handoff'\)/);
  assert.match(nativeRoute, /event\.nativeEvent\.data === 'afilli:retry-web-handoff'\)[\s\S]*?requestFreshHandoff\(\)/);
  assert.match(nativeRoute, /new URL\(event\.nativeEvent\.url\)\.origin !== CHAT_ORIGIN/);
  assert.match(nativeRoute, /if \(retryPending\.current\) return;[\s\S]*?retryPending\.current = true/);
  assert.match(nativeRoute, /retryPending\.current = false/);
  assert.match(nativeRoute, /setAttempt\(\(value\) => value \+ 1\)/);
  assert.match(nativeRoute, /mutateAsync\(\{ data: \{\} \}\)/);
  assert.match(nativeRoute, /key=\{handoffUrl\}/);
  assert.match(nativeRoute, /setHandoffUrl\(buildNativeChatHandoffUrl\(CHAT_ORIGIN, code, from\)\)/);
  assert.match(nativeRoute, /\[isLoaded, userId, attempt, mutateAsync, from, openSignIn\]/);
  assert.match(webHandoff, /setCode\(value\)[\s\S]*?void exchange\(value\)/);
  assert.match(webHandoff, /window\.history\.replaceState/);
});

test('fresh handoff codes preserve the Messages destination without changing normal chat', () => {
  const firstMessagesHandoff = buildNativeChatHandoffUrl('https://afilli.site', 'first-code', 'messages');
  const retriedMessagesHandoff = buildNativeChatHandoffUrl('https://afilli.site', 'fresh-code', 'messages');
  const normalHandoff = buildNativeChatHandoffUrl('https://afilli.site', 'normal-code');

  assert.equal(firstMessagesHandoff, 'https://afilli.site/auth/web-handoff?destination=messages#handoff=first-code');
  assert.equal(retriedMessagesHandoff, 'https://afilli.site/auth/web-handoff?destination=messages#handoff=fresh-code');
  assert.equal(normalHandoff, 'https://afilli.site/auth/web-handoff#handoff=normal-code');
});

test('Android purchase choices keep checkout in-app and use the Web IBAN handoff', () => {
  const route = readFileSync(new URL('../app/android-web-premium.tsx', import.meta.url), 'utf8');
  const home = readFileSync(new URL('../app/(tabs)/index.tsx', import.meta.url), 'utf8');
  const premium = readFileSync(new URL('../app/premium.tsx', import.meta.url), 'utf8');
  const webPurchase = readFileSync(new URL('../app/web-purchase.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(home, /router\.push\('\/android-web-premium'\)/);
  assert.match(route, /<Redirect href="\/web-purchase\?kind=premium" \/>/);
  assert.doesNotMatch(route, /from ['"]react-native-webview['"]|useCreateAccountWebHandoff/);
  assert.match(premium, /testID="premium-web-purchase"/);
  assert.match(premium, /params: \{ kind: 'premium' \}/);
  assert.doesNotMatch(premium, /profile_product|profilePrices|testID="premium-web-chat-plans"/);
  assert.match(webPurchase, /useCreateAccountWebHandoff/);
  assert.match(webPurchase, /<NativeWebView/);
  assert.match(webPurchase, /sharedCookiesEnabled=\{false\}/);
  assert.match(webPurchase, /new URL\(request\.url\)\.origin === origin/);
});

test('promotion handoff failures retry in the existing app route and Back returns to its caller', () => {
  const webPurchase = readFileSync(new URL('../app/web-purchase.tsx', import.meta.url), 'utf8');
  assert.match(webPurchase, /onMessage=\{\(event: \{ nativeEvent: \{ data: string; url: string \} \}\) => \{[\s\S]*new URL\(event\.nativeEvent\.url\)\.origin !== origin[\s\S]*event\.nativeEvent\.data === 'afilli:retry-web-handoff'[\s\S]*retry\(\)/);
  assert.match(webPurchase, /if \(router\.canGoBack\(\)\) router\.back\(\);\s*else router\.replace\('\/'\)/);
  assert.match(webPurchase, /if \(target\.destination === 'book_promotion'\) handoff\.searchParams\.set\('bookId', target\.bookId\)/);
  assert.doesNotMatch(webPurchase, /webView\.current\?\.goBack/);
});

test('opening the same promotion notification twice navigates once and keeps book-specific targets', () => {
  const routes = [];
  const handleResponse = createNativeNotificationResponseHandler((path) => routes.push(path));
  const firstTarget = '/web-purchase?kind=book_promotion&bookId=2f9a58de-37e0-4b74-85a4-aad91e122492';
  const secondTarget = '/web-purchase?kind=book_promotion&bookId=7a0db497-d41c-4c75-9f97-35a66cedb822';
  const firstNotificationId = 'promotion-notification-1';
  const firstPath = `/(tabs)/saved?pushNotificationId=${firstNotificationId}&pushTarget=${encodeURIComponent(firstTarget)}`;
  const secondPath = `/(tabs)/saved?pushNotificationId=promotion-notification-2&pushTarget=${encodeURIComponent(secondTarget)}`;
  const response = (requestIdentifier, notificationId, mobilePath) => ({
    actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
    notification: {
      request: {
        identifier: requestIdentifier,
        content: { data: { notificationId, mobilePath } },
      },
    },
  });

  assert.equal(handleResponse(response('expo-request-1', firstNotificationId, firstPath)), true);
  assert.equal(handleResponse(response('expo-request-2', firstNotificationId, firstPath)), false,
    'a redelivered push for the same social notification is ignored even when Expo assigns a new request ID');
  assert.deepEqual(routes, [firstPath], 'the first tap retains the original book promotion target');

  assert.equal(handleResponse(response('expo-request-3', 'promotion-notification-2', secondPath)), true,
    'a separate notification remains actionable');
  assert.deepEqual(routes, [firstPath, secondPath]);

  const source = readFileSync(new URL('../app/_layout.tsx', import.meta.url), 'utf8');
  assert.match(source, /createNativeNotificationResponseHandler\([\s\S]*?currentRouter\.current\.navigate\(path as never\)/);
  assert.match(source, /addNotificationResponseReceivedListener\(handleResponse\)/);
  assert.match(source, /getLastNotificationResponseAsync\(\)\.then\(\(response\) => \{\s*if \(response\) handleResponse\(response\);/);
  assert.match(source, /clearLastNotificationResponseAsync\(\)/);
  assert.doesNotMatch(source, /router\.push\(path as never\)/);

  const saved = readFileSync(new URL('../app/(tabs)/saved.tsx', import.meta.url), 'utf8');
  assert.match(saved, /found\.kind === 'book_promotion'[\s\S]*?router\.replace\(target as never\)/);
  assert.match(saved, /target\.startsWith\('\/web-purchase\?kind=book_promotion&bookId='\)[\s\S]*?router\.replace\(target as never\)/);
  assert.match(saved, /found\.kind === 'book_promotion'[\s\S]*?readBookNotification\(notificationId, actorRequest\(userId\)\)[\s\S]*?refresh\(\)[\s\S]*?router\.replace\(target as never\)/);
});
