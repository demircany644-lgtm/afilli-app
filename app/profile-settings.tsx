import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { useQueryClient } from '@tanstack/react-query';
import { makeStyles, useTheme } from '@/hooks/useTheme';
import { Feather } from '@expo/vector-icons';
import { router } from 'expo-router';
import {
  getGetConversationsQueryKey, getGetDirectMessageBlocksQueryKey, getGetMyProfileQueryKey,
  useGetDirectMessageBlocks, useGetMyProfile, useSetDirectMessagePeerBlock,
} from '@workspace/api-client-react';
import { useCommunity } from '@/context/CommunityContext';
import { useApp } from '@/context/AppContext';
import { COLOR_THEMES, MAX_VOLUME, THEME_NAMES, useAppearance, type ThemeColorSet, type ThemeId } from '@/context/AppearanceContext';
import { F, tap } from '@/components/ui';
import { Sheet } from '@/components/bulletins/common';
import { FoilButton, MarbleBackground, Notice, TopBar, SectionLabel , useKitStyles } from '@/components/profile/kit';
import { DeleteAccountSheet, DeletionCleanupNotice } from '@/components/profile/DeleteAccount';
import { useAuth } from '@/context/AuthContext';
import { go, scoped, useOwnerGuard, withIdentity } from '@/components/profile/hooks';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';

function Row({ icon, label, sub, onPress, testID, danger }: { icon: keyof typeof Feather.glyphMap; label: string; sub?: string; onPress: () => void; testID: string; danger?: boolean }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={() => { tap(); onPress(); }}
      style={({ pressed }) => [st.row, { backgroundColor: pressed ? P.input : 'transparent' }]}>
      <Feather name={icon} size={18} color={danger ? P.danger : P.gold} />
      <View style={{ flex: 1 }}>
        <Text style={[st.label, danger && { color: P.danger }]}>{label}</Text>
        {sub ? <Text style={st.sub}>{sub}</Text> : null}
      </View>
      <Feather name="chevron-right" size={18} color={P.muted} />
    </Pressable>
  );
}

function Choice({ label, sub, selected, onPress, testID }: { label: string; sub: string; selected: boolean; onPress: () => void; testID: string }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  return (
    <Pressable testID={testID} accessibilityRole="radio" accessibilityState={{ selected, checked: selected }} aria-checked={selected} accessibilityLabel={label} onPress={() => { tap(); onPress(); }}
      style={({ pressed }) => [st.row, { backgroundColor: pressed ? P.input : 'transparent' }]}>
      <View style={[st.radio, selected && { borderColor: P.gold }]}>{selected ? <View style={st.radioDot} /> : null}</View>
      <View style={{ flex: 1 }}>
        <Text style={st.label}>{label}</Text>
        <Text style={st.sub}>{sub}</Text>
      </View>
    </Pressable>
  );
}

