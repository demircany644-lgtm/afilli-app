import React, { useState } from 'react';
import { ActivityIndicator, Keyboard, Pressable, StyleSheet, View } from 'react-native';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { useInfiniteQuery } from '@tanstack/react-query';
import { getChatRoomHistory, getGetChatRoomHistoryQueryKey } from '@workspace/api-client-react';
import type { GetChatRoomHistoryParams } from '@workspace/api-client-react';
import { actorRequest, scoped } from '@/components/profile/hooks';
import { useTheme } from '@/hooks/useTheme';
import { F } from '@/components/ui';

const labels = {
  'community_chat.room_close': 'Geçici kapatıldı',
  'community_chat.room_reopen': 'Yeniden açıldı',
  'community_chat.room_archive': 'Kalıcı arşivlendi',
};
type Filters = Omit<GetChatRoomHistoryParams, 'cursor'>;
const choices: { action: Filters['action']; label: string }[] = [
  { action: undefined, label: 'Tümü' },
  { action: 'community_chat.room_close', label: 'Kapatma' },
  { action: 'community_chat.room_reopen', label: 'Yeniden açma' },
  { action: 'community_chat.room_archive', label: 'Arşivleme' },
];
const validDay = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '0001-01-01') return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

/** Mounted only inside the currently authorized administrator workspace. */
export function ChatRoomHistory({ owner, roomId }: { owner: string; roomId: string }) {
  const P = useTheme().magazine;
  const [action, setAction] = useState<Filters['action']>();
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [error, setError] = useState('');
  const [applied, setApplied] = useState<{ filters: Filters; revision: number }>({ filters: {}, revision: 0 });
  const apply = (clear = false) => {
    const start = startDate.trim(), end = endDate.trim();
    if (!clear && ((start && !validDay(start)) || (end && !validDay(end)))) {
      setError('Geçerli bir tarih gir (YYYY-AA-GG).'); return;
    }
    if (!clear && start && end && start > end) {
      setError('Başlangıç tarihi bitiş tarihinden sonra olamaz.'); return;
    }
    const filters: Filters = clear ? {} : { action, startDate: start || undefined, endDate: end || undefined };
    // A fresh query, including when returning to a previously used filter, starts at page one.
    setApplied(previous => ({ filters, revision: previous.revision + 1 }));
    if (clear) { setAction(undefined); setStartDate(''); setEndDate(''); }
    setError('');
    Keyboard.dismiss();
  };
  const text = { color: P.text, fontFamily: F.body, fontSize: 15 } as const;
  const appliedLabel = choices.find(choice => choice.action === applied.filters.action)?.label ?? 'Tümü';
  return <View testID="chat-room-management-history" style={styles.container}>
    <Text accessibilityRole="header" style={{ ...text, fontFamily: F.semi }}>Yönetim geçmişi</Text>
    <Text allowFontScaling style={{ ...text, color: P.muted, marginVertical: 8 }}>
      En yeni işlem en üsttedir. Yalnızca kayıtta saklanan yönetici kimliği gösterilir.
    </Text>
    <Text style={text}>İşlem türü</Text>
    <View style={styles.choices} accessibilityRole="radiogroup" accessibilityLabel="İşlem türü filtresi">
      {choices.map(choice => {
        const selected = action === choice.action;
        return (
          <Pressable key={choice.label} accessibilityRole="radio"
            accessibilityLabel={choice.label} accessibilityState={{ checked: selected, selected }} aria-checked={selected}
            testID={`history-action-${choice.action ?? 'all'}`} onPress={() => setAction(choice.action)}
            style={[styles.control, { borderColor: P.border, backgroundColor: selected ? P.border : P.background }]}>
            <Text style={text}>{choice.label}</Text>
          </Pressable>
        );
      })}
    </View>
    <Text style={{ ...text, color: P.muted }}>
      Tarihler YYYY-AA-GG biçimindedir. Türkiye saati kullanılır; iki sınır günü de dahildir. Boş alan sınır koymaz.
    </Text>
    <Text style={text}>Başlangıç tarihi</Text>
    <TextInput testID="history-start-date" accessibilityLabel="Başlangıç tarihi, YYYY-AA-GG"
      value={startDate} onChangeText={setStartDate} placeholder="2030-04-05"
      placeholderTextColor={P.muted} autoCapitalize="none" autoCorrect={false} maxLength={10}
      style={[styles.control, text, { borderColor: P.border }]} />
    <Text style={text}>Bitiş tarihi</Text>
    <TextInput testID="history-end-date" accessibilityLabel="Bitiş tarihi, YYYY-AA-GG"
      value={endDate} onChangeText={setEndDate} placeholder="2030-04-30"
      placeholderTextColor={P.muted} autoCapitalize="none" autoCorrect={false} maxLength={10}
      onSubmitEditing={() => apply()} style={[styles.control, text, { borderColor: P.border }]} />
    {error ? <Text accessibilityRole="alert" style={{ ...text, color: P.danger }}>{error}</Text> : null}
    <Pressable testID="history-apply-filters" accessibilityRole="button" onPress={() => apply()}
      style={[styles.control, { borderColor: P.border }]}><Text style={text}>Süzgeçleri uygula</Text></Pressable>
    <Pressable testID="history-clear-filters" accessibilityRole="button" onPress={() => apply(true)}
      style={[styles.control, { borderColor: P.border }]}><Text style={text}>Süzgeçleri temizle</Text></Pressable>
    <Text accessibilityLiveRegion="polite" style={{ ...text, color: P.muted }}>
      Gösterilen: {appliedLabel} · {applied.filters.startDate ?? 'İlk kayıt'} — {applied.filters.endDate ?? 'Son kayıt'}
    </Text>
    <HistoryResults key={`${owner}:${roomId}:${applied.revision}`} owner={owner} roomId={roomId}
      filters={applied.filters} revision={applied.revision} />
  </View>;
}

