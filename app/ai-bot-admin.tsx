import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { useQueryClient } from '@tanstack/react-query';
import { Feather } from '@expo/vector-icons';
import {
  getGetAdminAfilliBotSettingsQueryKey, useGetAdminAfilliBotSettings, useUpdateAdminAfilliBotSettings,
  type AfilliBotSettingsInput,
} from '@workspace/api-client-react';
import { useAuth } from '@/context/AuthContext';
import { useCommunity } from '@/context/CommunityContext';
import { makeStyles, useTheme } from '@/hooks/useTheme';
import { F, tap } from '@/components/ui';
import { apiError } from '@/components/bulletins/common';
import { FoilButton, MarbleBackground, Notice, SectionLabel, Skeleton, StateCard, TopBar } from '@/components/profile/kit';
import { MediaField, type MediaChange } from '@/components/profile/MediaField';
import { actorRequest, go, scoped, useOwnerGuard } from '@/components/profile/hooks';

type BotForm = { nickname: string; greeting: string; personality: string };

function AdminField({ label, value, onChangeText, testID, multiline = false, maxLength }: {
  label: string; value: string; onChangeText: (value: string) => void; testID: string; multiline?: boolean; maxLength: number;
}) {
  const { magazine: P } = useTheme();
  const st = useAdminStyles();
  return <View style={st.field}>
    <Text style={st.label}>{label}</Text>
    <TextInput testID={testID} accessibilityLabel={label} value={value} onChangeText={onChangeText} maxLength={maxLength}
      multiline={multiline} textAlignVertical={multiline ? 'top' : 'center'} placeholderTextColor={P.muted}
      style={[st.input, multiline && st.multiline]} />
    <Text style={st.counter}>{value.length}/{maxLength}</Text>
  </View>;
}

function Diagnostics() {
  const st = useAdminStyles();
  return <View style={st.sectionContent}>
    <View style={st.sectionHeading}>
      <View style={{ flex: 1 }}>
        <Text style={st.sectionTitle}>Bot çalışma biçimi</Text>
        <Text style={st.sectionSub}>Bot herkese açık odada karşılar ve yalnızca açıkça etiketlendiğinde yanıt verir. Özel sohbet, yönetim işlemleri ve araç çağrıları kapalıdır; yasaklı kelimeleri sunucu denetler.</Text>
      </View>
    </View>
  </View>;
}

