import React, { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { router, useLocalSearchParams } from 'expo-router';
import { useUpdateAccountPreferences } from '@workspace/api-client-react';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/hooks/useTheme';
import { F } from '@/components/ui';
import { FoilButton, MarbleBackground, Notice, TopBar, useKitStyles } from '@/components/profile/kit';
import { CountryPicker } from '@/components/locale/CountryPicker';
import { LanguagePicker } from '@/components/locale/LanguagePicker';
import { countryFromDeviceLocale, defaultLanguageForCountry, deviceLanguage, localeLanguageName, isSupportedCountry, isSupportedLanguage } from '@workspace/reader-core';
import type { SupportedLanguage } from '@workspace/reader-core';

export default function CountryLanguageScreen() {
  const auth = useAuth();
  const { magazine: P } = useTheme();
  const kit = useKitStyles();
  const params = useLocalSearchParams<{ from?: string }>();
  const [countryCode, setCountryCode] = useState(auth.countryCode ?? countryFromDeviceLocale());
  const [language, setLanguage] = useState<SupportedLanguage>(auth.preferredLanguage ?? deviceLanguage());
  const [languageTouched, setLanguageTouched] = useState(false);
  const [translationConsent, setTranslationConsent] = useState(auth.translationConsent);
  const [error, setError] = useState('');
  const savePreferences = useUpdateAccountPreferences();
  const isSettings = params.from === 'settings';
  const busy = savePreferences.isPending;

  useEffect(() => {
    if (auth.isLoaded && !auth.userId) router.replace('/sign-up');
  }, [auth.isLoaded, auth.userId]);

  const chooseCountry = (next: string) => {
    setCountryCode(next);
    if (!languageTouched) setLanguage(defaultLanguageForCountry(next));
  };
  const save = async () => {
    setError('');
    if (!auth.userId) { setError('Ülke ve dil ayarlarını kaydetmek için giriş yap.'); return; }
    if (!isSupportedCountry(countryCode)) { setError('Devam etmek için bir ülke seç.'); return; }
    if (!isSupportedLanguage(language)) { setError('Desteklenen bir görüntüleme dili seç.'); return; }
    try {
      await savePreferences.mutateAsync({
        data: { countryCode, preferredLanguage: language, translationConsent },
      });
      await auth.retry();
      router.replace(isSettings ? '/profile-settings' : '/');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Ülke ve dil ayarı kaydedilemedi. Yeniden dene.');
    }
  };

  if (!auth.isLoaded) return <View style={{ flex: 1, backgroundColor: P.background }} />;
  if (!auth.userId) return null;

  return (
    <View style={{ flex: 1, backgroundColor: P.background }}>
      <MarbleBackground />
      <TopBar back title={isSettings ? 'Ülke ve dil' : 'Hesabını ayarla'} />
      <View style={{ flex: 1, paddingHorizontal: 20, paddingTop: 18 }}>
        <Text style={{ color: P.text, fontFamily: F.serifBold, fontSize: 26, lineHeight: 33 }}>
          {isSettings ? 'Görüntüleme tercihleri' : 'Ülkeni ve dilini seç'}
        </Text>
        <Text style={{ color: P.muted, fontFamily: F.body, fontSize: 14, lineHeight: 21, marginTop: 8, marginBottom: 18 }}>
          Ülke varsayılan dili önerir; konumun otomatik tespit edilmez. Otomatik çeviri, aşağıdaki izin açıkken çalışır. İzin kapalıysa özgün dil gösterilir.
        </Text>
        <View style={{ gap: 12 }}>
          <CountryPicker value={countryCode} language={language} onChange={chooseCountry} />
          <LanguagePicker value={language} displayLanguage={language} onChange={(next) => { setLanguage(next); setLanguageTouched(true); }} />
        </View>
        <Text style={[kit.hint, { marginTop: 10 }]}>
          Önerilen dil: {countryCode && isSupportedCountry(countryCode) ? localeLanguageName(defaultLanguageForCountry(countryCode), language) : localeLanguageName(deviceLanguage(), language)}. Dil seçimini ülken değişse bile ayrıca koruyabilirsin.
        </Text>
        <Pressable
          testID="locale-translation-consent"
          accessibilityRole="checkbox"
          accessibilityState={{ checked: translationConsent }}
          onPress={() => setTranslationConsent(value => !value)}
          style={{ marginTop: 18, minHeight: 48, flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}
        >
          <View style={{
            width: 22, height: 22, borderRadius: 6, borderWidth: 1,
            borderColor: translationConsent ? P.gold : P.border,
            backgroundColor: translationConsent ? P.gold : P.card,
            alignItems: 'center', justifyContent: 'center', marginTop: 1,
          }}>
            {translationConsent ? <Text style={{ color: P.background, fontFamily: F.semi, fontSize: 14 }}>✓</Text> : null}
          </View>
          <Text style={[kit.hint, { flex: 1, color: P.text }]}>
            Ekran yazıları, kitaplar, profiller, bültenler, yorumlar, bildirimler ve mesajlar görüntüleme dilime çevrilsin diye içeriklerin Replit AI/OpenAI hizmetine gönderilmesini kabul ediyorum. Kaynak içerikler Afilli’de değiştirilmez; izni kapattığımda kayıtlı çeviri önbelleği silinir.
          </Text>
        </Pressable>
        {error ? <Notice tone="error" text={error} testID="locale-preferences-error" /> : null}
        <View style={{ flex: 1 }} />
        <FoilButton
          label={busy ? 'Kaydediliyor…' : isSettings ? 'Tercihleri kaydet' : 'Devam et'}
          icon="check"
          testID="locale-preferences-save"
          busy={busy}
          disabled={busy || !countryCode}
          onPress={() => void save()}
          style={{ flex: 0, marginBottom: 24 }}
        />
      </View>
    </View>
  );
}
