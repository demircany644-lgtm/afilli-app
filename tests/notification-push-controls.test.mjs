import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import ts from 'typescript';
import vm from 'node:vm';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

async function loadNativePush(dependencies) {
  const source = await read('../lib/push-notifications.ts');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    module,
    exports: module.exports,
    require(name) {
      assert.ok(name in dependencies, `Unexpected native push import: ${name}`);
      return dependencies[name];
    },
  });
  return module.exports;
}

async function loadAuthProvider() {
  const source = await read('../context/AuthContext.tsx');
  const calls = { logout: [], unregister: [], paused: [], resumed: [], clear: 0 };
  const states = [];
  const secure = new Map();
  const identity = { deviceId: '018f7f11-1144-7abc-8def-0123456789ab', deviceSecret: 's'.repeat(64) };
  let logoutFails = false;
  let pushIdentity = identity;
  let identityReadFails = false;
  let loginUser = { id: 'old-owner', nickname: 'OldOwner', email: 'old@example.com' };
  const react = {
    createElement(_component, props) { return { props }; },
    useCallback(callback) { return callback; },
    useContext() { return null; },
    useEffect() {},
    useRef(current) { return { current }; },
    useState(initial) {
      const cell = { value: initial };
      states.push(cell);
      return [cell.value, next => { cell.value = typeof next === 'function' ? next(cell.value) : next; }];
    },
  };
  const dependencies = {
    react,
    './auth-session': { AuthSessionContext: { Provider: 'AuthProvider' } },
    'react-native': { AppState: { addEventListener() { return { remove() {} }; } }, Platform: { OS: 'android' } },
    'expo-secure-store': {
      async getItemAsync(key) { return secure.get(key) ?? null; },
      async setItemAsync(key, value) { secure.set(key, value); },
      async deleteItemAsync(key) { secure.delete(key); },
    },
    '@react-native-async-storage/async-storage': {},
    '@/lib/account-local-delete': { removeAccountCache: async () => {} },
    '@/lib/chat-drafts': { purgeOwnerChatDrafts: async () => {} },
    '@/lib/chat-photos': { purgeOwnerChatPhotos: async () => {} },
    '@/lib/writer-store': { purgeOwnerWriterRecords: async () => {} },
    '@/lib/account-deletion-jobs': {
      createDeletionJobs: () => ({
        async run() { return { remaining: [], failed: false }; },
        async prepare() { return 'synthetic-request'; },
        async reject() {},
      }),
    },
    'expo-crypto': { randomUUID: () => '018f7f11-1144-7abc-8def-0123456789ac' },
    '@/lib/push-notifications': {
      async getNativePushLogoutIdentity() {
        if (identityReadFails) throw new Error('synthetic secure storage failure');
        return pushIdentity;
      },
      async unregisterNativePush(owner, device) {
        calls.unregister.push({ owner, device });
        throw new Error('synthetic unsubscribe network failure');
      },
      pauseNativePush(owner) { calls.paused.push(owner); },
      resumeNativePush(owner) { calls.resumed.push(owner); },
    },
    '@tanstack/react-query': { useQueryClient: () => ({ clear() { calls.clear++; }, cancelQueries: async () => {} }) },
    '@workspace/api-client-react': {
      async loginAccount() { return { user: loginUser, token: 'a'.repeat(43) }; },
      async logoutAccount(device) {
        calls.logout.push(device);
        if (!device) throw new Error('synthetic incomplete push cleanup');
        if (logoutFails) throw new Error('synthetic logout network failure');
      },
    },
  };
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      esModuleInterop: true, jsx: ts.JsxEmit.React,
    },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    module,
    exports: module.exports,
    require(name) {
      assert.ok(name in dependencies, `Unexpected AuthContext import: ${name}`);
      return dependencies[name];
    },
  });
  const provider = module.exports.AuthProvider({ children: null });
  return {
    context: provider.props.value, calls, states, secure, identity,
    setLogoutFails(value) { logoutFails = value; },
    setPushIdentity(value) { pushIdentity = value; },
    setIdentityReadFails(value) { identityReadFails = value; },
    setLoginUser(value) { loginUser = value; },
  };
}

