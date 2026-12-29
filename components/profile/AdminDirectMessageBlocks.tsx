import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetAdminDirectMessageBlocksQueryKey, getGetAdminHistoryQueryKey,
  useGetAdminDirectMessageBlocks, useLiftAdminDirectMessageBlock,
  type AdminDirectMessageBlockRecord,
} from '@workspace/api-client-react';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { useTheme, makeStyles } from '@/hooks/useTheme';
import { F, tap } from '@/components/ui';
import { apiError } from '@/components/bulletins/common';
import { actorRequest, scoped } from './hooks';
import { Notice, SectionLabel, StateCard } from './kit';

const PAGE = 25;

function isDate(value: string) {
  if (!value) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function BlockRow({ item, onLift }: { item: AdminDirectMessageBlockRecord; onLift: () => void }) {
  const { magazine: P } = useTheme();
  const st = useStyles();
  return (
    <View style={st.blockRow} testID={`admin-direct-block-${item.blockerId}-${item.blockedId}`}>
      <View style={st.blockPair}>
        <View style={st.person}>
          <Text style={st.personLabel}>Engelleyen</Text>
          <Text style={st.personName} numberOfLines={1}>{item.blockerNickname}</Text>
          <Text style={st.personId} numberOfLines={1}>{item.blockerId}</Text>
        </View>
        <Feather name="arrow-right" size={16} color={P.muted} />
        <View style={st.person}>
          <Text style={st.personLabel}>Engellenen</Text>
          <Text style={st.personName} numberOfLines={1}>{item.blockedNickname}</Text>
          <Text style={st.personId} numberOfLines={1}>{item.blockedId}</Text>
        </View>
      </View>
      <View style={st.blockFooter}>
        <Text style={st.date}>{new Date(item.createdAt).toLocaleString('tr-TR')}</Text>
        <Pressable testID={`admin-direct-block-lift-${item.blockerId}-${item.blockedId}`}
          accessibilityRole="button" accessibilityLabel="Bu engeli kaldır"
          onPress={() => { tap(); onLift(); }}
          style={({ pressed }) => [st.liftButton, { opacity: pressed ? 0.65 : 1 }]}>
          <Feather name="unlock" size={14} color={P.card} />
          <Text style={st.liftButtonText}>Engeli kaldır</Text>
        </Pressable>
      </View>
    </View>
  );
}

export function AdminDirectMessageBlocks({ userId, live }: { userId: string; live: boolean }) {
  const { magazine: P } = useTheme();
  const st = useStyles();
  const qc = useQueryClient();
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<AdminDirectMessageBlockRecord | null>(null);
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const dateValid = isDate(fromDate) && isDate(toDate) && (!fromDate || !toDate || fromDate <= toDate);
  useEffect(() => {
    const timer = setTimeout(() => { setSearch(draft.trim()); setOffset(0); }, 250);
    return () => clearTimeout(timer);
  }, [draft]);

  const params = {
    q: search || undefined,
    fromDate: isDate(fromDate) ? fromDate || undefined : undefined,
    toDate: isDate(toDate) ? toDate || undefined : undefined,
    offset,
  };
  const list = useGetAdminDirectMessageBlocks(params, {
    request: actorRequest(userId),
    query: {
      enabled: !!userId && dateValid,
      staleTime: 10_000,
      refetchOnMount: 'always',
      refetchInterval: live ? 30_000 : false,
      queryKey: scoped(getGetAdminDirectMessageBlocksQueryKey(params), userId),
    },
  });
  const lift = useLiftAdminDirectMessageBlock({ request: actorRequest(userId) });

  const closeLift = () => { setSelected(null); setReason(''); };
  const submitLift = async () => {
    if (!selected || reason.trim().length < 3 || busy) return;
    setBusy(true);
    setMessage('');
    try {
      await lift.mutateAsync({
        data: { blockerId: selected.blockerId, blockedId: selected.blockedId, reason: reason.trim() },
      });
      await Promise.all([
        qc.invalidateQueries({ queryKey: getGetAdminDirectMessageBlocksQueryKey() }),
        qc.invalidateQueries({ queryKey: getGetAdminHistoryQueryKey() }),
      ]);
      closeLift();
      setMessage('Engel kaldırıldı; yönetici gerekçesi işlem geçmişine kaydedildi.');
    } catch (error) {
      setMessage(apiError(error, 'Engel kaldırılamadı.'));
    } finally { setBusy(false); }
  };

  return (
    <View style={st.wrap} testID="admin-direct-message-blocks">
      <SectionLabel>Özel mesaj engelleri</SectionLabel>
      <Text style={st.description}>Engel kaldırma işlemi yalnızca ilgili özel mesaj engelini siler. Hesap banı için Hesaplar bölümündeki kısıtlama aracını kullan.</Text>
      <TextInput testID="admin-direct-block-search" accessibilityLabel="Engel kayıtlarında hesap veya takma ad ara"
        value={draft} onChangeText={(value) => { setDraft(value); setOffset(0); }}
        placeholder="Hesap kimliği veya takma ad ara" placeholderTextColor={P.muted} style={st.input} />
      <View style={st.dateFilters}>
        <TextInput testID="admin-direct-block-from-date" accessibilityLabel="Başlangıç tarihi"
          value={fromDate} onChangeText={(value) => { setFromDate(value); setOffset(0); }}
          placeholder="Başlangıç YYYY-AA-GG" placeholderTextColor={P.muted} style={[st.input, st.dateInput]} />
        <TextInput testID="admin-direct-block-to-date" accessibilityLabel="Bitiş tarihi"
          value={toDate} onChangeText={(value) => { setToDate(value); setOffset(0); }}
          placeholder="Bitiş YYYY-AA-GG" placeholderTextColor={P.muted} style={[st.input, st.dateInput]} />
      </View>
      {!dateValid ? <Notice tone="error" text="Tarihleri YYYY-AA-GG biçiminde gir ve başlangıcı bitişten önce seç." testID="admin-direct-block-date-error" /> : null}
      {message ? <Notice text={message} testID="admin-direct-block-message" /> : null}
      {!dateValid ? null : list.isLoading && !list.data ? <ActivityIndicator color={P.gold} />
        : list.isError && !list.data ? <StateCard icon="wifi-off" title="Engel kayıtları yüklenemedi"
          text={apiError(list.error, 'Bağlantıyı kontrol et.')}
          action={{ label: 'Tekrar dene', testID: 'admin-direct-block-retry', onPress: () => void list.refetch() }} />
          : list.data?.items.length === 0 ? <StateCard icon="shield" title="Engel kaydı bulunamadı"
            text="Arama veya tarih aralığını değiştirip yeniden dene." testID="admin-direct-block-empty" />
            : list.data ? <>
              <ScrollView scrollEnabled={list.data.items.length > 0} contentContainerStyle={st.list}>
                {list.data.items.map(item => <BlockRow key={`${item.blockerId}:${item.blockedId}`} item={item}
                  onLift={() => { setSelected(item); setReason(''); }} />)}
              </ScrollView>
              <View style={st.pager}>
                <Pressable testID="admin-direct-block-prev" accessibilityRole="button" accessibilityLabel="Önceki sayfa"
                  disabled={offset === 0 || list.isFetching} onPress={() => setOffset(Math.max(0, offset - PAGE))}
                  style={[st.pageButton, { opacity: offset === 0 || list.isFetching ? 0.45 : 1 }]}>
                  <Feather name="chevron-left" size={17} color={P.text} />
                </Pressable>
                <Text style={st.pageText}>{list.data.total === 0 ? 0 : offset + 1}–{Math.min(offset + PAGE, list.data.total)} / {list.data.total}</Text>
                <Pressable testID="admin-direct-block-next" accessibilityRole="button" accessibilityLabel="Sonraki sayfa"
                  disabled={list.data.nextOffset == null || list.isFetching}
                  onPress={() => list.data?.nextOffset != null && setOffset(list.data.nextOffset)}
                  style={[st.pageButton, { opacity: list.data.nextOffset == null || list.isFetching ? 0.45 : 1 }]}>
                  <Feather name="chevron-right" size={17} color={P.text} />
                </Pressable>
              </View>
            </> : null}

      <Modal visible={!!selected} transparent animationType="fade" onRequestClose={closeLift}>
        <View style={st.modalBackdrop}>
          <View style={st.modal}>
            <Text style={st.modalTitle}>Engel kaldırma kaydı</Text>
            {selected ? <Text style={st.description}>{selected.blockerNickname} hesabının {selected.blockedNickname} hesabına koyduğu engel kaldırılacak.</Text> : null}
            <TextInput testID="admin-direct-block-lift-reason" accessibilityLabel="Engel kaldırma gerekçesi"
              value={reason} onChangeText={setReason} maxLength={300} multiline
              placeholder="Gerekçe (en az 3 karakter)" placeholderTextColor={P.muted} style={[st.input, st.reasonInput]} />
            <View style={st.modalActions}>
              <Pressable testID="admin-direct-block-lift-cancel" accessibilityRole="button" disabled={busy}
                onPress={closeLift} style={[st.cancelButton, { borderColor: P.border }]}>
                <Text style={st.cancelText}>Vazgeç</Text>
              </Pressable>
              <Pressable testID="admin-direct-block-lift-confirm" accessibilityRole="button"
                disabled={busy || reason.trim().length < 3} onPress={() => void submitLift()}
                style={[st.confirmButton, { backgroundColor: P.gold, opacity: busy || reason.trim().length < 3 ? 0.5 : 1 }]}>
                {busy ? <ActivityIndicator color={P.card} /> : <Feather name="unlock" size={15} color={P.card} />}
                <Text style={st.confirmText}>Engeli kaldır</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const useStyles = makeStyles(t => {
  const { magazine: P } = t;
  return StyleSheet.create({
    wrap: { gap: 10, paddingHorizontal: 18 },
    description: { fontFamily: F.body, fontSize: 12, lineHeight: 18, color: P.muted },
    input: { minHeight: 42, borderWidth: 1, borderColor: P.border, borderRadius: 12, backgroundColor: P.input, paddingHorizontal: 12, paddingVertical: 9, color: P.text, fontFamily: F.body, fontSize: 12 },
    dateFilters: { flexDirection: 'row', gap: 8 },
    dateInput: { flex: 1, minWidth: 0, fontSize: 10, paddingHorizontal: 8 },
    list: { gap: 8, paddingBottom: 4 },
    blockRow: { gap: 10, borderWidth: 1, borderColor: P.border, borderRadius: 14, backgroundColor: P.card, padding: 12 },
    blockPair: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    person: { flex: 1, minWidth: 0, gap: 3 },
    personLabel: { fontFamily: F.semi, fontSize: 10, color: P.gold },
    personName: { fontFamily: F.semi, fontSize: 13, color: P.text },
    personId: { fontFamily: F.body, fontSize: 9, color: P.muted },
    blockFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: P.border, paddingTop: 8 },
    date: { flex: 1, fontFamily: F.body, fontSize: 10, color: P.muted },
    liftButton: { minHeight: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: 10, backgroundColor: P.danger, paddingHorizontal: 10 },
    liftButtonText: { fontFamily: F.semi, fontSize: 11, color: P.card },
    pager: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 4 },
    pageButton: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: P.border, borderRadius: 12 },
    pageText: { fontFamily: F.semi, fontSize: 11, color: P.muted },
    modalBackdrop: { flex: 1, justifyContent: 'center', padding: 18, backgroundColor: 'rgba(0,0,0,0.65)' },
    modal: { gap: 12, borderWidth: 1, borderColor: P.border, borderRadius: 18, backgroundColor: P.card, padding: 18 },
    modalTitle: { fontFamily: F.semi, fontSize: 18, color: P.text },
    reasonInput: { minHeight: 78, textAlignVertical: 'top' },
    modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
    cancelButton: { minHeight: 42, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 11, paddingHorizontal: 12 },
    cancelText: { fontFamily: F.semi, fontSize: 12, color: P.text },
    confirmButton: { minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, borderRadius: 11, paddingHorizontal: 12 },
    confirmText: { fontFamily: F.semi, fontSize: 12, color: P.card },
  });
});
