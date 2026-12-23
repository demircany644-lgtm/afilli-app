import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import checker from '../scripts/check-native-auth-env.cjs';

const { validateNativeAuthEnvironment: validate } = checker;
test('native builds require the API hostname and KLIPY App Key without exposing either value', () => {
  assert.equal(validate({}).length, 2);
  assert.deepEqual(validate({ EXPO_PUBLIC_DOMAIN: 'api.example.invalid', EXPO_PUBLIC_KLIPY_APP_KEY: 'fake-build-test-key' }), []);
  assert.ok(validate({ EXPO_PUBLIC_DOMAIN: 'api.example.invalid', EXPO_PUBLIC_KLIPY_APP_KEY: '  ' }).some((problem) => problem.includes('EXPO_PUBLIC_KLIPY_APP_KEY')));
});
test('only the explicitly marked preview push test may omit the unrelated KLIPY key', () => {
  assert.deepEqual(validate({
    EXPO_PUBLIC_DOMAIN: 'api.example.invalid',
    EAS_BUILD_PROFILE: 'preview',
    AFFILLI_PUSH_TEST_BUILD: '1',
  }), []);
  assert.ok(validate({
    EXPO_PUBLIC_DOMAIN: 'api.example.invalid',
    EAS_BUILD_PROFILE: 'production',
    AFFILLI_PUSH_TEST_BUILD: '1',
  }).some((problem) => problem.includes('EXPO_PUBLIC_KLIPY_APP_KEY')));
});
test('API domain rejects schemes, paths, ports and credentials', () => {
  for (const domain of ['https://api.example.invalid', 'api.example.invalid/api', 'user@api.example.invalid', 'api.example.invalid:443', 'api.example.invalid?x=1', 'localhost', '127.0.0.1', ' api.example.invalid ']) {
    assert.ok(validate({ EXPO_PUBLIC_DOMAIN: domain }).length, domain);
  }
});
test('invalid build configuration fails without printing values', () => {
  const script = fileURLToPath(new URL('../scripts/check-native-auth-env.cjs', import.meta.url));
  const domain = 'https://private.example.invalid';
  const key = 'fake-private-klipy-build-test-key';
  const result = spawnSync(process.execPath, [script], { env: { EXPO_PUBLIC_DOMAIN: domain, EXPO_PUBLIC_KLIPY_APP_KEY: key }, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.ok(!(result.stdout + result.stderr).includes(domain));
  assert.ok(!(result.stdout + result.stderr).includes(key));
  assert.equal(spawnSync(process.execPath, [script], { env: { EXPO_PUBLIC_DOMAIN: 'api.example.invalid', EXPO_PUBLIC_KLIPY_APP_KEY: key } }).status, 0);
});
test('the root keeps its error boundary, secure local auth and permanent bottom bar', () => {
  const layout = readFileSync(new URL('../app/_layout.tsx', import.meta.url), 'utf8');
  assert.match(layout, /<ErrorBoundary FallbackComponent=\{StartupErrorFallback\}>/);
  assert.match(layout, /<AuthProvider>/);
  assert.match(layout, /<BottomNavigation \/>/);
  assert.doesNotMatch(layout, /ClerkProvider|CLERK_PUBLISHABLE_KEY|tokenCache/);
  const context = readFileSync(new URL('../context/AuthContext.tsx', import.meta.url), 'utf8');
  assert.match(context, /SecureStore\.getItemAsync\(storageKey\)/);
  assert.match(context, /SecureStore\.setItemAsync\(storageKey,\s*JSON\.stringify\(\{\s*token:/);
  // AsyncStorage holds deletion-recovery identifiers, not saved session tokens.
  assert.match(context, /createDeletionJobs\(\{\s*storage:\s*AsyncStorage/);
  assert.doesNotMatch(context, /(?:AsyncStorage|localStorage)\s*\.\s*(?:setItem|getItem|multiSet|mergeItem)\s*\(/);
});
test('signup creates a stored session without a code, while legacy unverified login keeps verification', () => {
  const signup = readFileSync(new URL('../app/sign-up.tsx', import.meta.url), 'utf8');
  const signin = readFileSync(new URL('../app/sign-in.tsx', import.meta.url), 'utf8');
  const authUi = readFileSync(new URL('../components/bulletins/Auth.tsx', import.meta.url), 'utf8');
  const context = readFileSync(new URL('../context/AuthContext.tsx', import.meta.url), 'utf8');
  assert.match(signup, /await auth\.register\(email, nick, password, true, countryCode\);\s*goAfterAuth\(\)/);
  assert.doesNotMatch(signup, /verifyEmail|resendEmailVerification|signup-verification-code|signup-verification-notice/);
  assert.match(context, /return mutate\(\(\) => registerAccount\(/);
  assert.match(context, /SecureStore\.setItemAsync\(storageKey,\s*JSON\.stringify\(\{\s*token:/);
  assert.match(signin, /const challenge = await auth\.login/);
  assert.match(signin, /await auth\.verifyEmail\(challengeId, code\);\s*finishAuthentication\(\)/);
  assert.match(signin, /if \(chatReturnTarget\) router\.replace\(chatReturnTarget as never\);\s*else goAfterAuth\(\)/);
  assert.doesNotMatch(signup + signin + authUi, /GoogleButton|oauth_google|Google ile devam et|Google ile giriş/);
});