function AdminScreen() {
  const { magazine: P } = useTheme();
  const st = useAdminStyles();
  const auth = useAuth();
  const { ready, userId } = useCommunity();
  const queryClient = useQueryClient();
  const allowed = auth.role === 'superadmin';
  const alive = useOwnerGuard(userId);
  const settingsKey = useMemo(() => scoped(getGetAdminAfilliBotSettingsQueryKey(), userId), [userId]);
  const settingsQuery = useGetAdminAfilliBotSettings({
    query: { queryKey: settingsKey, enabled: ready && !!userId && allowed },
    request: actorRequest(userId),
  });
  const update = useUpdateAdminAfilliBotSettings({ request: actorRequest(userId) });
  const initFor = useRef<string | null>(null);
  const [form, setForm] = useState<BotForm>({ nickname: '', greeting: '', personality: '' });
  const [avatar, setAvatar] = useState<MediaChange>({ kind: 'keep' });
  const [uploadBusy, setUploadBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const settings = settingsQuery.data;

  useEffect(() => {
    if (!settings || !userId || initFor.current === userId) return;
    initFor.current = userId;
    setForm({ nickname: settings.nickname, greeting: settings.greeting, personality: settings.personality });
    setAvatar({ kind: 'keep' });
  }, [settings, userId]);

  const setField = (key: keyof BotForm) => (value: string) => {
    setForm(current => ({ ...current, [key]: value }));
    setFormError(null);
    setSaved(false);
  };
  const invalid = !form.nickname.trim();
  const save = async () => {
    if (!userId || invalid || uploadBusy || update.isPending) return;
    const data: AfilliBotSettingsInput = {
      nickname: form.nickname.trim(),
      greeting: form.greeting.trim(),
      personality: form.personality.trim(),
      ...(avatar.kind === 'set' ? { avatarUploadId: avatar.uploadId } : avatar.kind === 'remove' ? { avatarUploadId: null } : {}),
    };
    setFormError(null);
    setSaved(false);
    try {
      const next = await update.mutateAsync({ data });
      if (!alive()) return;
      queryClient.setQueryData(settingsKey, next);
      setAvatar({ kind: 'keep' });
      setSaved(true);
    } catch (error) {
      if (alive()) setFormError(apiError(error, 'Afilli Bot profili kaydedilemedi.'));
    }
  };

  let formBody: React.ReactNode;
  if (!auth.isLoaded || !ready) formBody = <View style={st.loading}><Skeleton w="100%" h={120} r={18} /><Skeleton w="100%" h={62} r={14} /><Skeleton w="100%" h={100} r={14} /></View>;
  else if (!allowed) formBody = <StateCard testID="ai-bot-admin-forbidden" icon="shield" title="Bu alan süper yöneticilere özel"
    text="Yönetim erişimi hesabının rolüne göre sunucu tarafından da doğrulanır." />;
  else if (settingsQuery.isLoading && !settings) formBody = <View style={st.loading}><Skeleton w="100%" h={112} r={18} /><Skeleton w="100%" h={54} r={14} /><Skeleton w="100%" h={96} r={14} /></View>;
  else if (settingsQuery.isError && !settings) formBody = <StateCard testID="ai-bot-admin-settings-error" icon="wifi-off" title="Bot profili açılamadı"
    text={apiError(settingsQuery.error, 'Sunucu profil bilgilerini vermedi.')}
    action={{ label: 'Tekrar dene', icon: 'refresh-cw', testID: 'ai-bot-admin-settings-retry', onPress: () => settingsQuery.refetch() }} />;
  else if (settings) formBody = <>
    <View style={[st.configPanel, { backgroundColor: P.card, borderColor: P.border }]}>
      <View style={[st.configIcon, { backgroundColor: P.input }]}><Feather name="check-circle" size={19} color={P.gold} /></View>
      <View style={{ flex: 1 }}>
        <Text style={st.configTitle}>Oda karşılama ve filtre</Text>
        <Text style={st.configCopy}>Herkese açık odada karşılama ve açık etiketli yanıt; araç çağrısı yok</Text>
      </View>
      <View style={[st.configDot, { backgroundColor: P.gold }]} />
    </View>
    <View style={st.formFields}>
      <MediaField purpose="avatar" current={settings.avatar} value={avatar} onChange={value => { setAvatar(value); setSaved(false); }} onBusy={setUploadBusy} />
      <AdminField label="Bot adı" value={form.nickname} onChangeText={setField('nickname')} testID="ai-bot-admin-nickname" maxLength={40} />
      <Text style={st.configCopy}>Odaya ilk girişte “Hoş geldin” mesajı gönderilir. Yasaklı kelimeler, Topluluk Sohbeti yönetimindeki listeye göre anında denetlenir.</Text>
      <Text style={st.updatedAt}>Son güncelleme · {new Date(settings.updatedAt).toLocaleString('tr-TR')}</Text>
      {formError ? <Notice tone="error" text={formError} testID="ai-bot-admin-save-error" /> : null}
      {saved ? <Notice text="Bot profili kaydedildi." testID="ai-bot-admin-saved" /> : null}
      <FoilButton label={uploadBusy ? 'Fotoğraf yükleniyor' : 'Değişiklikleri kaydet'} icon="check" testID="ai-bot-admin-save"
        busy={update.isPending} disabled={invalid || uploadBusy} onPress={() => void save()} style={{ flex: 0, marginTop: 2 }} />
    </View>
  </>;

  return <View style={[st.screen, { backgroundColor: P.background }]}>
    <MarbleBackground />
    <TopBar back title="Afilli Bot Yönetimi" backFallback="/admin" />
    <KeyboardAwareScrollViewCompat contentContainerStyle={{ paddingBottom: 44 }} keyboardShouldPersistTaps="handled" bottomOffset={60}>
      <SectionLabel>Bot profili</SectionLabel>
      <View style={st.pageContent}>{formBody}</View>
      {allowed && userId ? <Diagnostics /> : null}
    </KeyboardAwareScrollViewCompat>
  </View>;
}

const useAdminStyles = makeStyles((t) => {
  const { magazine: P, social: S } = t;
  return StyleSheet.create({
    screen: { flex: 1 },
    pageContent: { paddingHorizontal: 18, gap: 14 },
    loading: { gap: 12, paddingVertical: 4 },
    configPanel: { minHeight: 74, borderWidth: 1, borderRadius: 17, padding: 13, flexDirection: 'row', alignItems: 'center', gap: 12 },
    configIcon: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
    configTitle: { fontFamily: F.semi, fontSize: 14, color: P.text },
    configCopy: { fontFamily: F.body, fontSize: 12, color: P.muted, marginTop: 3 },
    configDot: { width: 9, height: 9, borderRadius: 5, marginRight: 3 },
    formFields: { gap: 15 },
    field: { gap: 6 },
    label: { fontFamily: F.semi, fontSize: 13, color: P.text },
    input: { minHeight: 48, borderWidth: 1, borderColor: P.border, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 11, fontFamily: F.body, fontSize: 15, color: P.text, backgroundColor: P.card },
    multiline: { minHeight: 104, paddingTop: 12, lineHeight: 21 },
    counter: { alignSelf: 'flex-end', fontFamily: F.body, fontSize: 11, color: P.muted },
    updatedAt: { fontFamily: F.body, fontSize: 11, color: P.muted, marginTop: -5 },
    sectionContent: { paddingHorizontal: 18, gap: 12, marginTop: 4 },
    sectionHeading: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 2 },
    sectionTitle: { fontFamily: F.serifBold, fontSize: 19, color: P.text },
    sectionSub: { fontFamily: F.body, fontSize: 12, lineHeight: 17, color: P.muted, marginTop: 3 },
    statusPill: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 9, paddingVertical: 6, borderWidth: 1, borderRadius: 14, backgroundColor: P.card },
    statusDot: { width: 7, height: 7, borderRadius: 4 },
    statusText: { fontFamily: F.med, fontSize: 11 },
    skeletonGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 10 },
    metricsGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 9 },
    metric: { width: '31.8%', minHeight: 92, alignItems: 'flex-start', justifyContent: 'center', paddingHorizontal: 10, borderRadius: 15, borderWidth: 1, borderColor: P.border, backgroundColor: P.card },
    metricIcon: { width: 27, height: 27, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginBottom: 7 },
    metricValue: { fontFamily: F.serifBold, fontSize: 17, color: P.text, maxWidth: '100%' },
    metricLabel: { fontFamily: F.body, fontSize: 10, color: P.muted, marginTop: 2 },
    totalRow: { minHeight: 61, borderWidth: 1, borderRadius: 15, paddingHorizontal: 14, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    totalLabel: { fontFamily: F.semi, fontSize: 13, color: P.text },
    totalHint: { fontFamily: F.body, fontSize: 11, color: P.muted, marginTop: 3 },
    totalValue: { fontFamily: F.serifBold, fontSize: 21, color: S.foilDeep },
    eventHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 5 },
    eventTitle: { fontFamily: F.semi, fontSize: 14, color: P.text },
    eventCount: { fontFamily: F.med, fontSize: 11, color: P.muted },
    eventList: { borderWidth: 1, borderRadius: 16, overflow: 'hidden' },
    eventRow: { minHeight: 77, paddingHorizontal: 12, paddingVertical: 11, flexDirection: 'row', alignItems: 'center', gap: 10 },
    eventStatus: { width: 27, height: 27, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
    eventTopLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    eventOutcome: { fontFamily: F.semi, fontSize: 12, color: P.text },
    eventDate: { fontFamily: F.body, fontSize: 10, color: P.muted },
    eventMeta: { fontFamily: F.body, fontSize: 10, color: P.muted, marginTop: 3 },
    noEvents: { minHeight: 62, borderWidth: 1, borderRadius: 15, justifyContent: 'center', alignItems: 'center' },
    noEventsText: { fontFamily: F.body, fontSize: 12, color: P.muted },
  });
});

export default function AiBotAdminRoute() {
  return <AdminScreen />;
}
