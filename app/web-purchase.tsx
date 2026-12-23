import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, BackHandler, Platform, Pressable, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { Feather } from '@expo/vector-icons';
import { Redirect, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { WebView } from 'react-native-webview';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCreateAccountWebHandoff } from '@workspace/api-client-react';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/hooks/useTheme';
import { getHomePalette } from '@/lib/homeLuxuryPalette';

// This project's WebView declarations resolve to never props; its runtime API remains unchanged.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const NativeWebView = WebView as unknown as React.ComponentType<any>;

const PROFILE_PRODUCTS = new Set([
  'afilli_premium',
  'vip_membership',
  'writer_badge_writer',
  'writer_badge_master',
]);
const BOOK_ID = /^[A-Za-z0-9_-]{1,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function resolveWebOrigin() {
  const domain = (process.env.EXPO_PUBLIC_DOMAIN ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  return domain ? `https://${domain}` : 'https://afilli.site';
}

type Target =
  | { destination: 'premium' }
  | { destination: 'profile_product'; product: string }
  | { destination: 'book_promotion'; bookId: string }
  | { destination: 'visual_story_creator_access' }
  | { destination: 'visual_story_book_access'; requestId: string }
  | null;

function resolveTarget(kind?: string, product?: string, bookId?: string, requestId?: string): Target {
  if (kind === 'profile_product' && product && PROFILE_PRODUCTS.has(product)) {
    return { destination: 'profile_product', product };
  }
  if (kind === 'book_promotion' && bookId && BOOK_ID.test(bookId)) {
    return { destination: 'book_promotion', bookId };
  }
  if (kind === 'visual_story_creator_access') return { destination: 'visual_story_creator_access' };
  if (kind === 'visual_story_book_access' && requestId && UUID.test(requestId)) {
    return { destination: 'visual_story_book_access', requestId };
  }
  if (kind === 'premium') return { destination: 'premium' };
  return null;
}

const titleFor = (target: Target) => target?.destination === 'book_promotion'
  ? 'Kitap tanıtımı'
  : target?.destination === 'visual_story_creator_access'
    ? 'Görsel Hikâye erişimi'
    : target?.destination === 'visual_story_book_access'
      ? 'Görsel Hikâye bölüm paketi'
  : target?.destination === 'profile_product'
    ? 'Profil ürünü'
    : 'Web üzerinden satın al';

export default function WebPurchaseScreen() {
  const params = useLocalSearchParams<{ kind?: string; product?: string; bookId?: string; requestId?: string }>();
  const target = useMemo(() => resolveTarget(params.kind, params.product, params.bookId, params.requestId), [
    params.kind, params.product, params.bookId, params.requestId,
  ]);
  const { isLoaded, userId } = useAuth();
  const insets = useSafeAreaInsets();
  const palette = getHomePalette(useTheme());
  const [pageLoaded, setPageLoaded] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [handoffUrl, setHandoffUrl] = useState<string | null>(null);
  const createHandoff = useCreateAccountWebHandoff({
    request: { headers: { 'X-Afilli-Client': 'native' } },
  });
  const { mutateAsync } = createHandoff;
  const origin = resolveWebOrigin();

  const goBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, []);

  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android') return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      goBack();
      return true;
    });
    return () => subscription.remove();
  }, [goBack]));

  useEffect(() => {
    if (!isLoaded) return;
    if (!userId) {
      router.replace('/sign-in');
      return;
    }
    if (!target) {
      setError('Satın alma bağlantısı geçersiz. Önceki ekrana dönüp yeniden dene.');
      return;
    }
    let active = true;
    setPageLoaded(false);
    setError('');
    void mutateAsync({ data: {} }).then(
      ({ code }) => {
        if (!active) return;
        const handoff = new URL('/auth/web-handoff', origin);
        handoff.searchParams.set('destination', target.destination);
        if (target.destination === 'profile_product') handoff.searchParams.set('product', target.product);
        if (target.destination === 'book_promotion') handoff.searchParams.set('bookId', target.bookId);
        if (target.destination === 'visual_story_book_access') handoff.searchParams.set('requestId', target.requestId);
        handoff.hash = `handoff=${encodeURIComponent(code)}`;
        setPageLoaded(false);
        setHandoffUrl(handoff.toString());
      },
      (reason: unknown) => {
        if (!active) return;
        const status = reason && typeof reason === 'object' && 'status' in reason
          ? Number((reason as { status?: unknown }).status)
          : 0;
        setError(status === 401 || status === 403
          ? 'Oturumun doğrulanamadı. Yeniden giriş yapıp tekrar dene.'
          : 'Web ödeme sayfası açılamadı. Bağlantını kontrol edip yeniden dene.');
      },
    );
    return () => { active = false; };
  }, [isLoaded, userId, target, attempt, mutateAsync, origin]);

  const retry = () => {
    setError('');
    setHandoffUrl(null);
    setPageLoaded(false);
    setAttempt((value) => value + 1);
  };

  if (!target) {
    return (
      <View testID="web-purchase-invalid" style={[styles.screen, { backgroundColor: palette.background }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Önceki ekrana dön" onPress={goBack} style={styles.backButton}>
          <Feather name="arrow-left" size={20} color={palette.cream} />
        </Pressable>
        <View style={styles.status}>
          <Text style={[styles.statusTitle, { color: palette.cream }]}>Satın alma bağlantısı açılamadı</Text>
          <Text style={[styles.statusText, { color: palette.creamMuted }]}>Önceki ekrana dönüp ürünü yeniden seç.</Text>
        </View>
      </View>
    );
  }

  if (Platform.OS === 'web') return <Redirect href="/premium" />;

  return (
    <View testID="web-purchase-screen" style={[styles.screen, { backgroundColor: palette.background }]}>
      <View style={[styles.header, { paddingTop: insets.top, borderBottomColor: palette.goldDark }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Geri" testID="web-purchase-back" onPress={goBack} style={styles.backButton}>
          <Feather name="arrow-left" size={20} color={palette.cream} />
        </Pressable>
        <Text numberOfLines={1} style={[styles.headerTitle, { color: palette.cream }]}>{titleFor(target)}</Text>
        <View style={styles.headerSpacer} />
      </View>
      <View style={{ flex: 1, paddingBottom: insets.bottom }}>
        {handoffUrl ? (
          <NativeWebView
            key={handoffUrl}
            source={{ uri: handoffUrl }}
            originWhitelist={[origin]}
            javaScriptEnabled
            domStorageEnabled
            sharedCookiesEnabled={false}
            thirdPartyCookiesEnabled={false}
            setSupportMultipleWindows={false}
            allowsBackForwardNavigationGestures
            onShouldStartLoadWithRequest={(request: { url: string }) => {
              try { return new URL(request.url).origin === origin; }
              catch { return false; }
            }}
            onOpenWindow={() => {}}
            onMessage={(event: { nativeEvent: { data: string; url: string } }) => {
              try {
                if (new URL(event.nativeEvent.url).origin !== origin) return;
              } catch {
                return;
              }
              if (event.nativeEvent.data === 'afilli:retry-web-handoff') retry();
            }}
            onLoadEnd={() => setPageLoaded(true)}
            onHttpError={(event: { nativeEvent: { statusCode: number } }) => {
              if (event.nativeEvent.statusCode >= 500) setError('Web sayfasına şu anda ulaşılamıyor. Yeniden deneyebilirsin.');
            }}
            onError={() => setError('Web sayfası yüklenemedi. Yeniden deneyebilirsin.')}
            style={styles.webview}
            testID="web-purchase-webview"
          />
        ) : null}
        {!pageLoaded && !error ? (
          <View pointerEvents="none" style={[styles.loading, { backgroundColor: palette.background }]}>
            <ActivityIndicator size="large" color={palette.goldLight} accessibilityLabel="Web ödeme sayfası açılıyor" />
          </View>
        ) : null}
        {error ? (
          <View style={[styles.errorOverlay, { backgroundColor: palette.background }]}>
            <Text style={[styles.statusTitle, { color: palette.cream }]}>Web sayfası açılamadı</Text>
            <Text style={[styles.statusText, { color: palette.creamMuted }]}>{error}</Text>
            <Pressable accessibilityRole="button" testID="web-purchase-retry" onPress={retry}
              style={[styles.retry, { backgroundColor: palette.gold }]}>
              <Text style={[styles.retryText, { color: palette.background }]}>Yeniden dene</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={goBack} style={styles.backLink}>
              <Text style={[styles.backLinkText, { color: palette.creamMuted }]}>Uygulamaya dön</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: { minHeight: 54, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: 10 },
  backButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { flex: 1, textAlign: 'center', fontFamily: 'PlayfairDisplay_700Bold', fontSize: 17 },
  headerSpacer: { width: 44 },
  webview: { flex: 1, backgroundColor: 'transparent' },
  loading: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center' },
  status: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28 },
  statusTitle: { fontFamily: 'PlayfairDisplay_700Bold', fontSize: 22, textAlign: 'center' },
  statusText: { marginTop: 10, fontSize: 14, lineHeight: 21, textAlign: 'center' },
  errorOverlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28 },
  retry: { marginTop: 22, paddingHorizontal: 22, paddingVertical: 12, borderRadius: 24 },
  retryText: { fontWeight: '700', fontSize: 14 },
  backLink: { marginTop: 13, padding: 10 },
  backLinkText: { fontSize: 13, fontWeight: '600' },
});
