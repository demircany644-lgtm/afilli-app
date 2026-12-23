import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Platform, Pressable, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { Feather } from '@expo/vector-icons';
import { Redirect, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { WebView } from 'react-native-webview';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCreateAccountWebHandoff } from '@workspace/api-client-react';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/hooks/useTheme';
import { getHomePalette } from '@/lib/homeLuxuryPalette';
import { buildNativeChatHandoffUrl } from '@/lib/native-chat-handoff';

function resolveChatOrigin() {
  const domain = (process.env.EXPO_PUBLIC_DOMAIN ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  return domain ? `https://${domain}` : 'https://afilli.site';
}

const CHAT_ORIGIN = resolveChatOrigin();

export default function AndroidWebChatScreen() {
  const { isLoaded, userId } = useAuth();
  const { from } = useLocalSearchParams<{ from?: string }>();
  const insets = useSafeAreaInsets();
  const palette = getHomePalette(useTheme());
  const [welcomeVisible, setWelcomeVisible] = useState(true);
  const [handoffUrl, setHandoffUrl] = useState<string | null>(null);
  const [pageLoaded, setPageLoaded] = useState(false);
  const [error, setError] = useState('');
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retryPending = useRef(false);
  const createHandoff = useCreateAccountWebHandoff({
    request: { headers: { 'X-Afilli-Client': 'native' } },
  });
  const { mutateAsync } = createHandoff;
  const requestFreshHandoff = useCallback(() => {
    if (retryPending.current) return;
    retryPending.current = true;
    setError('');
    setNeedsSignIn(false);
    setHandoffUrl(null);
    setPageLoaded(false);
    setAttempt((value) => value + 1);
  }, []);
  const openSignIn = useCallback(() => {
    router.replace({
      pathname: '/sign-in',
      params: {
        returnTo: from === 'messages' ? '/android-web-chat?from=messages' : '/android-web-chat',
        reauthenticate: '1',
      },
    });
  }, [from]);

  const goBack = useCallback(() => {
    if (from === 'messages') {
      router.replace('/messages');
      return;
    }
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [from]);

  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android') return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      goBack();
      return true;
    });
    return () => subscription.remove();
  }, [goBack]));

  useEffect(() => {
    const timer = setTimeout(() => setWelcomeVisible(false), 2000);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!isLoaded) return;
    if (!userId) {
      openSignIn();
      return;
    }
    let active = true;
    setHandoffUrl(null);
    setPageLoaded(false);
    setError('');
    setNeedsSignIn(false);
    void mutateAsync({ data: {} }).then(
      ({ code }) => {
        retryPending.current = false;
        if (active) setHandoffUrl(buildNativeChatHandoffUrl(CHAT_ORIGIN, code, from));
      },
      (reason: unknown) => {
        retryPending.current = false;
        if (!active) return;
        const status = reason && typeof reason === 'object' && 'status' in reason
          ? Number((reason as { status?: unknown }).status)
          : 0;
        if (status === 401 || status === 403) {
          setNeedsSignIn(true);
          setError('Oturumun doğrulanamadı. Giriş yapınca sohbet yeniden açılacak.');
        } else {
          setNeedsSignIn(false);
          setError('Sohbet bağlantısı kurulamadı. Bağlantını kontrol edip yeniden dene.');
        }
      },
    );
    return () => { active = false; };
  }, [isLoaded, userId, attempt, mutateAsync, from, openSignIn]);

  if (Platform.OS === 'web') {
    return <Redirect href="/community-chat" />;
  }

  return (
    <KeyboardAvoidingView
      style={[styles.screen, { backgroundColor: palette.background }]}
      behavior="padding"
      keyboardVerticalOffset={0}
      testID="android-web-chat-screen"
    >
      {Platform.OS === 'ios' ? (
        <View style={[styles.iosHeader, { paddingTop: insets.top, borderBottomColor: palette.goldDark }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={from === 'messages' ? 'Mesajlara dön' : 'Uygulamaya dön'}
            testID="button-back-in-app-chat"
            onPress={goBack}
            style={styles.iosBack}
          >
            <Feather name="arrow-left" size={19} color={palette.cream} />
            <Text style={[styles.iosBackText, { color: palette.cream }]}>Sohbet</Text>
          </Pressable>
        </View>
      ) : null}
      <View style={[styles.webviewFrame, { paddingTop: Platform.OS === 'ios' ? 0 : insets.top, paddingBottom: insets.bottom }]}>
        {handoffUrl ? (
          <WebView
            key={handoffUrl}
            source={{ uri: handoffUrl }}
            originWhitelist={[CHAT_ORIGIN]}
            javaScriptEnabled
            domStorageEnabled
            sharedCookiesEnabled={false}
            thirdPartyCookiesEnabled={false}
            setSupportMultipleWindows={false}
            onShouldStartLoadWithRequest={(request) => {
              try { return new URL(request.url).origin === CHAT_ORIGIN; }
              catch { return false; }
            }}
            onOpenWindow={() => {}}
            onLoadEnd={() => setPageLoaded(true)}
            onMessage={(event) => {
              try {
                if (new URL(event.nativeEvent.url).origin !== CHAT_ORIGIN) return;
              } catch {
                return;
              }
              if (event.nativeEvent.data === 'afilli:retry-web-handoff') {
                requestFreshHandoff();
                return;
              }
              if (event.nativeEvent.data !== 'afilli:navigate-profile') return;
              router.replace('/profile');
            }}
            onHttpError={(event) => {
              if (event.nativeEvent.statusCode >= 500) {
                setError('Sohbet sunucusuna şu anda ulaşılamıyor. Yeniden deneyebilirsin.');
              }
            }}
            onError={() => setError('Sohbet yüklenemedi. Yeniden deneyebilirsin.')}
            style={styles.webview}
            testID="android-community-chat-webview"
          />
        ) : null}
      </View>

      {!welcomeVisible && (error || !handoffUrl || !pageLoaded) ? (
        <View style={[styles.status, { backgroundColor: palette.background }]}>
          {error ? (
            <>
              <Text style={[styles.statusTitle, { color: palette.cream }]}>Sohbet açılamadı</Text>
              <Text style={[styles.statusText, { color: palette.creamMuted }]}>{error}</Text>
              {needsSignIn ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Giriş yap ve sohbete dön"
                  testID="button-sign-in-android-web-chat"
                  onPress={openSignIn}
                  style={({ pressed }) => [styles.retry, { backgroundColor: palette.gold, opacity: pressed ? 0.75 : 1 }]}
                >
                  <Text style={[styles.retryText, { color: palette.background }]}>Giriş yap</Text>
                </Pressable>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Sohbeti yeniden dene"
                  testID="button-retry-android-web-chat"
                  onPress={requestFreshHandoff}
                  style={({ pressed }) => [styles.retry, { backgroundColor: palette.gold, opacity: pressed ? 0.75 : 1 }]}
                >
                  <Text style={[styles.retryText, { color: palette.background }]}>Yeniden dene</Text>
                </Pressable>
              )}
              <Pressable accessibilityRole="button" accessibilityLabel={from === 'messages' ? 'Mesajlara dön' : 'Geri dön'}
                testID="button-back-to-messages" onPress={goBack} style={styles.back}>
                <Feather name="arrow-left" size={16} color={palette.creamMuted} />
                <Text style={[styles.backText, { color: palette.creamMuted }]}>Geri dön</Text>
              </Pressable>
            </>
          ) : (
            <ActivityIndicator size="large" color={palette.goldLight} accessibilityLabel="Sohbet açılıyor" />
          )}
        </View>
      ) : null}

      {welcomeVisible ? (
        <View
          accessibilityRole="text"
          accessibilityLabel="Afilli sohbete hoş geldiniz"
          testID="android-chat-welcome"
          style={[styles.welcome, { backgroundColor: palette.background, paddingTop: insets.top, paddingBottom: insets.bottom }]}
        >
          <View style={[styles.welcomeMark, { borderColor: palette.gold }]}>
            <Feather name="message-circle" size={28} color={palette.goldLight} />
          </View>
          <Text style={[styles.welcomeText, { color: palette.cream }]}>Afilli sohbete hoş geldiniz</Text>
        </View>
      ) : null}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, overflow: 'hidden' },
  iosHeader: { minHeight: 48, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: 10 },
  iosBack: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8 },
  iosBackText: { fontSize: 14, fontWeight: '600' },
  webviewFrame: { flex: 1, minHeight: 0 },
  webview: { flex: 1, backgroundColor: 'transparent' },
  welcome: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  welcomeMark: { width: 62, height: 62, borderWidth: 1, borderRadius: 31, alignItems: 'center', justifyContent: 'center', marginBottom: 18 },
  welcomeText: { fontFamily: 'PlayfairDisplay_700Bold', fontSize: 23, lineHeight: 31, textAlign: 'center' },
  status: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28 },
  statusTitle: { fontFamily: 'PlayfairDisplay_700Bold', fontSize: 22, textAlign: 'center' },
  statusText: { marginTop: 10, fontSize: 14, lineHeight: 21, textAlign: 'center' },
  retry: { marginTop: 22, paddingHorizontal: 22, paddingVertical: 12, borderRadius: 24 },
  retryText: { fontWeight: '700', fontSize: 14 },
  back: { marginTop: 16, flexDirection: 'row', alignItems: 'center', gap: 7, padding: 8 },
  backText: { fontSize: 13, fontWeight: '600' },
});
