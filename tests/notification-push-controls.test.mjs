import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('native push can be disabled per account and remains disabled during automatic registration', async () => {
  const [push, control, root] = await Promise.all([
    read('../lib/push-notifications.ts'),
    read('../components/PushNotificationsControl.tsx'),
    read('../app/_layout.tsx'),
  ]);
  assert.match(push, /PUSH_DISABLED_KEY_PREFIX \+ userId/);
  assert.match(push, /getPushSubscriptionStatus/);
  assert.match(push, /status\.registered && status\.enabled/);
  assert.match(push, /status\.registered && !status\.enabled/);
  assert.match(push, /await SecureStore\.deleteItemAsync\(disabledKey\)/);
  assert.match(push, /export function disableNativePush/);
  assert.match(push, /removePushSubscription\(device\.deviceId/);
  assert.match(push, /export function enableNativePush/);
  assert.match(control, /testID="button-disable-native-push"/);
  assert.match(control, /testID="button-enable-native-push"/);
  assert.match(control, /result !== 'disabled' && result !== 'denied'/);
  assert.match(control, /testID="button-native-push-settings"/);
  assert.match(control, /testID="button-native-push-test"/);
  assert.match(control, /getPushNotificationPreferences/);
  assert.match(control, /allPushEnabled/);
  assert.match(control, /showMessageContent/);
  assert.match(control, /Uygulama içi bildirim kutusu ve okunmamış işareti açık kalır/);
  assert.match(root, /registerNativePush\(userId, false\)/);
});

test('native inbox shows the unread marker and refreshes the badge promptly', async () => {
  const [home, inbox] = await Promise.all([
    read('../app/(tabs)/index.tsx'),
    read('../app/(tabs)/saved.tsx'),
  ]);
  assert.match(home, /testID="notifications-unread-dot"/);
  assert.match(home, /refetchInterval: 5_000/);
  assert.match(inbox, /testID="notifications-mark-all-read"/);
  assert.match(inbox, /await readAllBookNotifications\(actorRequest\(userId\)\);\s+refresh\(\);/);
  assert.match(inbox, /accessibilityLabel="Tümünü okundu işaretle"/);
  assert.match(inbox, /testID=\{`notifications-filter-\$\{option\.id\}`\}/);
  assert.match(inbox, /deleteBookNotification/);
  assert.match(inbox, /notification-delete-\$\{n\.id\}/);
});

test('native conversation inbox exposes a per-conversation push mute without hiding the chat', async () => {
  const inbox = await read('../app/messages.tsx');
  assert.match(inbox, /setConversationPushMute/);
  assert.match(inbox, /conversation-push-mute-\$\{c\.id\}/);
  assert.match(inbox, /await dm\.refresh\(\)/);
});