test('native push can be disabled per account and remains disabled during automatic registration', async () => {
  const [push, control, root, auth, settings, restricted] = await Promise.all([
    read('../lib/push-notifications.ts'),
    read('../components/PushNotificationsControl.tsx'),
    read('../app/_layout.tsx'),
    read('../context/AuthContext.tsx'),
    read('../app/profile-settings.tsx'),
    read('../app/account-restricted.tsx'),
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
  assert.match(control, /getPushSubscriptions/);
  assert.match(control, /removePushDevice/);
  assert.match(control, /getNativePushDeviceId/);
  assert.match(control, /Bağlı bildirim cihazları/);
  assert.match(control, /button-remove-push-device-\$\{device\.deviceId\}/);
  assert.match(control, /allPushEnabled/);
  assert.match(control, /showMessageContent/);
  assert.match(control, /Uygulama içi bildirim kutusu ve okunmamış işareti açık kalır/);
  assert.match(root, /registerNativePush\(userId, false\)/);
  assert.match(auth, /if \(native && owner && !pushIdentity\) \{\s*throw new Error\('Cihaz bildirim kimliği bulunamadı veya okunamadı/);
  assert.match(auth, /await logoutAccount\(pushIdentity \?\? undefined, transport\)/);
  assert.match(settings, /catch \(error\) \{\s*setErr\(error instanceof Error \? error\.message/);
  assert.match(restricted, /Alert\.alert\('Çıkış yapılamadı', error instanceof Error \? error\.message/);
});

test('native sign-out reports incomplete cleanup when the saved device proof is missing or unreadable', async () => {
  const harness = await loadAuthProvider();
  await harness.context.login('old@example.com', 'synthetic-password');
  const savedSession = harness.secure.get('afilli_account_session_v1');

  harness.setPushIdentity(null);
  await assert.rejects(harness.context.signOut(), /Cihaz bildirim kimliği bulunamadı/);
  assert.equal(harness.calls.logout.length, 1, 'the server checks whether native cleanup is pending without device proof');
  assert.equal(harness.calls.logout[0], undefined);
  assert.equal(harness.states[0].value.id, 'old-owner', 'the authenticated account remains active');
  assert.equal(harness.secure.get('afilli_account_session_v1'), savedSession);
  assert.equal(harness.calls.resumed.at(-1), 'old-owner', 'push resumes because sign-out did not complete');

  harness.setPushIdentity(harness.identity);
  harness.setIdentityReadFails(true);
  await assert.rejects(harness.context.signOut(), /Cihaz bildirim kimliği bulunamadı veya okunamadı/);
  assert.equal(harness.calls.logout.length, 2, 'an unreadable proof also asks the server to confirm cleanup state');
  assert.equal(harness.calls.logout[1], undefined);
  assert.equal(harness.states[0].value.id, 'old-owner');
  assert.equal(harness.secure.get('afilli_account_session_v1'), savedSession);
});

test('native sign-out keeps the old session on server failure and uses logout proof after unsubscribe failure', async () => {
  const harness = await loadAuthProvider();
  await harness.context.login('old@example.com', 'synthetic-password');
  assert.equal(harness.states[0].value.id, 'old-owner');
  const savedSession = harness.secure.get('afilli_account_session_v1');
  harness.setLogoutFails(true);
  await assert.rejects(harness.context.signOut(), /synthetic logout network failure/);
  assert.equal(harness.states[0].value.id, 'old-owner',
    'a failed server logout keeps the current account active');
  assert.equal(harness.secure.get('afilli_account_session_v1'), savedSession,
    'a failed server logout preserves the locally saved session');
  assert.equal(harness.calls.logout[0].deviceId, harness.identity.deviceId,
    'logout carries device proof even when the first unsubscribe request fails');
  assert.equal(harness.calls.logout[0].deviceSecret, harness.identity.deviceSecret);
  assert.equal(harness.calls.resumed.at(-1), 'old-owner',
    'push registration resumes for the still-active account after logout fails');

  harness.setLogoutFails(false);
  await harness.context.signOut();
  assert.equal(harness.states[0].value, null, 'a successful server logout clears the old account locally');
  assert.equal(harness.secure.has('afilli_account_session_v1'), false);
  assert.equal(harness.calls.unregister.length, 2);
  assert.ok(harness.calls.unregister.every(call => call.owner === 'old-owner'
    && call.device.deviceId === harness.identity.deviceId));
  assert.ok(harness.calls.logout.every(device => device?.deviceId === harness.identity.deviceId
    && device?.deviceSecret === harness.identity.deviceSecret));

  harness.setLoginUser({ id: 'new-owner', nickname: 'NewOwner', email: 'new@example.com' });
  await harness.context.login('new@example.com', 'synthetic-password');
  assert.equal(harness.states[0].value.id, 'new-owner');
  assert.equal(JSON.parse(harness.secure.get('afilli_account_session_v1')).user.id, 'new-owner');
});

test('revoked OS notification permission removes the server device and allows later foreground re-registration', async () => {
  const [push, control] = await Promise.all([
    read('../lib/push-notifications.ts'),
    read('../components/PushNotificationsControl.tsx'),
  ]);
  assert.match(push, /if \(!permission\.granted\) \{\s*if \(identity\) \{\s*await removePushSubscription\(identity\.deviceId/);
  assert.match(push, /if \(!permission\.granted\) \{[\s\S]*?return permission\.canAskAgain \? 'permission-needed' : 'denied';\s*\}\s*const config = await getPushNotificationConfig/);
  assert.match(push, /await registerPushSubscription\(/);
  assert.match(control, /if \(state === 'active'\) void refresh\(false\)/);
});

test('revoked OS permission removes the sendable device and permission restoration registers it again', async () => {
  const identity = { deviceId: '018f7f11-1144-7abc-8def-0123456789ab', deviceSecret: 's'.repeat(64) };
  const secure = new Map([['afilli_push_device_v1', JSON.stringify(identity)]]);
  const calls = { removed: [], registered: [], config: 0, token: 0 };
  let registered = true;
  let permission = { granted: false, canAskAgain: false };
  const dependencies = {
    'react-native': { Platform: { OS: 'android' } },
    'expo-notifications': {
      AndroidImportance: { HIGH: 4, DEFAULT: 3 },
      async setNotificationChannelAsync() {},
      async getPermissionsAsync() { return permission; },
      async requestPermissionsAsync() { return permission; },
      async getExpoPushTokenAsync() { calls.token++; return { data: 'ExpoPushToken[test-device]' }; },
      async dismissAllNotificationsAsync() {},
    },
    'expo-secure-store': {
      async getItemAsync(key) { return secure.get(key) ?? null; },
      async setItemAsync(key, value) { secure.set(key, value); },
      async deleteItemAsync(key) { secure.delete(key); },
    },
    'expo-constants': { expoConfig: { extra: { eas: { projectId: 'test-project' } } }, deviceName: 'Test Android' },
    'expo-crypto': { randomUUID: () => '018f7f11-1144-7abc-8def-0123456789ac' },
    '@workspace/api-client-react': {
      async getPushSubscriptionStatus() { return { registered, enabled: registered }; },
      async removePushSubscription(deviceId, body) {
        calls.removed.push({ deviceId, body });
        registered = false;
      },
      async getPushNotificationConfig() { calls.config++; return { expoProjectId: 'test-project' }; },
      async registerPushSubscription(body) { calls.registered.push(body); registered = true; },
    },
    '@/components/profile/hooks': { actorRequest: userId => ({ headers: { 'X-Afilli-Actor': userId } }) },
    './native-push-routing': { resolveExpoProjectId: (configured, server) => configured || server || null },
  };
  const { registerNativePush } = await loadNativePush(dependencies);

  assert.equal(await registerNativePush('reader', false), 'denied');
  assert.equal(calls.removed.length, 1);
  assert.equal(calls.removed[0].deviceId, identity.deviceId);
  assert.equal(calls.registered.length, 0);
  assert.equal(calls.config, 0);
  assert.equal(calls.token, 0);

  permission = { granted: true, canAskAgain: true };
  assert.equal(await registerNativePush('reader', false), 'enabled');
  assert.equal(calls.registered.length, 1);
  assert.equal(calls.registered[0].deviceId, identity.deviceId);
  assert.equal(calls.token, 1);
  assert.equal(registered, true);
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

test('a feedback reply opens the feedback screen from native inbox and push payloads', async () => {
  const [inbox, routes, pushBuilder] = await Promise.all([
    read('../app/(tabs)/saved.tsx'),
    read('../lib/native-push-routing.ts'),
    read('../../api-server/src/lib/push-notifications.ts'),
  ]);
  assert.match(inbox, /n\.kind === 'feedback_reply'[\s\S]*?router\.push\('\/feedback'\)/);
  assert.match(routes, /'\/feedback'/);
  assert.match(pushBuilder, /row\.kind === 'feedback_reply'[\s\S]*?mobileTarget = '\/feedback'/);
});