function HistoryResults({ owner, roomId, filters, revision }: {
  owner: string; roomId: string; filters: Filters; revision: number;
}) {
  const P = useTheme().magazine;
  const [refreshPending, setRefreshPending] = useState(false);
  const history = useInfiniteQuery({
    queryKey: [...scoped(getGetChatRoomHistoryQueryKey(roomId, filters), owner), revision],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => getChatRoomHistory(roomId,
      { ...filters, cursor: pageParam }, { ...actorRequest(owner), signal }),
    getNextPageParam: page => page.nextCursor ?? undefined,
    gcTime: 0,
    staleTime: 0,
    refetchInterval: 20000,
  });
  const text = { color: P.text, fontFamily: F.body, fontSize: 15 } as const;
  // A failed authorization/refetch must not keep cached administrative data visible.
  const entries = history.isError ? [] : history.data?.pages.flatMap(page => page.items) ?? [];
  const busy = history.isFetching;
  const refresh = async () => {
    setRefreshPending(true);
    try {
      await history.refetch();
    } finally {
      setRefreshPending(false);
    }
  };
  const control = (label: string, onPress: () => void) => <Pressable accessibilityRole="button" testID={`history-${label}`}
    accessibilityLabel={label} accessibilityState={{ disabled: busy }} disabled={busy} onPress={onPress}
    style={{ padding: 12, marginVertical: 5, borderWidth: 1, borderColor: P.border, borderRadius: 12, opacity: busy ? .45 : 1 }}>
    <Text style={text}>{label}</Text>
  </Pressable>;
  return <View>
    {history.isPending ? <ActivityIndicator accessibilityLabel="Yönetim geçmişi yükleniyor" color={P.text} /> : null}
    {history.isError ? <Text accessibilityRole="alert" style={{ ...text, color: P.danger }}>
      Yönetim geçmişi alınamadı veya erişim yetkisi değişti. Yenileyip tekrar dene.
    </Text> : null}
    {!history.isPending && !history.isError && entries.length === 0 ? <Text style={{ ...text, color: P.muted }}>
      Seçili süzgeçlere uygun kayıtlı işlem yok.
    </Text> : null}
    {entries.map(entry => <View key={entry.id} testID={`chat-room-history-${entry.id}`}
      style={{ paddingVertical: 14, borderBottomWidth: 1, borderColor: P.border, gap: 6 }}>
      <Text allowFontScaling accessibilityRole="text" style={{ ...text, fontFamily: F.semi }}>{labels[entry.action]}</Text>
      <Text allowFontScaling accessibilityRole="text" style={text}>İşlem tarihi: {new Date(entry.createdAt).toLocaleString('tr-TR')}</Text>
      <Text allowFontScaling accessibilityRole="text" accessibilityLabel={`Kayıtlı yönetici kimliği: ${entry.actorId || 'Kaydedilmemiş'}`}
        selectable textBreakStrategy="simple" style={{ ...text, flexShrink: 1 }}>
        Kayıtlı yönetici kimliği: {entry.actorId || 'Kaydedilmemiş'}
      </Text>
      <Text allowFontScaling accessibilityRole="text" selectable style={{ ...text, color: P.muted, flexShrink: 1 }}>
        {entry.reason?.trim() ? `Açıklama: ${entry.reason}` : 'Açıklama kaydedilmemiş.'}
      </Text>
    </View>)}
    <Text testID="history-result-count" allowFontScaling accessibilityLiveRegion="polite" style={{ ...text, color: P.muted }}>
      Gösterilen kayıt sayısı: {entries.length}
    </Text>
    {refreshPending || history.isFetchingNextPage ? <Text testID="history-loading-status"
      accessibilityRole="text" accessibilityLiveRegion="polite" style={{ ...text, color: P.muted }}>
      {history.isFetchingNextPage ? 'Önceki işlemler yükleniyor.' : 'Yönetim geçmişi yenileniyor.'}
    </Text> : null}
    {history.isFetching && !history.isPending ? <ActivityIndicator
      accessibilityLabel={history.isFetchingNextPage ? 'Önceki işlemler yükleniyor' : 'Yönetim geçmişi güncelleniyor'}
      color={P.text} /> : null}
    {control('Geçmişi yenile', () => { void refresh(); })}
    {!history.isError && history.hasNextPage ? control('Önceki işlemleri yükle', () => { void history.fetchNextPage(); }) : null}
  </View>;
}

const styles = StyleSheet.create({
  container: { marginTop: 20, gap: 8 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  control: { minHeight: 44, padding: 12, marginVertical: 5, borderWidth: 1, borderRadius: 12 },
});
