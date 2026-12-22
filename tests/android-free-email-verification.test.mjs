import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const signUp = readFileSync(new URL('../app/sign-up.tsx', import.meta.url), 'utf8');
const signIn = readFileSync(new URL('../app/sign-in.tsx', import.meta.url), 'utf8');
const accountSettings = readFileSync(new URL('../app/profile-settings.tsx', import.meta.url), 'utf8');
const authContext = readFileSync(new URL('../context/AuthContext.tsx', import.meta.url), 'utf8');
const premium = readFileSync(new URL('../app/premium.tsx', import.meta.url), 'utf8');
const androidWebPremium = readFileSync(new URL('../app/android-web-premium.tsx', import.meta.url), 'utf8');
const webPurchase = readFileSync(new URL('../app/web-purchase.tsx', import.meta.url), 'utf8');
const home = readFileSync(new URL('../app/(tabs)/index.tsx', import.meta.url), 'utf8');
const authMail = readFileSync(new URL('../../api-server/src/lib/auth-mail.ts', import.meta.url), 'utf8');
const webPremium = readFileSync(new URL('../../afilli-web/src/pages/premium.tsx', import.meta.url), 'utf8');

test('Android signup skips email codes and legacy sign-in still supports verification without payment info', () => {
  for (const [name, src] of [['sign-up.tsx', signUp], ['sign-in.tsx', signIn]]) {
    assert.doesNotMatch(src, /kredi kartı|kart numarası|son kullanma|cvv|stripe|revenuecat|iban/i, `${name} must not ask for card/payment info`);
  }
  assert.match(signUp, /await auth\.register\(email, nick, password, true\);\s*goAfterAuth\(\)/);
  assert.doesNotMatch(signUp, /signup-verification-code|signup-verification-notice|Yeni kod gönder/);
  assert.match(signIn, /'signin-verification-code'/);
  assert.match(signIn, /testID="signin-verification-notice"/);
  assert.match(signIn, /Yeni doğrulama kodu gönder/);
});

test('Android account settings can request, resend, and verify email after signup', () => {
  assert.match(authContext, /requestAccountEmailVerification\(transport\)/);
  assert.match(authContext, /emailVerified: user\?\.emailVerified \?\? false/);
  assert.match(accountSettings, /settings-email-verification-status/);
  assert.match(accountSettings, /settings-email-verification-request/);
  assert.match(accountSettings, /settings-email-verification-code/);
  assert.match(accountSettings, /auth\.resendEmailVerification\(ownedChallenge\.challengeId\)/);
  assert.match(accountSettings, /auth\.verifyEmail\(ownedChallenge\.challengeId, code\)/);
  assert.match(authContext, /requestAccountEmailChange\(\{ newEmail: newEmail\.trim\(\)\.toLowerCase\(\), currentPassword \}/);
  assert.match(authContext, /verifyAccountEmailChange\(\{ challengeId, code \}/);
  assert.match(accountSettings, /settings-email-change-address/);
  assert.match(accountSettings, /settings-email-change-password/);
  assert.match(accountSettings, /settings-email-change-code/);
  assert.match(accountSettings, /settings-email-change-verify/);
  assert.match(accountSettings, /settings-email-change-restart/);
  assert.match(accountSettings, /KeyboardAwareScrollViewCompat/);
  assert.match(accountSettings, /keyboardShouldPersistTaps="handled"/);
});

test('Android and iOS purchase choices open the in-app Web IBAN flow without store billing', () => {
  assert.doesNotMatch(home, /android-web-premium/);
  assert.match(androidWebPremium, /<Redirect href="\/premium" \/>/);
  assert.match(premium, /testID="premium-web-purchase"/);
  assert.match(premium, /pathname: '\/web-purchase', params: \{ kind: 'profile_product', product: 'afilli_premium' \}/);
  assert.match(premium, /testID="premium-web-chat-plans"/);
  assert.match(premium, /pathname: '\/web-purchase', params: \{ kind: 'premium' \}/);
  assert.match(webPurchase, /useCreateAccountWebHandoff/);
  assert.match(webPurchase, /<NativeWebView/);
  assert.match(webPurchase, /sharedCookiesEnabled=\{false\}/);
  assert.match(webPurchase, /thirdPartyCookiesEnabled=\{false\}/);
  assert.match(webPurchase, /originWhitelist=\{\[origin\]\}/);
  assert.match(webPurchase, /new URL\(request\.url\)\.origin === origin/);
  assert.match(webPurchase, /allowsBackForwardNavigationGestures/);
  assert.match(webPurchase, /testID="web-purchase-back" onPress=\{goBack\}/);
  assert.match(webPurchase, /const goBack = useCallback\(\(\) => \{\s*if \(router\.canGoBack\(\)\) router\.back\(\);\s*else router\.replace\('\//);
  assert.doesNotMatch(webPurchase, /onNavigationStateChange|webCanGoBack|webView\.current\?\.goBack/);
  assert.doesNotMatch(premium, /expo-in-app-purchases|react-native-iap|RevenueCat|Purchases\.purchase/i);
});

test('verification email uses clear Turkish subject and anti-spam transactional headers', () => {
  assert.match(authMail, /'Afilli Hesap Doğrulama Kodu'/);
  assert.match(authMail, /Auto-Submitted: auto-generated/);
  assert.match(authMail, /X-Auto-Response-Suppress: OOF, AutoReply/);
  assert.match(authMail, /Content-Language: tr/);
  assert.match(authMail, /Message-ID:/);
});

test('Afilli Web paid subscription system remains completely untouched', () => {
  assert.match(webPremium, /data-testid="section-paid-subscriptions"/);
  assert.match(webPremium, /ChatSalonMembershipDialog/);
  assert.match(webPremium, /useGetCommunityChatMembership/);
});
