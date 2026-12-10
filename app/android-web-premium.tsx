import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, BackHandler, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { Redirect, router, useFocusEffect } from 'expo-router';
import { WebView } from 'react-native-webview';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCreateAccountWebHandoff } from '@workspace/api-client-react';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/hooks/useTheme';
import { getHomePalette } from '@/lib/homeLuxuryPalette';
import { getAfilliWebOrigin } from '@/lib/afilli-web-origin';

const PREMIUM_ORIGIN = getAfilliWebOrigin();

export default function AndroidWebPremiumScreen() {
  const { isLoaded, userId } = useAuth();
  const insets = useSafeAreaInsets();
  const palette = getHomePalette(useTheme());
  const [handoffUrl, setHandoffUrl] = useState<string | null>(null);
  const [pageLoaded, setPageLoaded] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const createHandoff = useCreateAccountWebHandoff({
    request: { headers: { 'X-Afilli-Client': 'native' } },
  });
  const { mutateAsync } = createHandoff;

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
    if (!PREMIUM_ORIGIN) {
      setError('Afilli Web adresi kullanılamıyor. Bağlantı ayarlarını kontrol et.');
      return;
    }

    let active = true;
    setHandoffUrl(null);
    setPageLoaded(false);
    setError('');
    void mutateAsync({ data: {} }).then(
      ({ code }) => {
        if (active) {
          setHandoffUrl(`${PREMIUM_ORIGIN}/auth/web-handoff?destination=premium#handoff=${encodeURIComponent(code)}`);
        }
      },
      (reason: unknown) => {
        if (!active) return;
        const status = reason && typeof reason === 'object' && 'status' in reason
          ? Number((reason as { status?: unknown }).status)
          : 0;
        if (status === 401 || status === 403) {
          setError('Oturumun doğrulanamadı. Yeniden deneyebilir veya tekrar giriş yapabilirsin.');
        } else {
          setError('Abonelikler açılamadı. Bağlantını kontrol edip yeniden dene.');
        }
      },
    );
    return () => { active = false; };
  }, [isLoaded, userId, attempt, mutateAsync]);

  if (Platform.OS !== 'android') return <Redirect href="/premium" />;
  if (!isLoaded || !userId) {
    return (
      <View style={[styles.screen, { backgroundColor: palette.background, paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <ActivityIndicator size="large" color={palette.goldLight} accessibilityLabel="Abonelikler açılıyor" />
      </View>
    );
  }

  const markPageLoaded = (url: string) => {
    if (!PREMIUM_ORIGIN) return;
    try {
      const parsed = new URL(url);
      if (parsed.origin === PREMIUM_ORIGIN && ['/auth/web-handoff', '/premium'].includes(parsed.pathname)) {
        setPageLoaded(true);
      }
    } catch {
      // Ignore non-URL navigation events; the WebView allowlist blocks them.
    }
  };

  return (
    <View
      style={[styles.screen, { backgroundColor: palette.background, paddingTop: insets.top, paddingBottom: insets.bottom }]}
      testID="android-web-premium-screen"
    >
      {handoffUrl && PREMIUM_ORIGIN ? (
        <WebView
          key={handoffUrl}
          source={{ uri: handoffUrl }}
          originWhitelist={[PREMIUM_ORIGIN]}
          javaScriptEnabled
          domStorageEnabled
          sharedCookiesEnabled={false}
          thirdPartyCookiesEnabled={false}
          setSupportMultipleWindows={false}
          onShouldStartLoadWithRequest={(request) => {
            try { return new URL(request.url).origin === PREMIUM_ORIGIN; }
            catch { return false; }
          }}
          onOpenWindow={() => {}}
          onNavigationStateChange={(state) => markPageLoaded(state.url)}
          onLoadEnd={() => markPageLoaded(`${PREMIUM_ORIGIN}/auth/web-handoff`)}
          onHttpError={(event) => {
            if (event.nativeEvent.statusCode < 500) return;
            try {
              const url = new URL(event.nativeEvent.url);
              if (url.origin === PREMIUM_ORIGIN && ['/auth/web-handoff', '/premium'].includes(url.pathname)) {
                setError('Afilli sunucusuna şu anda ulaşılamıyor. Yeniden deneyebilirsin.');
              }
            } catch {
              // Ignore unrelated or malformed resource URLs.
            }
          }}
          onError={() => setError('Abonelikler sayfası yüklenemedi. Yeniden deneyebilirsin.')}
          style={styles.webview}
          testID="android-web-premium-webview"
        />
      ) : null}

      {error || !handoffUrl || !pageLoaded ? (
        <View style={[styles.status, { backgroundColor: palette.background }]}>
          {error ? (
            <>
              <Text style={[styles.statusTitle, { color: palette.cream }]}>Abonelikler açılamadı</Text>
              <Text style={[styles.statusText, { color: palette.creamMuted }]}>{error}</Text>
              {PREMIUM_ORIGIN ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Abonelikler sayfasını yeniden dene"
                  testID="button-retry-android-web-premium"
                  onPress={() => { setError(''); setHandoffUrl(null); setPageLoaded(false); setAttempt((value) => value + 1); }}
                  style={({ pressed }) => [styles.retry, { backgroundColor: palette.gold, opacity: pressed ? 0.75 : 1 }]}
                >
                  <Text style={[styles.retryText, { color: palette.background }]}>Yeniden dene</Text>
                </Pressable>
              ) : null}
              <Pressable accessibilityRole="button" accessibilityLabel="Önceki ekrana dön" testID="button-back-android-web-premium" onPress={goBack} style={styles.back}>
                <Feather name="arrow-left" size={16} color={palette.creamMuted} />
                <Text style={[styles.backText, { color: palette.creamMuted }]}>Geri dön</Text>
              </Pressable>
            </>
          ) : (
            <>
              <ActivityIndicator size="large" color={palette.goldLight} accessibilityLabel="Abonelikler açılıyor" />
              <Text style={[styles.statusText, { color: palette.creamMuted }]}>Abonelikler güvenli oturumla açılıyor.</Text>
            </>
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, overflow: 'hidden' },
  webview: { flex: 1, backgroundColor: 'transparent' },
  status: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28 },
  statusTitle: { fontFamily: 'PlayfairDisplay_700Bold', fontSize: 22, textAlign: 'center' },
  statusText: { marginTop: 10, fontSize: 14, lineHeight: 21, textAlign: 'center' },
  retry: { marginTop: 22, paddingHorizontal: 22, paddingVertical: 12, borderRadius: 24 },
  retryText: { fontWeight: '700', fontSize: 14 },
  back: { marginTop: 16, flexDirection: 'row', alignItems: 'center', gap: 7, padding: 8 },
  backText: { fontSize: 13, fontWeight: '600' },
});