function AppearanceSection() {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const k = useKitStyles();
  const a = useAppearance();
  const [colorDraft, setColorDraft] = useState<ThemeColorSet>(a.colors);
  const [colorError, setColorError] = useState('');
  const pct = Math.round(a.volume * 100);
  const colorLabels: Record<keyof ThemeColorSet, string> = {
    primary: 'Ana renk', secondary: 'İkincil renk', background: 'Sayfa zemini', surface: 'Yüzey',
    card: 'Kart', text: 'Yazı', muted: 'İkincil yazı', border: 'Kenarlık', success: 'Başarı',
    tabActive: 'Etkin alt menü', tabInactive: 'Pasif alt menü',
  };
  useEffect(() => {
    setColorDraft(a.colors);
    setColorError('');
  }, [a.themeSettings.themeId, a.themeSettings.mode, a.themeSettings.version]);
  const steps = [0.03, 0.06, 0.09, 0.12, 0.15];
  const themes: { id: ThemeId; sub: string }[] = [
    { id: 'classic', sub: 'Krem kağıt, sade ve aydınlık' },
    { id: 'lava', sub: 'Siyah lav, canlı alevler, kor kıvılcımları' },
  ];
  return (<>
    <SectionLabel>Tema Rengi</SectionLabel>
    <Text style={[st.sub, { marginHorizontal: 20, marginTop: -6, marginBottom: 10 }]}>Uygulama rengini seç</Text>
    <View style={[k.card, st.swatchCard]} accessibilityRole="radiogroup" accessibilityLabel="Tema Rengi" testID="settings-theme-colors">
      {COLOR_THEMES.map((c) => {
        const on = a.theme === c.id;
        return (
          <Pressable key={c.id} testID={'settings-theme-color-' + c.id} accessibilityRole="radio" accessibilityLabel={c.label}
            accessibilityState={{ checked: on, selected: on }} aria-checked={on} aria-label={c.label}
            onPress={() => { tap(); a.setTheme(c.id); }} style={({ pressed }) => [st.swatchItem, { opacity: pressed ? 0.75 : 1 }]}>
            <View style={[st.swatchRing, { borderColor: on ? P.gold : 'transparent' }]}>
              <View style={[st.swatch, { backgroundColor: c.swatch }]}>
                {on ? <Feather name="check" size={20} color={c.dark ? '#FFF8EC' : '#2B211B'} /> : null}
              </View>
            </View>
            <Text numberOfLines={2} style={[st.swatchLabel, on && { fontFamily: F.semi, color: P.text }]}>{c.label}</Text>
          </Pressable>
        );
      })}
    </View>
    <SectionLabel>Görünüm / Efekt</SectionLabel>
    {a.loadError ? <Notice tone="error" text={a.loadError + ' Varsayılan tema gösteriliyor.'} testID="settings-appearance-load-error" /> : null}
    {a.saveError ? <Notice tone="error" text={a.saveError} action={{ label: 'Tekrar dene', onPress: a.retrySave }} testID="settings-appearance-save-error" /> : null}
    <View style={k.card} accessibilityRole="radiogroup">
      {!a.ready ? <View style={st.row}><Text style={st.sub}>Görünüm ayarı yükleniyor...</Text></View> : null}
      {themes.map((t) => <Choice key={t.id} testID={'settings-theme-' + t.id} label={THEME_NAMES[t.id]} sub={t.sub} selected={a.theme === t.id} onPress={() => a.setTheme(t.id)} />)}
    </View>
    <SectionLabel>Renk modu</SectionLabel>
    <View style={[k.card, { flexDirection: 'row', gap: 10, padding: 12 }]} accessibilityRole="radiogroup" accessibilityLabel="Renk modu">
      {(['light', 'dark'] as const).map((mode) => {
        const selected = a.mode === mode;
        return <Pressable key={mode} testID={`settings-theme-mode-${mode}`} accessibilityRole="radio"
          accessibilityState={{ checked: selected, selected }} onPress={() => { tap(); a.setMode(mode); }}
          style={({ pressed }) => [{ flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 12,
            borderWidth: 1, borderColor: selected ? P.gold : P.border, backgroundColor: selected ? P.gold : 'transparent',
            opacity: pressed ? 0.78 : 1 }]}>
          <Text style={{ fontFamily: F.semi, color: selected ? P.onAccent : P.text }}>{mode === 'light' ? 'Açık' : 'Koyu'}</Text>
        </Pressable>;
      })}
    </View>
    <Text style={[st.sub, { marginHorizontal: 20, marginTop: 8 }]} accessibilityLiveRegion="polite">
      {a.syncStatus === 'saved' ? 'Tema hesabına kaydedildi.' : a.syncStatus === 'pending' ? 'Tema diğer cihazlarla eşitleniyor…' : a.syncStatus === 'offline' ? 'Çevrimdışı: tema bu cihazda saklandı, bağlantı gelince eşitlenecek.' : 'Tema eşitlenemedi; yeniden dene.'}
    </Text>
    <SectionLabel>Özel renkler</SectionLabel>
    <View style={[k.card, { padding: 14, gap: 10 }]} testID="settings-theme-custom-colors">
      <Text style={st.sub}>Her rengi #RRGGBB biçiminde düzenleyebilirsin. Değişiklikler hesabınla eşitlenir.</Text>
      {(Object.keys(colorLabels) as (keyof ThemeColorSet)[]).map((key) => (
        <View key={key} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Text style={[st.label, { flex: 1 }]}>{colorLabels[key]}</Text>
          <TextInput testID={`settings-theme-custom-${key}`} accessibilityLabel={colorLabels[key]}
            value={colorDraft[key]} maxLength={7} autoCapitalize="characters"
            onChangeText={(value) => setColorDraft((current) => ({ ...current, [key]: value }))}
            style={{ minWidth: 110, minHeight: 42, borderWidth: 1, borderColor: P.border, borderRadius: 10,
              paddingHorizontal: 10, color: P.text, backgroundColor: P.input, textAlign: 'center' }} />
        </View>
      ))}
      {colorError ? <Text style={{ color: P.danger }} accessibilityLiveRegion="polite">{colorError}</Text> : null}
      <FoilButton variant="outline" label="Özel renkleri uygula" testID="settings-theme-custom-apply"
        onPress={() => {
          const invalid = Object.values(colorDraft).some((value) => !/^#[0-9a-f]{6}$/i.test(value));
          if (invalid) { setColorError('Her renk #RRGGBB biçiminde olmalı.'); return; }
          setColorError('');
          a.setThemeColors(colorDraft);
        }} />
    </View>
    {a.isLava ? (<>
      <SectionLabel>Alev Sesi</SectionLabel>
      <View style={k.card}>
        <Pressable testID="settings-flame-sound" accessibilityRole="switch" accessibilityState={{ checked: a.sound }} accessibilityLabel={'Alev Sesi: ' + (a.sound ? 'Açık' : 'Kapalı')}
          onPress={() => { tap(); a.setSound(!a.sound); }} style={({ pressed }) => [st.row, { backgroundColor: pressed ? P.input : 'transparent' }]}>
          <Feather name={a.sound ? 'volume-1' : 'volume-x'} size={18} color={P.gold} />
          <View style={{ flex: 1 }}>
            <Text style={st.label}>Alev Sesi: {a.sound ? 'Açık' : 'Kapalı'}</Text>
            <Text style={st.sub}>Çok hafif odun çıtırtısı, döngüde çalar</Text>
          </View>
          <View style={[st.sw, a.sound && { backgroundColor: P.gold }]}><View style={[st.knob, a.sound && { alignSelf: 'flex-end' }]} /></View>
        </Pressable>
        {a.sound ? (
          <View style={[st.row, { flexDirection: 'column', alignItems: 'stretch' }]}>
            <Text style={st.label}>Ses Seviyesi: %{pct}</Text>
            <View style={st.steps} accessibilityRole="adjustable" accessibilityLabel={'Ses seviyesi yüzde ' + pct}
              accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
              onAccessibilityAction={(e) => a.setVolume(a.volume + (e.nativeEvent.actionName === 'increment' ? 0.03 : -0.03))}>
              {steps.map((v) => (
                <Pressable key={v} testID={'settings-volume-' + Math.round(v * 100)} accessibilityLabel={'Yüzde ' + Math.round(v * 100)} hitSlop={6}
                  onPress={() => { tap(); a.setVolume(v); }} style={[st.step, { height: 10 + v * 140, backgroundColor: v <= a.volume + 0.001 ? P.gold : P.input }]} />
              ))}
            </View>
            <Text style={st.sub}>En fazla %{Math.round(MAX_VOLUME * 100)}. Uygulama arka plana geçince ses durur.</Text>
            <Text testID="settings-sound-state" style={[st.sub, a.soundState === 'error' && { color: P.danger }]}>
              {a.soundState === 'playing' ? 'Ses çalıyor.' : a.soundState === 'loading' ? 'Ses hazırlanıyor...' : a.soundState === 'blocked' ? 'Tarayıcı sesi otomatik başlatmaya izin vermedi.' : a.soundState === 'error' ? 'Ses çalınamadı' + (a.soundError ? ': ' + a.soundError : '.') : a.active ? '' : 'Uygulama arka planda; ses duraklatıldı.'}
            </Text>
            {a.soundState === 'blocked' || a.soundState === 'error' ? <FoilButton variant="outline" icon="play" label="Sesi başlat" testID="settings-sound-retry" onPress={a.retrySound} style={{ flex: 0, marginTop: 8 }} /> : null}
          </View>
        ) : null}
      </View>
      <Text style={[st.sub, { marginHorizontal: 20, marginTop: 8 }]}>
        {a.reduceMotion ? 'Hareketi azalt açık: alevler durağan gösteriliyor.' : a.lowPower === true ? 'Düşük güç modu algılandı: animasyonlar yavaşlatıldı.' : a.lowPower === null ? 'Bu cihazda düşük güç modu algılanamıyor; animasyonlar hafif tutuluyor.' : 'Animasyonlar hafif ve yavaş çalışır.'}
      </Text>
    </>) : null}
  </>);
}

function EmailVerificationSection({ auth, userId }: { auth: ReturnType<typeof useAuth>; userId: string }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const k = useKitStyles();
  const [challenge, setChallenge] = useState<{ ownerId: string; challengeId: string } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState('');
  const [error, setError] = useState('');
  const lock = useRef(false);
  const ownedChallenge = challenge?.ownerId === userId ? challenge : null;

  const run = async (action: () => Promise<{ challengeId: string; message: string; emailSent: boolean }>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true); setError(''); setInfo('');
    try {
      const next = await action();
      setChallenge({ ownerId: userId, challengeId: next.challengeId });
      setCode('');
      setInfo(next.message);
      if (!next.emailSent) setError('E-posta gönderilemedi. Biraz sonra yeniden göndermeyi dene.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Doğrulama kodu gönderilemedi. Yeniden dene.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const verify = async () => {
    if (!ownedChallenge || code.length !== 6 || lock.current) return;
    lock.current = true;
    setBusy(true); setError(''); setInfo('');
    try {
      await auth.verifyEmail(ownedChallenge.challengeId, code);
      setChallenge(null);
      setCode('');
      setInfo('E-posta adresin doğrulandı. Doğrulama gerektiren özellikler artık kullanılabilir.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Kod doğrulanamadı. Kontrol edip yeniden dene.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  return (<>
    <SectionLabel>E-posta doğrulaması</SectionLabel>
    <View style={[k.card, { padding: 16, gap: 10 }]} testID="settings-email-verification">
      <Text style={st.label}>{auth.email ?? 'E-posta adresin'}</Text>
      <Text testID="settings-email-verification-status" style={[st.sub, { color: auth.emailVerified ? P.gold : P.muted }]}>
        {auth.emailVerified ? 'E-posta adresi doğrulandı.' : 'E-posta adresi henüz doğrulanmadı.'}
      </Text>
      {!auth.emailVerified ? <>
        <Text style={st.sub}>Doğrulama kodu isteyebilir, e-postadaki 6 haneli kodu buraya girebilirsin. Kayıt ve oturum açma bu adıma bağlı değildir.</Text>
        {ownedChallenge ? <>
          {info ? <Text testID="settings-email-verification-info" style={st.sub}>{info}</Text> : null}
          <TextInput
            value={code}
            onChangeText={(value) => setCode(value.replace(/\D/g, '').slice(0, 6))}
            keyboardType="number-pad"
            autoComplete="one-time-code"
            textContentType="oneTimeCode"
            maxLength={6}
            editable={!busy}
            accessibilityLabel="6 haneli e-posta doğrulama kodu"
            placeholder="000000"
            placeholderTextColor={P.muted}
            style={{ minHeight: 48, borderWidth: 1, borderColor: P.border, borderRadius: 12, backgroundColor: P.input, color: P.text, fontFamily: F.body, fontSize: 18, letterSpacing: 5, textAlign: 'center', paddingHorizontal: 14 }}
            testID="settings-email-verification-code"
          />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <FoilButton label="Kodu doğrula" icon="check" testID="settings-email-verification-submit" busy={busy} disabled={code.length !== 6} onPress={() => void verify()} style={{ flex: 1 }} />
            <FoilButton variant="outline" label="Yeniden gönder" icon="refresh-cw" testID="settings-email-verification-resend" busy={busy} disabled={busy} onPress={() => void run(() => auth.resendEmailVerification(ownedChallenge.challengeId))} style={{ flex: 1 }} />
          </View>
        </> : <FoilButton label="Doğrulama kodu iste" icon="mail" testID="settings-email-verification-request" busy={busy} onPress={() => void run(auth.requestEmailVerification)} style={{ flex: 0 }} />}
        {error ? <Text accessibilityRole="alert" testID="settings-email-verification-error" style={[st.sub, { color: P.danger }]}>{error}</Text> : null}
      </> : null}
      {auth.emailVerified && info ? <Text testID="settings-email-verification-info" style={st.sub}>{info}</Text> : null}
    </View>
  </>);
}

function EmailChangeSection({ auth, userId }: { auth: ReturnType<typeof useAuth>; userId: string }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const k = useKitStyles();
  const [challenge, setChallenge] = useState<{ ownerId: string; challengeId: string } | null>(null);
  const [newEmail, setNewEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState('');
  const [error, setError] = useState('');
  const lock = useRef(false);
  const ownedChallenge = challenge?.ownerId === userId ? challenge : null;

  const start = async () => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true); setError(''); setInfo('');
    try {
      const result = await auth.requestEmailChange(newEmail, password);
      setChallenge({ ownerId: userId, challengeId: result.challengeId });
      setCode('');
      setPassword('');
      setInfo(result.message);
      if (!result.emailSent) setError('E-posta gönderilemedi. Süre dolmadan yeniden göndermeyi dene.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'E-posta değişikliği başlatılamadı. Bilgilerini kontrol et.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const resend = async () => {
    if (!ownedChallenge || lock.current) return;
    lock.current = true;
    setBusy(true); setError(''); setInfo('');
    try {
      const result = await auth.resendEmailChange(ownedChallenge.challengeId);
      setCode('');
      setInfo(result.message);
      if (!result.emailSent) setError('E-posta gönderilemedi. Biraz sonra yeniden dene.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Yeni kod gönderilemedi. Şifrenle yeni bir istek başlat.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const verify = async () => {
    if (!ownedChallenge || code.length !== 6 || lock.current) return;
    lock.current = true;
    setBusy(true); setError(''); setInfo('');
    try {
      await auth.verifyEmailChange(ownedChallenge.challengeId, code);
      setChallenge(null);
      setNewEmail('');
      setCode('');
      setInfo('Yeni e-posta adresin doğrulandı. Güvenlik için diğer oturumların kapatıldı; bu cihazda yeni oturum açtın.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Kod doğrulanamadı. Mevcut e-posta adresin değiştirilmedi.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  return (<>
    <SectionLabel>E-posta adresini değiştir</SectionLabel>
    <View style={[k.card, { padding: 16, gap: 10 }]} testID="settings-email-change">
      <Text style={st.label}>Mevcut adres: {auth.email ?? '—'}</Text>
      <Text style={st.sub}>Yeni adres, gönderdiğimiz kod doğrulanana kadar hesabında etkinleşmez. Değişikliği başlatmak için mevcut şifren gerekir. Doğrulama tamamlanınca diğer cihazlardaki oturumlar kapatılır.</Text>
      {info ? <Text testID="settings-email-change-info" style={st.sub}>{info}</Text> : null}
      {!ownedChallenge ? <>
        <TextInput
          value={newEmail}
          onChangeText={setNewEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          editable={!busy}
          accessibilityLabel="Yeni e-posta adresi"
          placeholder="Yeni e-posta adresi"
          placeholderTextColor={P.muted}
          style={{ minHeight: 48, borderWidth: 1, borderColor: P.border, borderRadius: 12, backgroundColor: P.input, color: P.text, fontFamily: F.body, fontSize: 15, paddingHorizontal: 14 }}
          testID="settings-email-change-address"
        />
        <TextInput
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoCapitalize="none"
          editable={!busy}
          accessibilityLabel="Mevcut hesap şifresi"
          placeholder="Mevcut şifren"
          placeholderTextColor={P.muted}
          style={{ minHeight: 48, borderWidth: 1, borderColor: P.border, borderRadius: 12, backgroundColor: P.input, color: P.text, fontFamily: F.body, fontSize: 15, paddingHorizontal: 14 }}
          testID="settings-email-change-password"
        />
        <FoilButton label="Doğrulama kodu gönder" icon="mail" testID="settings-email-change-request" busy={busy}
          disabled={!newEmail.trim() || !password} onPress={() => void start()} style={{ flex: 0 }} />
      </> : <>
        <Text style={st.sub}>Kod yalnızca yeni adresine gönderildi. Mevcut adresin, kod doğrulanana kadar kullanılmaya devam eder.</Text>
        <TextInput
          value={code}
          onChangeText={(value) => setCode(value.replace(/\D/g, '').slice(0, 6))}
          keyboardType="number-pad"
          autoComplete="one-time-code"
          textContentType="oneTimeCode"
          maxLength={6}
          editable={!busy}
          accessibilityLabel="E-posta değişikliği için 6 haneli kod"
          placeholder="000000"
          placeholderTextColor={P.muted}
          style={{ minHeight: 48, borderWidth: 1, borderColor: P.border, borderRadius: 12, backgroundColor: P.input, color: P.text, fontFamily: F.body, fontSize: 18, letterSpacing: 5, textAlign: 'center', paddingHorizontal: 14 }}
          testID="settings-email-change-code"
        />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <FoilButton label="E-postayı doğrula" icon="check" testID="settings-email-change-verify" busy={busy} disabled={code.length !== 6} onPress={() => void verify()} style={{ flex: 1 }} />
          <FoilButton variant="outline" label="Yeniden gönder" icon="refresh-cw" testID="settings-email-change-resend" busy={busy} disabled={busy} onPress={() => void resend()} style={{ flex: 1 }} />
          <FoilButton variant="outline" label="Yeni istek başlat" icon="edit-2" testID="settings-email-change-restart" busy={busy} disabled={busy} onPress={() => {
            setChallenge(null); setCode(''); setInfo(''); setError('');
          }} style={{ flex: 0 }} />
        </View>
      </>}
      {error ? <Text accessibilityRole="alert" testID="settings-email-change-error" style={[st.sub, { color: P.danger }]}>{error}</Text> : null}
    </View>
  </>);
}

function DirectMessageBlocksSection({ userId, ready }: { userId: string; ready: boolean }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const k = useKitStyles();
  const queryClient = useQueryClient();
  const alive = useOwnerGuard(userId);
  const [search, setSearch] = useState('');
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const blocksKey = scoped(getGetDirectMessageBlocksQueryKey(), userId);
  const conversationsKey = scoped(getGetConversationsQueryKey(), userId);
  const blocks = useGetDirectMessageBlocks({
    query: { enabled: ready, queryKey: blocksKey, retry: false, refetchOnMount: 'always' },
  });
  const removeBlock = useSetDirectMessagePeerBlock();
  const items = blocks.data ?? [];
  const filtered = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase('tr-TR');
    return items.filter(item => item.nickname.toLocaleLowerCase('tr-TR').includes(needle));
  }, [items, search]);

  const remove = async (peerId: string, nickname: string) => {
    if (!alive() || removingId) return;
    setRemovingId(peerId);
    setError('');
    setNotice('');
    try {
      await removeBlock.mutateAsync({ peerId, data: { blocked: false } });
      if (!alive()) return;
      setNotice(`Kendi mesaj engelin kaldırıldı. Karşı tarafın engeli varsa devam eder. Sohbet geçmişi değişmedi.`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: blocksKey }),
        queryClient.invalidateQueries({ queryKey: conversationsKey }),
      ]);
    } catch {
      if (alive()) setError('Engel kaldırılamadı. Bağlantını kontrol edip yeniden dene.');
    } finally {
      if (alive()) setRemovingId(null);
    }
  };

  return (
    <>
      <SectionLabel>Özel mesaj engelleri</SectionLabel>
      <View style={[k.card, { paddingHorizontal: 16, paddingVertical: 14 }]} testID="settings-direct-message-blocks">
        <Text style={st.sub}>Yalnızca senin engellediğin kişiler listelenir. Engeli kaldırmak sohbet geçmişini veya okunmamış durumunu değiştirmez.</Text>
        {notice ? <Notice tone="info" text={notice} testID="settings-direct-message-block-notice" /> : null}
        {error ? <Notice tone="error" text={error} testID="settings-direct-message-block-error" /> : null}
        {blocks.isLoading ? <Text style={st.sub} testID="settings-direct-message-blocks-loading">Engel listesi yükleniyor…</Text>
          : blocks.isError && !blocks.data ? <Notice tone="error" text="Engel listesi alınamadı." action={{ label: 'Yeniden yükle', onPress: () => void blocks.refetch() }} testID="settings-direct-message-blocks-error" />
            : !items.length ? <Text style={st.sub} testID="settings-direct-message-blocks-empty">Engellediğin kimse yok.</Text>
              : <>
                {blocks.isRefetchError ? <Notice tone="error" text="Liste güncellenemedi; görünen kayıtlar korunuyor." testID="settings-direct-message-blocks-refresh-error" /> : null}
                <View style={st.blockSearch}>
                  <Feather name="search" size={16} color={P.muted} />
                  <TextInput
                    value={search}
                    onChangeText={setSearch}
                    placeholder="Engellenen kişileri ara"
                    placeholderTextColor={P.muted}
                    accessibilityLabel="Engellenen kişileri ara"
                    testID="settings-direct-message-blocks-search"
                    style={st.blockSearchInput}
                  />
                </View>
                {filtered.length ? filtered.map(item => (
                  <View key={item.peerId} style={st.blockRow} testID={`settings-direct-message-block-${item.peerId}`}>
                    <Feather name="user-x" size={18} color={P.danger} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text numberOfLines={1} style={st.blockName}>{item.nickname}</Text>
                      <Text style={st.blockSub}>Senin engelin etkin</Text>
                    </View>
                    <Pressable
                      testID={`settings-direct-message-unblock-${item.peerId}`}
                      accessibilityRole="button"
                      accessibilityLabel={`${item.nickname} için özel mesaj engelini kaldır`}
                      disabled={!!removingId}
                      onPress={() => {
                        tap();
                        Alert.alert('Engeli kaldır?', `Yalnızca senin koyduğun engel kalkar. ${item.nickname} sana engel koyduysa o engel devam eder. Sohbet geçmişi ve okunmamış durumu değişmez.`, [
                          { text: 'Vazgeç', style: 'cancel' },
                          { text: 'Engeli kaldır', style: 'destructive', onPress: () => void remove(item.peerId, item.nickname) },
                        ]);
                      }}
                      style={({ pressed }) => [st.unblockAction, { opacity: pressed || removingId === item.peerId ? 0.65 : 1 }]}
                    >
                      <Feather name="user-check" size={15} color={P.gold} />
                      <Text style={st.unblockText}>{removingId === item.peerId ? 'Kaldırılıyor…' : 'Engeli kaldır'}</Text>
                    </Pressable>
                  </View>
                )) : <Text style={st.sub} testID="settings-direct-message-blocks-no-results">Bu aramada engellenen kişi yok.</Text>}
              </>}
      </View>
    </>
  );
}

function ProfileSettings() {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const k = useKitStyles();
  const { ready, userId, person, signOut } = useCommunity();
  const { legacyAvailable, importLocalData, storageError, retryLoad } = useApp();
  const me = useGetMyProfile({ query: { enabled: ready && !!userId, queryKey: scoped(getGetMyProfileQueryKey(), userId) } });
  const alive = useOwnerGuard(userId);
  const mine = ready && me.data && me.data.id === userId ? me.data : undefined;
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [imported, setImported] = useState<{ name: string; bio: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [deletionOpen, setDeletionOpen] = useState(false);
  const auth = useAuth();
  const { role } = auth;
  const canManage = role === 'operator' || role === 'admin' || role === 'management' || role === 'superadmin';

  const doImport = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await importLocalData();
      if (!alive()) return;
      setImported(r);
      setConfirm(false);
    } catch { if (alive()) setErr('Eski veriler aktarılamadı. Cihazdaki veriler silinmedi; tekrar dene.'); }
    finally { if (alive()) setBusy(false); }
  };
  const leave = async (thenSignIn: boolean) => {
    setSigningOut(true); setErr(null);
    try { await signOut(thenSignIn ? '/sign-in' : '/profile'); if (thenSignIn) router.replace('/sign-in'); else router.replace('/profile'); }
    catch (error) {
      setErr(error instanceof Error ? error.message : 'Çıkış yapılamadı. İnternet bağlantısını kontrol edip yeniden dene.');
    }
    finally { setSigningOut(false); }
  };

  return (
    <View style={{ flex: 1, backgroundColor: P.background }}>
      <MarbleBackground />
      <KeyboardAwareScrollViewCompat contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled" bottomOffset={60}>
        <TopBar back title="Ayarlar" />
        <DeletionCleanupNotice />
        {err ? <Notice tone="error" text={err} testID="settings-error" /> : null}

        <SectionLabel>Hesap</SectionLabel>
        <View style={k.card}>
          {userId ? (<>
            <View style={st.row}>
              <Feather name="user" size={18} color={P.gold} />
              <View style={{ flex: 1 }}>
                <Text style={st.label}>{mine?.nickname ?? (ready ? person?.nickname : undefined) ?? 'Hesabın'}</Text>
                <Text style={st.sub}>{mine ? '@' + mine.handle : 'Oturum açık'}{role === 'superadmin' ? '  ·  En Üst Yetkili' : role === 'management' ? '  ·  Yönetim' : role === 'admin' ? '  ·  Yönetici' : role === 'operator' ? '  ·  Operatör' : role === 'master' ? '  ·  Master' : role === 'vip' ? '  ·  VIP' : ''}</Text>
              </View>
            </View>
            <Row icon="globe" label="Ülke ve dil" sub="Görüntüleme dili ve otomatik çeviri" testID="settings-locale"
              onPress={() => go('/country-language?from=settings')} />
            <Row icon="edit-2" label="Profili Düzenle" testID="settings-edit-profile" onPress={() => go('/profile-edit')} />
            <Row icon="repeat" label="Hesap değiştir" sub="Çıkış yapıp başka bir hesapla gir" testID="settings-switch-account" onPress={() => leave(true)} />
            <Row icon="log-out" label={signingOut ? 'Çıkış yapılıyor...' : 'Çıkış yap'} testID="settings-sign-out" danger onPress={() => leave(false)} />
          </>) : (<>
            <Row icon="log-in" label="Giriş yap" sub="Profilin ve mesajların hesabınla eşitlenir" testID="settings-sign-in" onPress={() => go('/sign-in')} />
            <Row icon="user-plus" label="Hesap oluştur" testID="settings-sign-up" onPress={() => go('/sign-up')} />
          </>)}
        </View>
        {userId ? <EmailVerificationSection auth={auth} userId={userId} /> : null}
        {userId ? <EmailChangeSection auth={auth} userId={userId} /> : null}

        <AppearanceSection />

        <SectionLabel>Gizlilik ve bilgilendirme</SectionLabel>
        {userId ? <DirectMessageBlocksSection userId={userId} ready={ready} /> : null}
        {userId ? <>
          <SectionLabel>Şikayet ve Öneriler</SectionLabel>
          <View style={k.card}>
            <Row icon="alert-circle" label="Şikayet Bildir" sub="Yaşadığın sorunu bize ilet" testID="settings-feedback-complaint"
              onPress={() => router.push({ pathname: '/feedback', params: { type: 'complaint' } } as never)} />
            <Row icon="send" label="Öneri Gönder" sub="Afilli için geliştirme fikrini paylaş" testID="settings-feedback-suggestion"
              onPress={() => router.push({ pathname: '/feedback', params: { type: 'suggestion' } } as never)} />
          </View>
        </> : null}
        <View style={k.card}>
          <Row icon="info" label="Yazar sohbeti gizliliği" sub="Misafir lakabı ve ortak oda bilgisi"
            testID="settings-writer-chat-info" onPress={() => go('/writer-chat-info')} />
        </View>

        <SectionLabel>Bu cihazdaki veriler</SectionLabel>
        <View style={[k.card, { padding: 16, gap: 10 }]}>
          {storageError ? (<>
            <Text style={[st.sub, { color: P.danger }]}>{storageError}</Text>
            <FoilButton variant="outline" label="Yeniden yükle" icon="refresh-cw" testID="settings-storage-retry" onPress={retryLoad} style={{ flex: 0 }} />
          </>) : null}
          {imported ? (<>
            <Text style={st.label}>Eski verilerin bu hesaba aktarıldı.</Text>
            {imported.name || imported.bio ? (<>
              <Text style={st.sub}>Eski adın "{imported.name}"{imported.bio ? ' ve tanıtımın' : ''} profiline otomatik yazılmadı. İstersen düzenleyicide gözden geçirip kaydedebilirsin.</Text>
              <FoilButton label="Profil düzenleyicide kullan" icon="edit-2" testID="settings-import-prefill"
                onPress={() => router.push({ pathname: '/profile-edit', params: { prefillName: imported.name, prefillBio: imported.bio } } as never)} style={{ flex: 0 }} />
            </>) : null}
          </>) : legacyAvailable && userId ? (<>
            <Text style={st.label}>Bu cihazda hesapsız kullanılan eski Afilli verileri var.</Text>
            <Text style={st.sub}>Kitaplık ilerlemen, kayıtların ve taslakların yalnızca sen onaylarsan bu hesaba aktarılır.</Text>
            <FoilButton label="Eski verileri bu hesaba aktar" icon="download" testID="settings-import" onPress={() => setConfirm(true)} style={{ flex: 0 }} />
          </>) : legacyAvailable ? (
            <Text style={st.sub}>Bu cihazda eski veriler var. Aktarmak için önce giriş yap.</Text>
          ) : (
            <Text style={st.sub}>Kitaplık, kayıtlar ve taslaklar bu cihazda hesabına göre ayrı saklanır. Aktarılacak eski veri yok.</Text>
          )}
        </View>

        {userId ? (<>
          <SectionLabel>Hesabı sil</SectionLabel>
          <View style={k.card}>
            <Row icon="trash-2" label="Hesabımı kalıcı olarak sil" sub="Kitapların, gönderilerin ve sohbetlerin geri alınamaz biçimde silinir" testID="settings-delete-account" danger onPress={() => setDeletionOpen(true)} />
          </View>
        </>) : null}

        {canManage ? (<>
          <SectionLabel>Yönetim</SectionLabel>
          <View style={k.card}>
            <Row icon="shield" label="Yönetim paneli" sub={role === 'operator' ? 'Görevleri görüntüle ve yönet' : 'Yönetim alanları, hesaplar, içerik ve geçmiş'} testID="settings-admin-panel" onPress={() => go('/admin')} />
            {role !== 'operator' ? <Row icon="instagram" label="Instagram Linki" sub="Uygulamanın ortak Instagram hesabı" testID="settings-admin" onPress={() => go('/social-admin')} /> : null}
          </View>
        </>) : null}

      </KeyboardAwareScrollViewCompat>
      <Sheet visible={confirm} onClose={() => { if (!busy) setConfirm(false); }} title="Eski verileri aktar" testID="settings-import-sheet">
        <View style={{ padding: 18, gap: 12 }}>
          <Text style={st.sub}>Bu cihazdaki eski kitaplık ilerlemesi, kayıtlar ve taslaklar şu anki hesabına bağlanacak. Adın ve tanıtımın otomatik değiştirilmez.</Text>
          <FoilButton label="Aktar" icon="download" testID="settings-import-confirm" busy={busy} onPress={doImport} style={{ flex: 0 }} />
          <FoilButton variant="outline" label="Vazgeç" testID="settings-import-cancel" disabled={busy} onPress={() => setConfirm(false)} style={{ flex: 0 }} />
        </View>
      </Sheet>
      {userId ? <DeleteAccountSheet visible={deletionOpen} onClose={() => setDeletionOpen(false)} /> : null}
    </View>
  );
}

const useStStyles = makeStyles((t) => {
  const { magazine: P } = t;
  return StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 58, paddingHorizontal: 16, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: P.border },
  label: { fontFamily: F.semi, fontSize: 15, color: P.text },
  swatchCard: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 8, paddingVertical: 14 },
  swatchItem: { flex: 1, alignItems: 'center', gap: 6, minWidth: 0 },
  swatchRing: { width: 54, height: 54, borderRadius: 27, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  swatch: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'rgba(120,100,80,0.35)' },
  swatchLabel: { fontFamily: F.med, fontSize: 11.5, lineHeight: 15, color: P.muted, textAlign: 'center' },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: P.border, alignItems: 'center', justifyContent: 'center' },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: P.gold },
  sw: { width: 44, height: 26, borderRadius: 13, backgroundColor: P.input, padding: 3, justifyContent: 'center' },
  knob: { width: 20, height: 20, borderRadius: 10, backgroundColor: P.card },
  steps: { flexDirection: 'row', alignItems: 'flex-end', gap: 10, marginTop: 10, marginBottom: 6, height: 34 },
  step: { flex: 1, borderRadius: 4 },
  sub: { fontFamily: F.body, fontSize: 13, lineHeight: 19, color: P.muted, marginTop: 2 },
  blockSearch: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 9, marginTop: 12, paddingHorizontal: 12, borderWidth: 1, borderColor: P.border, borderRadius: 12, backgroundColor: P.input },
  blockSearchInput: { minWidth: 0, flex: 1, paddingVertical: 8, color: P.text, fontFamily: F.body, fontSize: 14 },
  blockRow: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: P.border },
  blockName: { fontFamily: F.semi, fontSize: 14, color: P.text },
  blockSub: { marginTop: 2, fontFamily: F.body, fontSize: 11, color: P.muted },
  unblockAction: { minHeight: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: 8 },
  unblockText: { fontFamily: F.semi, fontSize: 11, color: P.gold },
  });
});

export default withIdentity(ProfileSettings);
