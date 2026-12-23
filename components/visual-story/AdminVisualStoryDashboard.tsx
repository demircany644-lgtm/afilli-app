import React, { useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, TextInput as RNTextInput, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import {
  useGetAdminVisualStorySettings, getGetAdminVisualStorySettingsQueryKey,
  getGetVisualStoryAccessQueryKey,
  useUpdateAdminVisualStorySettings,
  useGetAdminVisualStoryPayments, getGetAdminVisualStoryPaymentsQueryKey,
  useDecideAdminVisualStoryPayment,
  useGetAdminVisualStoryChapterRequests, getGetAdminVisualStoryChapterRequestsQueryKey,
  useOfferAdminVisualStoryChapterRequest,
  useGetAdminVisualStories, getGetAdminVisualStoriesQueryKey, useModerateVisualStoryBook,
  useGetAdminVisualStoryEvents, getGetAdminVisualStoryEventsQueryKey,
} from '@workspace/api-client-react';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { TopBar } from '@/components/bulletins/TopBar';
import { useColors } from '@/hooks/useColors';

function Input({ value, onChangeText, placeholder, testID }: { value: string; onChangeText: (value: string) => void; placeholder: string; testID: string }) {
  const colors = useColors();
  return <RNTextInput testID={testID} value={value} onChangeText={onChangeText} placeholder={placeholder}
    placeholderTextColor={colors.mutedForeground} style={[styles.input, { borderColor: colors.border, color: colors.foreground }]} />;
}

type SettingsFeedback = { text: string; tone: 'working' | 'success' | 'error' };

export function AdminVisualStoryDashboard() {
  const colors = useColors();
  const queryClient = useQueryClient();
  const settingsKey = getGetAdminVisualStorySettingsQueryKey();
  const paymentParams = { status: 'under_review' as const, offset: 0 };
  const requestParams = { offset: 0 };
  const bookParams = { offset: 0 };
  const eventParams = { offset: 0 };
  const settings = useGetAdminVisualStorySettings({ query: { queryKey: settingsKey, refetchOnMount: 'always' } });
  const payments = useGetAdminVisualStoryPayments(paymentParams, { query: { queryKey: getGetAdminVisualStoryPaymentsQueryKey(paymentParams), refetchOnMount: 'always' } });
  const requests = useGetAdminVisualStoryChapterRequests(requestParams, { query: { queryKey: getGetAdminVisualStoryChapterRequestsQueryKey(requestParams), refetchOnMount: 'always' } });
  const books = useGetAdminVisualStories(bookParams, { query: { queryKey: getGetAdminVisualStoriesQueryKey(bookParams), refetchOnMount: 'always' } });
  const events = useGetAdminVisualStoryEvents(eventParams, { query: { queryKey: getGetAdminVisualStoryEventsQueryKey(eventParams), refetchOnMount: 'always' } });
  const updateSettings = useUpdateAdminVisualStorySettings();
  const decidePayment = useDecideAdminVisualStoryPayment();
  const offerRequest = useOfferAdminVisualStoryChapterRequest();
  const moderateBook = useModerateVisualStoryBook();
  const [price, setPrice] = useState('');
  const [settingsReason, setSettingsReason] = useState('');
  const [decisionReason, setDecisionReason] = useState('');
  const [requestFields, setRequestFields] = useState<Record<string, { chapters: string; price: string; reason: string }>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [settingsFeedback, setSettingsFeedback] = useState<SettingsFeedback | null>(null);

  const refresh = async () => Promise.all([
    queryClient.invalidateQueries({ queryKey: settingsKey }),
    queryClient.invalidateQueries({ queryKey: getGetVisualStoryAccessQueryKey() }),
    queryClient.invalidateQueries({ queryKey: getGetAdminVisualStoryPaymentsQueryKey() }),
    queryClient.invalidateQueries({ queryKey: getGetAdminVisualStoryChapterRequestsQueryKey() }),
    queryClient.invalidateQueries({ queryKey: getGetAdminVisualStoriesQueryKey() }),
    queryClient.invalidateQueries({ queryKey: getGetAdminVisualStoryEventsQueryKey() }),
  ]);
  const saveSettings = async (accessEnabled: boolean, chapterRequestsEnabled: boolean) => {
    const value = price.trim() ? Number(price) : settings.data?.creatorAccessPriceTry ?? null;
    if (value !== null && (!Number.isInteger(value) || value < 1 || value > 1_000_000)) {
      setSettingsFeedback({ tone: 'error', text: 'Erişim ücreti 1 ile 1.000.000 TL arasında tam sayı olmalı.' });
      return;
    }
    if (accessEnabled && !value) {
      setSettingsFeedback({ tone: 'error', text: 'Erişimi açmadan önce tek seferlik ücreti gir.' });
      return;
    }
    if (settingsReason.trim().length < 3) {
      setSettingsFeedback({ tone: 'error', text: 'İşlemi uygulamak için en az 3 karakterli yönetici gerekçesi yaz.' });
      return;
    }
    setSettingsFeedback({ tone: 'working', text: 'Ayarlar kaydediliyor…' });
    try {
      const saved = await updateSettings.mutateAsync({
        data: { creatorAccessPriceTry: value, accessEnabled, chapterRequestsEnabled, reason: settingsReason.trim() },
      });
      queryClient.setQueryData(settingsKey, saved);
      setSettingsFeedback({ tone: 'success', text: 'Ayarlar kaydedildi. Yazar ekranlarında en geç 5 saniye içinde güncellenir.' });
      setSettingsReason('');
      setPrice('');
      await refresh();
    } catch (error) {
      setSettingsFeedback({ tone: 'error', text: error instanceof Error ? error.message : 'Ayarlar kaydedilemedi.' });
    }
  };
  const decide = async (id: string, decision: 'approve' | 'reject') => {
    if (decisionReason.trim().length < 3) { setNotice('Ödeme kararı için en az 3 karakterli gerekçe yaz.'); return; }
    try {
      await decidePayment.mutateAsync({ id, data: { decision, reason: decisionReason.trim() } });
      setDecisionReason('');
      setNotice('Ödeme kararı kaydedildi.');
      await refresh();
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Ödeme kararı kaydedilemedi.'); }
  };
  const offer = async (id: string, decision: 'offer' | 'reject') => {
    const values = requestFields[id] ?? { chapters: '5', price: '', reason: '' };
    const offeredChapters = Number(values.chapters);
    const offeredPriceTry = Number(values.price);
    if (values.reason.trim().length < 3) { setNotice('Talep kararı için en az 3 karakterli gerekçe yaz.'); return; }
    if (decision === 'offer' && (!Number.isInteger(offeredChapters) || offeredChapters < 5 || offeredChapters % 5 !== 0
      || !Number.isInteger(offeredPriceTry) || offeredPriceTry < 1)) {
      setNotice('Teklif edilen bölüm sayısı 5’in katı, ücret ise pozitif tam sayı olmalı.');
      return;
    }
    try {
      await offerRequest.mutateAsync({
        id,
        data: { decision, reason: values.reason.trim(), ...(decision === 'offer' ? { offeredChapters, offeredPriceTry } : {}) },
      });
      setNotice('Bölüm talebi kararı kaydedildi.');
      await refresh();
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Bölüm talebi kararı kaydedilemedi.'); }
  };
  const toggleBook = async (id: string, hidden: boolean) => {
    if (decisionReason.trim().length < 3) { setNotice('İçerik kararı için en az 3 karakterli gerekçe yaz.'); return; }
    try {
      await moderateBook.mutateAsync({ id, data: { hidden, reason: decisionReason.trim() } });
      setNotice('İçerik görünürlüğü değiştirildi.');
      setDecisionReason('');
      await refresh();
    } catch (error) { setNotice(error instanceof Error ? error.message : 'İçerik kararı kaydedilemedi.'); }
  };

  const loading = settings.isLoading || payments.isLoading || requests.isLoading || books.isLoading;
  const error = settings.error || payments.error || requests.error || books.error;
  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <TopBar title="Görsel Hikâye Yönetimi" backTo="/admin" />
      <ScrollView testID="admin-visual-story-dashboard" contentContainerStyle={styles.page}>
        <Text style={[styles.eyebrow, { color: colors.gold }]}>YÖNETİCİ PANELİ</Text>
        <Text accessibilityRole="header" style={[styles.heading, { color: colors.foreground }]}>Görsel Hikâyeler</Text>
        {loading ? <ActivityIndicator color={colors.gold} style={{ margin: 18 }} /> : null}
        {error ? <View style={[styles.card, { borderColor: colors.border }]}>
          <Text style={{ color: colors.destructive }}>Yönetici verileri yüklenemedi veya bu hesapta erişim yok.</Text>
          <Pressable testID="admin-visual-story-retry" onPress={() => void refresh()}><Text style={{ color: colors.primary }}>Yeniden yükle</Text></Pressable>
        </View> : null}

        {settings.data ? (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.section, { color: colors.foreground }]}>Erişim ve talep ayarları</Text>
            <Text style={{ color: colors.mutedForeground, lineHeight: 18 }}>
              IBAN, banka ve alıcı bilgileri mevcut üyelik ödeme ayarlarından gelir. Bu ekranda gerçek tahsilat yapılmaz.
            </Text>
            <Text style={{ color: colors.foreground }}>Mevcut: {settings.data.creatorAccessPriceTry?.toLocaleString('tr-TR') ?? 'Ücret yok'} TL · {settings.data.checkoutAvailable ? 'Ödeme kullanılabilir' : 'IBAN/ücret tamamlanmalı'}</Text>
            <Input testID="admin-visual-story-price" value={price} onChangeText={(value) => { setPrice(value); setSettingsFeedback(null); }} placeholder="Tek seferlik yazar erişim ücreti (TL)" />
            <Input testID="admin-visual-story-settings-reason" value={settingsReason}
              onChangeText={(value) => { setSettingsReason(value); setSettingsFeedback(null); }}
              placeholder="Değişiklik gerekçesi (en az 3 karakter)" />
            <View style={styles.actions}>
              <Pressable testID="admin-visual-story-enable-access" disabled={updateSettings.isPending}
                accessibilityRole="button" accessibilityState={{ busy: updateSettings.isPending, disabled: updateSettings.isPending }}
                onPress={() => void saveSettings(true, settings.data!.chapterRequestsEnabled)}
                style={[styles.button, { backgroundColor: colors.primary, opacity: updateSettings.isPending ? 0.65 : 1 }]}>
                <Text style={{ color: colors.primaryForeground, fontWeight: '700' }}>Yazar erişimini aç</Text>
              </Pressable>
              <Pressable testID="admin-visual-story-disable-access" disabled={updateSettings.isPending}
                accessibilityRole="button" accessibilityState={{ busy: updateSettings.isPending, disabled: updateSettings.isPending }}
                onPress={() => void saveSettings(false, settings.data!.chapterRequestsEnabled)}
                style={[styles.button, { borderColor: colors.border, borderWidth: 1, opacity: updateSettings.isPending ? 0.65 : 1 }]}>
                <Text style={{ color: colors.foreground, fontWeight: '700' }}>Yazar erişimini kapat</Text>
              </Pressable>
              <Pressable testID="admin-visual-story-toggle-requests" disabled={updateSettings.isPending}
                accessibilityRole="button" accessibilityState={{ busy: updateSettings.isPending, disabled: updateSettings.isPending }}
                onPress={() => void saveSettings(settings.data!.accessEnabled, !settings.data!.chapterRequestsEnabled)}
                style={[styles.button, { borderColor: colors.gold, borderWidth: 1, opacity: updateSettings.isPending ? 0.65 : 1 }]}>
                <Text style={{ color: colors.primary, fontWeight: '700' }}>{settings.data.chapterRequestsEnabled ? 'Bölüm taleplerini kapat' : 'Bölüm taleplerini aç'}</Text>
              </Pressable>
            </View>
            {settingsFeedback ? (
              <View testID="admin-visual-story-settings-feedback" accessibilityLiveRegion="polite" style={styles.settingsFeedback}>
                {settingsFeedback.tone === 'working' ? <ActivityIndicator size="small" color={colors.primary} /> : null}
                <Text style={{ flex: 1, color: settingsFeedback.tone === 'error' ? colors.destructive : colors.foreground }}>
                  {settingsFeedback.text}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}

        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.section, { color: colors.foreground }]}>Dekont onayı bekleyen ödemeler</Text>
          <Input testID="admin-visual-story-decision-reason" value={decisionReason} onChangeText={setDecisionReason} placeholder="Karar gerekçesi (en az 3 karakter)" />
          {!payments.data?.items.length ? <Text style={{ color: colors.mutedForeground }}>İncelenecek ödeme yok.</Text> : null}
          {payments.data?.items.map((payment) => (
            <View key={payment.id} testID={`admin-visual-story-payment-${payment.id}`} style={[styles.item, { borderColor: colors.border }]}>
              <Text style={{ color: colors.foreground, fontWeight: '700' }}>{payment.nickname} · {payment.amountTry.toLocaleString('tr-TR')} TL</Text>
              <Text style={{ color: colors.mutedForeground }}>{payment.purposeLabel}{payment.bookTitle ? ` · ${payment.bookTitle}` : ''}</Text>
              <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>Tarih: {payment.paymentDate ?? '—'} · İşlem no: {payment.bankReference ?? '—'} · Ref: {payment.referenceCode}</Text>
              {payment.receiptUrl ? <Image accessibilityLabel="Gönderilen dekont" source={{ uri: payment.receiptUrl }} style={styles.receipt} resizeMode="contain" /> : <Text style={{ color: colors.destructive }}>Dekont eksik</Text>}
              <View style={styles.actions}>
                <Pressable testID={`admin-visual-story-payment-approve-${payment.id}`} onPress={() => void decide(payment.id, 'approve')}
                  style={[styles.button, { backgroundColor: colors.primary }]}>
                  <Text style={{ color: colors.primaryForeground, fontWeight: '700' }}>Onayla</Text>
                </Pressable>
                <Pressable testID={`admin-visual-story-payment-reject-${payment.id}`} onPress={() => void decide(payment.id, 'reject')}
                  style={[styles.button, { borderColor: colors.destructive, borderWidth: 1 }]}>
                  <Text style={{ color: colors.destructive, fontWeight: '700' }}>Reddet</Text>
                </Pressable>
              </View>
            </View>
          ))}
        </View>

        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.section, { color: colors.foreground }]}>Bölüm artırma talepleri</Text>
          {!requests.data?.items.length ? <Text style={{ color: colors.mutedForeground }}>Bekleyen talep yok.</Text> : null}
          {requests.data?.items.filter((item) => ['pending', 'offered', 'awaiting_payment', 'under_review'].includes(item.status)).map((request) => {
            const fields = requestFields[request.id] ?? { chapters: String(request.requestedChapters), price: '', reason: '' };
            return (
              <View key={request.id} testID={`admin-visual-story-request-${request.id}`} style={[styles.item, { borderColor: colors.border }]}>
                <Text style={{ color: colors.foreground, fontWeight: '700' }}>{request.requesterNickname} · {request.bookTitle}</Text>
                <Text style={{ color: colors.mutedForeground }}>{request.requestedChapters} bölüm istendi · {request.status}</Text>
                {request.note ? <Text style={{ color: colors.mutedForeground }}>Not: {request.note}</Text> : null}
                <Input testID={`admin-visual-story-request-chapters-${request.id}`} value={fields.chapters}
                  onChangeText={(value) => setRequestFields((current) => ({ ...current, [request.id]: { ...fields, chapters: value.replace(/[^\d]/g, '') } }))}
                  placeholder="Teklif bölümü (5’in katı)" />
                <Input testID={`admin-visual-story-request-price-${request.id}`} value={fields.price}
                  onChangeText={(value) => setRequestFields((current) => ({ ...current, [request.id]: { ...fields, price: value.replace(/[^\d]/g, '') } }))}
                  placeholder="Teklif ücreti (TL)" />
                <Input testID={`admin-visual-story-request-reason-${request.id}`} value={fields.reason}
                  onChangeText={(value) => setRequestFields((current) => ({ ...current, [request.id]: { ...fields, reason: value } }))}
                  placeholder="Gerekçe" />
                <View style={styles.actions}>
                  <Pressable testID={`admin-visual-story-request-offer-${request.id}`} onPress={() => void offer(request.id, 'offer')}
                    style={[styles.button, { backgroundColor: colors.primary }]}>
                    <Text style={{ color: colors.primaryForeground, fontWeight: '700' }}>Ücretli teklif gönder</Text>
                  </Pressable>
                  <Pressable testID={`admin-visual-story-request-reject-${request.id}`} onPress={() => void offer(request.id, 'reject')}
                    style={[styles.button, { borderColor: colors.destructive, borderWidth: 1 }]}>
                    <Text style={{ color: colors.destructive, fontWeight: '700' }}>Reddet</Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
        </View>

        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.section, { color: colors.foreground }]}>İçerik denetimi</Text>
          {!books.data?.items.length ? <Text style={{ color: colors.mutedForeground }}>Görsel hikâye kaydı yok.</Text> : null}
          {books.data?.items.map((book) => (
            <View key={book.id} testID={`admin-visual-story-book-${book.id}`} style={[styles.item, { borderColor: colors.border }]}>
              <Text style={{ color: colors.foreground, fontWeight: '700' }}>{book.title} · {book.authorNickname}</Text>
              <Text style={{ color: colors.mutedForeground }}>{book.status} · {book.chapterCount} bölüm · {book.moderationHidden ? 'Gizli' : 'Görünür'}</Text>
              <View style={styles.actions}>
                <Pressable testID={`admin-visual-story-hide-${book.id}`} onPress={() => void toggleBook(book.id, !book.moderationHidden)}
                  style={[styles.button, { borderColor: colors.border, borderWidth: 1 }]}>
                  <Text style={{ color: colors.primary }}>{book.moderationHidden ? 'Yeniden görünür yap' : 'Görünürlüğü gizle'}</Text>
                </Pressable>
              </View>
            </View>
          ))}
        </View>

        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.section, { color: colors.foreground }]}>Yönetici işlem geçmişi</Text>
          {events.data?.items.slice(0, 12).map((event) => (
            <View key={event.id} style={[styles.event, { borderColor: colors.border }]}>
              <Text style={{ color: colors.foreground, fontWeight: '600' }}>{event.actorNickname} · {event.action}</Text>
              <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>{event.reason} · {new Date(event.createdAt).toLocaleString('tr-TR')}</Text>
            </View>
          ))}
        </View>
        {notice ? <Text accessibilityLiveRegion="polite" style={{ color: colors.destructive, marginVertical: 12 }}>{notice}</Text> : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  page: { paddingHorizontal: 14, paddingTop: 16, paddingBottom: 52, gap: 12 },
  eyebrow: { fontSize: 10, fontWeight: '700', letterSpacing: 1.3 },
  heading: { fontSize: 25, fontWeight: '700', marginBottom: 2 },
  card: { borderWidth: 1, borderRadius: 16, padding: 13, gap: 10 },
  section: { fontSize: 18, fontWeight: '700' },
  input: { minHeight: 42, borderWidth: 1, borderRadius: 11, paddingHorizontal: 11, fontSize: 13 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { minHeight: 40, borderRadius: 11, paddingHorizontal: 11, alignItems: 'center', justifyContent: 'center' },
  settingsFeedback: { minHeight: 34, flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 4 },
  item: { borderWidth: 1, borderRadius: 13, padding: 10, gap: 7 },
  receipt: { width: '100%', height: 180, borderRadius: 10 },
  event: { borderTopWidth: 1, paddingTop: 8, gap: 4 },
});
