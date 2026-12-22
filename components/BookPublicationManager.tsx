import React, { useState } from 'react';
import { ActivityIndicator, Modal, Pressable, View } from 'react-native';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQueryClient } from '@tanstack/react-query';
import {
  useGetAdminBookPublication, getGetAdminBookPublicationQueryKey, useChangeAdminBookPublication,
  type BookPublicationInput, type BookRemovalReason,
} from '@workspace/api-client-react';
import { useTheme } from '@/hooks/useTheme';
import { actorRequest, scoped } from '@/components/profile/hooks';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { F } from '@/components/ui';

export const BOOK_REMOVAL_REASONS: Record<BookRemovalReason, string> = {
  content_rules: 'İçerik kurallarına aykırılık',
  copyright: 'Telif hakkı veya yayın izni sorunu',
  book_information: 'Yanlış veya eksik kitap bilgisi',
  user_report: 'Kullanıcı şikâyeti',
  admin_decision: 'Yönetici kararı',
  other: 'Diğer',
};
const dateText = (value: string | null) => value ? new Date(value).toLocaleString('tr-TR') : 'Kayıt yok';
function duration(value: number) {
  const days = Math.floor(value / 86400), hours = Math.floor(value % 86400 / 3600), minutes = Math.floor(value % 3600 / 60);
  return `${days} gün ${hours} saat ${minutes} dakika ${value % 60} saniye`;
}
export function parseBookRemovalLocalDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) throw new Error('Tarihi YYYY-AA-GG SS:DD biçiminde yazın.');
  const [, y, m, d, h, min] = match.map(Number);
  const date = new Date(y, m - 1, d, h, min);
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d || date.getHours() !== h || date.getMinutes() !== min)
    throw new Error('Geçerli bir tarih ve saat yazın.');
  if (date.getTime() <= Date.now()) throw new Error('Gelecekte bir tarih ve saat seçin.');
  return date.toISOString();
}

