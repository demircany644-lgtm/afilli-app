import React, { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { Feather } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetAdminAccountRestrictionsQueryKey,
  useCreateAdminAccountRestriction, useGetAdminAccountRestrictions, useLiftAdminAccountRestriction,
  type AdminActiveRestriction, type AdminAccountRestrictionState,
} from '@workspace/api-client-react';
import { useTheme, makeStyles } from '@/hooks/useTheme';
import { F, tap } from '@/components/ui';
import { apiError } from '@/components/bulletins/common';
import { actorRequest, scoped } from './hooks';
import { Notice, StateCard } from './kit';

const DURATIONS = [{ key: 'permanent', label: 'Kalıcı' }, { key: '1h', label: '1 saat' }, { key: '1d', label: '1 gün' }, { key: '7d', label: '7 gün' }, { key: '30d', label: '30 gün' }, { key: 'custom', label: 'Özel süre' }] as const;
type DurationKey = typeof DURATIONS[number]['key'];

export function AdminAccountRestrictions({ userId, targetId }: { userId: string; targetId: string }) {
  const { magazine: P } = useTheme();
  const st = useStyles();
  const qc = useQueryClient();
  const key = scoped(getGetAdminAccountRestrictionsQueryKey(targetId), userId);
  const state = useGetAdminAccountRestrictions(targetId, { request: actorRequest(userId), query: { enabled: !!userId && !!targetId, queryKey: key, staleTime: 10_000 } });
  const create = useCreateAdminAccountRestriction({ request: actorRequest(userId) });
  const lift = useLiftAdminAccountRestriction({ request: actorRequest(userId) });
  const [type, setType] = useState<'mute' | 'ban'>('mute');
  const [duration, setDuration] = useState<DurationKey>('7d');
  const [customAmount, setCustomAmount] = useState('24');
  const [customUnit, setCustomUnit] = useState<'hours' | 'days'>('hours');
  const [reason, setReason] = useState('');
  const [liftReason, setLiftReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: getGetAdminAccountRestrictionsQueryKey(targetId) });
  };
  const expiresAt = () => {
    if (duration === 'permanent') return null;
    const hours = duration === '1h' ? 1 : duration === '1d' ? 24 : duration === '7d' ? 168 : duration === '30d' ? 720
      : Number(customAmount) * (customUnit === 'days' ? 24 : 1);
    return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
  };
  const customDurationValid = duration !== 'custom' || (Number.isInteger(Number(customAmount)) && Number(customAmount) >= 1 && Number(customAmount) <= 3650);
  const createRestriction = async () => {
    if (reason.trim().length < 3 || !customDurationValid || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await create.mutateAsync({ id: targetId, data: { type, reason: reason.trim(), expiresAt: expiresAt() } });
      await refresh(); setReason(''); setNotice(type === 'ban' ? 'Hesap erişimi engellendi.' : 'İletişim kısıtlaması etkinleştirildi.');
    } catch (e) { setError(apiError(e, 'Kısıtlama uygulanamadı.')); }
    finally { setBusy(false); }
  };
  const liftRestriction = async (item: AdminActiveRestriction) => {
    if (liftReason.trim().length < 3 || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await lift.mutateAsync({ id: targetId, type: item.type, data: { reason: liftReason.trim() } });
      await refresh(); setLiftReason(''); setNotice(item.type === 'ban' ? 'Hesap erişim engeli kaldırıldı.' : 'İletişim kısıtlaması kaldırıldı.');
    } catch (e) { setError(apiError(e, 'Kısıtlama kaldırılamadı.')); }
    finally { setBusy(false); }
  };
  const renderRestriction = (item: AdminActiveRestriction | null, kind: 'mute' | 'ban') => item ? <View style={[st.active, { borderColor: kind === 'ban' ? P.danger : P.gold }]} testID={`admin-restriction-active-${kind}-${targetId}`}>
    <View style={st.activeHeader}><Feather name={kind === 'ban' ? 'lock' : 'message-square'} size={15} color={kind === 'ban' ? P.danger : P.gold} /><Text style={[st.activeTitle, { color: kind === 'ban' ? P.danger : P.gold }]}>{kind === 'ban' ? 'Hesap erişimi engelli' : 'İletişim kısıtlı'}</Text></View>
    <Text style={st.note}>Gerekçe: {item.reason}</Text>
    <Text style={st.note}>Başlangıç: {new Date(item.createdAt).toLocaleString('tr-TR')}</Text>
    <Text style={st.note}>{item.expiresAt ? `Bitiş: ${new Date(item.expiresAt).toLocaleString('tr-TR')}` : 'Süre: Kalıcı'}</Text>
    <TextInput testID={`admin-restriction-lift-reason-${kind}-${targetId}`} accessibilityLabel="Kısıtlama kaldırma gerekçesi" value={liftReason} onChangeText={setLiftReason} maxLength={300} placeholder="Kaldırma gerekçesi (en az 3 karakter)" placeholderTextColor={P.muted} style={st.input} />
    <Pressable testID={`admin-restriction-lift-${kind}-${targetId}`} accessibilityRole="button" disabled={busy || liftReason.trim().length < 3} onPress={() => void liftRestriction(item)} style={[st.lift, { borderColor: P.border, opacity: busy || liftReason.trim().length < 3 ? 0.5 : 1 }]}>
      {busy ? <ActivityIndicator size="small" color={P.gold} /> : <Feather name="unlock" size={15} color={P.text} />}<Text style={st.liftText}>Kısıtlamayı kaldır</Text>
    </Pressable>
  </View> : <Text style={st.note}>{kind === 'ban' ? 'Etkin hesap engeli yok.' : 'Etkin iletişim kısıtlaması yok.'}</Text>;
  return <View style={st.wrap} testID={`admin-account-moderation-${targetId}`}>
    <Text style={st.heading}>Hesap kısıtlamaları</Text>
    <Text style={st.note}>Engel hesabın erişimini durdurur. Susturulan hesapla iletişim kısıtlanır; kullanıcı Admin ve üst yönetime özel mesajla ulaşabilir.</Text>
    {error ? <Notice tone="error" text={error} testID={`admin-restriction-error-${targetId}`} /> : null}
    {notice ? <Notice text={notice} testID={`admin-restriction-notice-${targetId}`} /> : null}
    {state.isLoading && !state.data ? <ActivityIndicator color={P.gold} /> : state.isError && !state.data
      ? <StateCard icon="wifi-off" title="Kısıtlama durumu yüklenemedi" text={apiError(state.error, 'Bağlantıyı kontrol et.')} action={{ label: 'Tekrar dene', testID: `admin-restriction-retry-${targetId}`, onPress: () => void state.refetch() }} />
      : state.data ? <>
        {renderRestriction(state.data.ban, 'ban')}
        {renderRestriction(state.data.mute, 'mute')}
      </> : null}
    <View style={st.rule} />
    <Text style={st.label}>Yeni kısıtlama</Text>
    <View style={st.row}>
      {(['mute', 'ban'] as const).map(value => <Pressable key={value} testID={`admin-restriction-type-${value}-${targetId}`} accessibilityRole="radio" accessibilityState={{ selected: type === value }} onPress={() => { tap(); setType(value); }} style={[st.choice, { borderColor: type === value ? P.gold : P.border, backgroundColor: type === value ? P.input : P.card }]}>
        <Feather name={value === 'mute' ? 'message-square' : 'lock'} size={14} color={type === value ? P.gold : P.muted} /><Text style={[st.choiceText, { color: type === value ? P.gold : P.text }]}>{value === 'mute' ? 'Sustur' : 'Hesabı engelle'}</Text>
      </Pressable>)}
    </View>
    <View style={st.row}>{DURATIONS.map(item => <Pressable key={item.key} testID={`admin-restriction-duration-${item.key}-${targetId}`} accessibilityRole="radio" accessibilityState={{ selected: duration === item.key }} onPress={() => { tap(); setDuration(item.key); }} style={[st.duration, { borderColor: duration === item.key ? P.gold : P.border, backgroundColor: duration === item.key ? P.input : P.card }]}><Text style={[st.choiceText, { color: duration === item.key ? P.gold : P.text }]}>{item.label}</Text></Pressable>)}</View>
    {duration === 'custom' ? <View style={st.row}>
      <TextInput testID={`admin-restriction-custom-duration-${targetId}`} accessibilityLabel="Özel süre miktarı" value={customAmount} onChangeText={setCustomAmount} keyboardType="number-pad" maxLength={4} placeholder="Süre" placeholderTextColor={P.muted} style={[st.input, { flex: 1 }]} />
      {(['hours', 'days'] as const).map(unit => <Pressable key={unit} testID={`admin-restriction-custom-unit-${unit}-${targetId}`} accessibilityRole="radio" accessibilityState={{ selected: customUnit === unit }} onPress={() => setCustomUnit(unit)} style={[st.duration, { borderColor: customUnit === unit ? P.gold : P.border }]}><Text style={st.choiceText}>{unit === 'hours' ? 'Saat' : 'Gün'}</Text></Pressable>)}
    </View> : null}
    <TextInput testID={`admin-restriction-reason-${targetId}`} accessibilityLabel="Kısıtlama gerekçesi" value={reason} onChangeText={setReason} maxLength={300} multiline placeholder="Gerekçe (en az 3 karakter)" placeholderTextColor={P.muted} style={[st.input, { minHeight: 64, textAlignVertical: 'top' }]} />
    <Pressable testID={`admin-restriction-create-${targetId}`} accessibilityRole="button" disabled={busy || reason.trim().length < 3 || !customDurationValid} onPress={() => void createRestriction()} style={[st.apply, { backgroundColor: type === 'ban' ? P.danger : P.text, opacity: busy || reason.trim().length < 3 || !customDurationValid ? 0.5 : 1 }]}>
      {busy ? <ActivityIndicator size="small" color={P.card} /> : <Feather name={type === 'ban' ? 'lock' : 'volume-x'} size={15} color={P.card} />}<Text style={[st.applyText, { color: P.card }]}>{type === 'ban' ? 'Erişim engeli uygula' : 'Susturma uygula'}</Text>
    </Pressable>
  </View>;
}

