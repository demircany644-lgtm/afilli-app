import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { resolveNativeChatSignInReturnTarget } from '../lib/native-chat-sign-in-return.ts';

test('chat sign-in returns only to the app-owned chat routes', () => {
  assert.equal(resolveNativeChatSignInReturnTarget('/android-web-chat'), '/android-web-chat');
  assert.equal(
    resolveNativeChatSignInReturnTarget('/android-web-chat?from=messages'),
    '/android-web-chat?from=messages',
  );
  for (const value of [
    'https://attacker.example',
    '//attacker.example',
    '/profile',
    '/android-web-chat?from=https://attacker.example',
    ['/android-web-chat'],
    null,
  ]) {
    assert.equal(resolveNativeChatSignInReturnTarget(value), null);
  }
});

test('expired native chat sessions offer sign-in and return to chat after reauthentication', () => {
  const nativeRoute = readFileSync(new URL('../app/android-web-chat.tsx', import.meta.url), 'utf8');
  const signIn = readFileSync(new URL('../app/sign-in.tsx', import.meta.url), 'utf8');
  const authContext = readFileSync(new URL('../context/AuthContext.tsx', import.meta.url), 'utf8');

  assert.match(nativeRoute, /status === 401 \|\| status === 403[\s\S]*?setNeedsSignIn\(true\)/);
  assert.match(nativeRoute, /if \(!userId\) \{\s*openSignIn\(\);/);
  assert.match(nativeRoute, /testID="button-sign-in-android-web-chat"[\s\S]*?onPress=\{openSignIn\}/);
  assert.match(nativeRoute, /pathname: '\/sign-in'[\s\S]*?returnTo: from === 'messages' \? '\/android-web-chat\?from=messages' : '\/android-web-chat'[\s\S]*?reauthenticate: '1'/);
  assert.match(signIn, /resolveNativeChatSignInReturnTarget\(returnTo\)/);
  assert.match(signIn, /auth\.isSignedIn && !requiresReauthentication/);
  assert.match(signIn, /router\.replace\(chatReturnTarget as never\)/);
  assert.match(authContext, /await persist\(\(\) => SecureStore\.setItemAsync\(storageKey, JSON\.stringify\(\{ token: result\.token, user: result\.user \}\)\)\)/);
});