export function BookPublicationManager({ bookId, title, userId, live }: {
  bookId: string; title: string; userId: string; live: boolean;
}) {
  const { magazine: P } = useTheme();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<BookRemovalReason | null>(null);
  const [explanation, setExplanation] = useState('');
  const [scheduled, setScheduled] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const qc = useQueryClient();
  const insets = useSafeAreaInsets();
  const queryKey = scoped(getGetAdminBookPublicationQueryKey(bookId), userId);
  const q = useGetAdminBookPublication(bookId, {
    request: actorRequest(userId),
    query: { queryKey, enabled: open && live, staleTime: 0, refetchInterval: open ? 15_000 : false },
  });
  const mutation = useChangeAdminBookPublication({ request: actorRequest(userId) });
  const text = { color: P.text, fontFamily: F.body, fontSize: 14 } as const;
  const inputStyle = { color: P.text, backgroundColor: P.input, borderColor: P.border, borderWidth: 1, borderRadius: 10, padding: 12, fontFamily: F.body } as const;

  async function act(input: BookPublicationInput) {
    setError(null); setNotice(null);
    try {
      const state = await mutation.mutateAsync({ id: bookId, data: input });
      qc.setQueryData(queryKey, state);
      setReason(null); setExplanation(''); setScheduled('');
      setNotice(input.action === 'republish' ? 'Kitap yeniden yayınlandı; önceki kayıtlar korundu.'
        : input.action === 'cancel' ? 'Kaldırma planı iptal edildi; kayıt geçmişte korundu.'
          : input.action === 'schedule' ? 'Otomatik kaldırma planı kaydedildi.' : 'Kitap yayından kaldırıldı; içerik ve geçmiş silinmedi.');
      await qc.invalidateQueries();
    } catch (cause) {
      const body = (cause as { data?: { error?: string } })?.data;
      setError(body?.error ?? (cause instanceof Error ? cause.message : 'İşlem tamamlanamadı.'));
    }
  }
  function remove(schedule: boolean) {
    setError(null);
    if (!reason) { setError('Önce bir kaldırma nedeni seçin.'); return; }
    try {
      const scheduledFor = schedule ? parseBookRemovalLocalDate(scheduled) : undefined;
      void act({ action: schedule ? 'schedule' : 'remove', reason, explanation, ...(scheduledFor ? { scheduledFor } : {}) });
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Tarih geçersiz.'); }
  }
  function button(label: string, id: string, onPress: () => void, disabled = false, danger = false) {
    return <Pressable key={id} testID={id} accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => ({ padding: 12, borderRadius: 10, borderWidth: 1, borderColor: danger ? P.danger : P.border,
        opacity: disabled ? 0.45 : pressed ? 0.65 : 1, backgroundColor: P.card })}>
      <Text style={[text, { color: danger ? P.danger : P.text, fontFamily: F.semi }]}>{label}</Text>
    </Pressable>;
  }
  const state = q.data;
  return <>
    {button('Yayın yönetimi ve geçmiş', `book-publication-open-${bookId}`, () => {
      setError(null); setNotice(null); setReason(null); setExplanation(''); setScheduled(''); setOpen(true);
    })}
    <Modal visible={open} animationType="slide" onRequestClose={() => { if (!mutation.isPending) setOpen(false); }}>
      <View style={{ flex: 1, backgroundColor: P.background, paddingTop: insets.top, paddingBottom: insets.bottom }}>
        <View style={{ padding: 18, gap: 12 }}>
          <Text accessibilityRole="header" style={[text, { fontFamily: F.serifBold, fontSize: 24 }]}>Kitap yayın yönetimi</Text>
          <Text style={text}>{title}</Text>
          {button('Kapat', 'book-publication-close', () => setOpen(false), mutation.isPending)}
        </View>
        <KeyboardAwareScrollViewCompat bottomOffset={30} contentContainerStyle={{ padding: 18, gap: 14, paddingBottom: 40 }}>
          {q.isLoading ? <ActivityIndicator color={P.text} /> : null}
          {q.isError ? <>
            <Text accessibilityRole="alert" style={{ color: P.danger }}>Yayın bilgileri yüklenemedi.</Text>
            {button('Tekrar dene', 'book-publication-retry', () => { void q.refetch(); })}
          </> : null}
          {state ? <>
            <View style={{ gap: 6 }}>
              <Text style={text}>İlk yayın: {dateText(state.firstPublishedAt)}</Text>
              <Text style={text}>Son yayın: {dateText(state.publishedAt)}</Text>
              <Text style={text}>Planlanan kaldırma: {dateText(state.scheduledAt)}</Text>
              <Text style={text}>Gerçekleşen kaldırma: {dateText(state.removedAt)}</Text>
              <Text style={text}>Toplam yayın süresi: {duration(state.totalPublishedSeconds)}</Text>
              <Text style={text}>Tarih ve saatler cihazınızın yerel saat diliminde gösterilir. Eski kitapların bilinmeyen yayın tarihleri tahmin edilmez.</Text>
              {state.moderationHidden ? <Text style={{ color: P.danger }}>Kitabın ayrıca içerik denetimi engeli var. Yeniden yayınlamadan önce bu engel kaldırılmalıdır.</Text> : null}
            </View>
            {state.canRemove ? <>
              <Text style={[text, { fontFamily: F.semi }]}>Kaldırma nedeni (zorunlu)</Text>
              <View accessibilityRole="radiogroup" style={{ gap: 8 }}>
                {(Object.entries(BOOK_REMOVAL_REASONS) as [BookRemovalReason, string][]).map(([key, label]) =>
                  <Pressable key={key} testID={`book-removal-reason-${key}`} accessibilityRole="radio"
                    accessibilityState={{ checked: reason === key }} accessibilityLabel={label} disabled={mutation.isPending}
                    onPress={() => setReason(key)} style={{ padding: 12, borderRadius: 10, borderColor: P.border, borderWidth: reason === key ? 2 : 1, backgroundColor: reason === key ? P.input : P.card }}>
                    <Text style={text}>{reason === key ? '● ' : '○ '}{label}</Text>
                  </Pressable>)}
              </View>
              <TextInput testID="book-removal-explanation" accessibilityLabel="Yönetici açıklaması"
                placeholder="Yönetici açıklaması (isteğe bağlı)" placeholderTextColor={P.muted}
                value={explanation} onChangeText={setExplanation} maxLength={2000} multiline
                editable={!mutation.isPending} style={[inputStyle, { minHeight: 90, textAlignVertical: 'top' }]} />
              <Text style={text}>Bu işlemler kitabı silmez. Kaldırılan kitap ana sayfada, önerilerde ve herkese açık kitap bağlantılarında görünmez.</Text>
              {button('Hemen yayından kaldır', 'book-remove-now', () => remove(false), mutation.isPending, true)}
              <Text style={text}>Planlanan tarih ve saat · YYYY-AA-GG SS:DD</Text>
              <TextInput testID="book-removal-scheduled-for" accessibilityLabel="Planlanan kaldırma tarihi ve saati"
                placeholder="Örnek: 2027-01-31 18:30" placeholderTextColor={P.muted} value={scheduled} onChangeText={setScheduled}
                autoCapitalize="none" maxLength={16} editable={!mutation.isPending} style={inputStyle} />
              {button(state.scheduledAt ? 'Kaldırma planını değiştir' : 'Otomatik kaldırmayı planla', 'book-schedule-removal', () => remove(true), mutation.isPending)}
            </> : null}
            {state.scheduledAt ? button('Kaldırma planını iptal et', 'book-cancel-removal', () => { void act({ action: 'cancel' }); }, mutation.isPending) : null}
            {state.canRepublish ? button('Kitabı yeniden yayınla', 'book-republish', () => { void act({ action: 'republish' }); }, mutation.isPending || state.moderationHidden) : null}
            {mutation.isPending ? <ActivityIndicator color={P.text} /> : null}
            <Text accessibilityRole="header" style={[text, { fontFamily: F.serifBold, fontSize: 21 }]}>Kalıcı kaldırma geçmişi</Text>
            {!state.history.length ? <Text style={text}>Henüz kaldırma kaydı yok.</Text> : null}
            {state.history.map(record => <View key={record.id} testID={`book-removal-history-${record.id}`}
              style={{ padding: 14, borderWidth: 1, borderColor: P.border, borderRadius: 12, gap: 7, backgroundColor: P.card }}>
              <Text style={[text, { fontFamily: F.semi }]}>{record.title} · {record.authorName}</Text>
              <Text style={text}>Durum: {record.status === 'scheduled' ? 'Planlandı' : record.status === 'removed' ? 'Kaldırıldı' : 'Plan iptal edildi'}</Text>
              <Text style={text}>İlk yayın: {dateText(record.firstPublishedAt)}</Text>
              <Text style={text}>Bu dönemin yayını: {dateText(record.publishedSince)}</Text>
              <Text style={text}>Planlanan: {dateText(record.scheduledFor)}</Text>
              <Text style={text}>Kaldırıldığı an: {dateText(record.removedAt)}</Text>
              <Text style={text}>Bu dönem yayında: {record.publishedSeconds === null ? 'Henüz gerçekleşmedi' : duration(record.publishedSeconds)}</Text>
              <Text style={text}>Kaldırıldığında toplam: {record.totalPublishedSeconds === null ? 'Henüz gerçekleşmedi' : duration(record.totalPublishedSeconds)}</Text>
              <Text style={text}>Neden: {BOOK_REMOVAL_REASONS[record.reason]}</Text>
              <Text style={text}>Açıklama: {record.explanation || 'Yok'}</Text>
              <Text style={text}>İşlemi yapan: {record.actorName} · {record.actorId}</Text>
              <Text style={text}>İşlem tarihi: {dateText(record.createdAt)}</Text>
              {record.cancelledAt ? <Text style={text}>İptal: {dateText(record.cancelledAt)} · {record.cancelledByName} · {record.cancelledById}</Text> : null}
              {record.republishedAt ? <Text style={text}>Yeniden yayın: {dateText(record.republishedAt)} · {record.republishedByName} · {record.republishedById}</Text> : null}
            </View>)}
          </> : null}
          {error ? <Text testID="book-publication-error" accessibilityRole="alert" style={{ color: P.danger }}>{error}</Text> : null}
          {notice ? <Text testID="book-publication-success" accessibilityLiveRegion="polite" style={text}>{notice}</Text> : null}
        </KeyboardAwareScrollViewCompat>
      </View>
    </Modal>
  </>;
}