const useStyles = makeStyles(t => {
  const { magazine: P } = t;
  return StyleSheet.create({
    wrap: { gap: 8, marginTop: 8, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: P.border },
    heading: { fontFamily: F.semi, fontSize: 14, color: P.text },
    note: { fontFamily: F.body, fontSize: 11, lineHeight: 16, color: P.muted },
    active: { gap: 5, borderWidth: 1, borderRadius: 12, padding: 10, marginTop: 5 },
    activeHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    activeTitle: { fontFamily: F.semi, fontSize: 12 },
    input: { minHeight: 40, borderWidth: 1, borderColor: P.border, borderRadius: 10, backgroundColor: P.input, paddingHorizontal: 10, paddingVertical: 8, fontFamily: F.body, fontSize: 12, color: P.text },
    lift: { minHeight: 38, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, borderWidth: 1, borderRadius: 10 },
    liftText: { fontFamily: F.semi, fontSize: 12, color: P.text },
    rule: { height: StyleSheet.hairlineWidth, backgroundColor: P.border, marginVertical: 3 },
    label: { fontFamily: F.semi, fontSize: 12, color: P.text },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    choice: { flex: 1, minWidth: 112, minHeight: 38, paddingHorizontal: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, borderWidth: 1, borderRadius: 11 },
    duration: { flex: 1, minWidth: 58, minHeight: 34, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 17 },
    choiceText: { fontFamily: F.semi, fontSize: 11 },
    apply: { minHeight: 42, borderRadius: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
    applyText: { fontFamily: F.semi, fontSize: 12 },
  });
});
