import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { Image } from 'expo-image';
import { fetch as expoFetch } from 'expo/fetch';
import { File, Paths } from 'expo-file-system';
import { Feather } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import {
  getCommunityChatPaymentReceipt, getGetAdminCommunityChatPaymentRequestsQueryKey,
  getGetPromotedBooksQueryKey, getGetDiscoveryBooksQueryKey,
  useDecideAdminCommunityChatPaymentRequest, useGetAdminCommunityChatPaymentRequests,
} from '@workspace/api-client-react';
import { apiError } from '@/components/bulletins/common';
import { FoilButton, Notice, StateCard, useKitStyles } from '@/components/profile/kit';
import { F } from '@/components/ui';
import { actorRequest, scoped, useOwnerGuard } from '@/components/profile/hooks';
import { useTheme } from '@/hooks/useTheme';

const params = { purpose: 'book_promotion' as const };
const stateText: Record<string, string> = {
  awaiting_payment: 'Ödeme bekleniyor', awaiting_receipt: 'Dekont bekleniyor',
  under_review: 'İncelemede', approved: 'Onaylandı', rejected: 'Reddedildi',
};
const formatTry = (kurus: number) => new Intl.NumberFormat('tr-TR', {
  style: 'currency', currency: 'TRY', minimumFractionDigits: 2, maximumFractionDigits: 2,
}).format(kurus / 100);

export function AdminBookPromotionPayments({ userId, live }: { userId: string; live: boolean }) {
  const { magazine: P } = useTheme();
  const s = useStyles();
  const k = useKitStyles();
  const qc = useQueryClient();
  const alive = useOwnerGuard(userId);
  const queryKey = scoped(getGetAdminCommunityChatPaymentRequestsQueryKey(params), userId);
  const payments = useGetAdminCommunityChatPaymentRequests(params, {
    request: actorRequest(userId),
    query: { enabled: !!userId, queryKey, refetchInterval: live ? 30_000 : false },
  });
  const decide = useDecideAdminCommunityChatPaymentRequest({ request: actorRequest(userId) });
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [receiptId, setReceiptId] = useState<string | null>(null);
  const [receiptUri, setReceiptUri] = useState<string | null>(null);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [receiptError, setReceiptError] = useState(false);

  useEffect(() => {
    if (!receiptId) return;
    let active = true;
    let objectUrl: string | null = null;
    let cacheFile: File | null = null;
    const controller = new AbortController();
    setReceiptUri(null); setReceiptLoading(true); setReceiptError(false);
    getCommunityChatPaymentReceipt(receiptId, {
      ...actorRequest(userId), signal: controller.signal,
      responseType: 'blob', fetcher: expoFetch as typeof globalThis.fetch,
    }).then(async (blob) => {
      if (!active) return;
      if (Platform.OS === 'web') objectUrl = URL.createObjectURL(blob);
      else {
        cacheFile = new File(Paths.cache, `book-promotion-receipt-${receiptId}.jpg`);
        await cacheFile.write(new Uint8Array(await blob.arrayBuffer()));
        objectUrl = cacheFile.uri;
      }
      if (active) setReceiptUri(objectUrl);
    }).catch(() => { if (active) setReceiptError(true); })
      .finally(() => { if (active) setReceiptLoading(false); });
    return () => {
      active = false; controller.abort();
      if (objectUrl?.startsWith('blob:')) URL.revokeObjectURL(objectUrl);
      if (cacheFile?.exists) cacheFile.delete();
    };
  }, [receiptId, userId]);

  const refresh = async () => Promise.all([
    qc.invalidateQueries({ queryKey: getGetAdminCommunityChatPaymentRequestsQueryKey(params) }),
    qc.invalidateQueries({ queryKey: getGetPromotedBooksQueryKey() }),
    qc.invalidateQueries({ queryKey: getGetDiscoveryBooksQueryKey() }),
  ]);
  const decidePayment = async (id: string, decision: 'approve' | 'reject') => {
    if (busyId) return;
    const reason = (reasons[id] ?? '').trim();
    if (reason.length < 3) { setError('Karar açıklaması en az 3 karakter olmalı.'); return; }
    setBusyId(id); setError(''); setNotice('');
    try {
      await decide.mutateAsync({ id, data: { decision, reason } });
      if (!alive()) return;
      await refresh();
      setNotice(decision === 'approve' ? 'Ödeme doğrulandı; seçilen gün sayısı için kitap önerilere eklendi.' : 'Ödeme ve tanıtım talebi reddedildi.');
      setReasons(old => ({ ...old, [id]: '' }));
    } catch (cause) { if (alive()) setError(apiError(cause, 'Ödeme kararı kaydedilemedi.')); }
    finally { if (alive()) setBusyId(null); }
  };

  return <View testID="admin-book-promotion-payment-queue" style={{ gap: 10 }}>
    <View style={[k.card, s.panel]}>
      <View style={s.headingRow}><Feather name="credit-card" size={17} color={P.gold} /><Text style={[s.heading, { color: P.text }]}>Kitap tanıtımı ödeme kuyruğu</Text></View>
      <Text style={[s.sub, { color: P.muted }]}>Banka hareketini ve dekontu kontrol edin. Onayda tanıtım süresi başlar.</Text>
      {error ? <Notice tone="error" text={error} testID="admin-book-payment-error" /> : null}
      {notice ? <Notice text={notice} testID="admin-book-payment-notice" /> : null}
      {payments.isLoading && !payments.data ? <ActivityIndicator color={P.gold} />
        : payments.isError ? <StateCard icon="wifi-off" title="Ödeme kuyruğu yüklenemedi"
          text={apiError(payments.error, 'Bağlantıyı kontrol edin.')}
          action={{ label: 'Yeniden dene', testID: 'admin-book-payment-retry', onPress: () => void payments.refetch() }} />
          : !payments.data?.length ? <StateCard icon="inbox" title="İncelenecek ödeme yok" text="Yeni dekontlar burada görünür." />
            : payments.data.map((payment) => <View key={payment.id} testID={`admin-book-payment-${payment.id}`}
              style={[s.request, { borderColor: P.border }]}>
              <View style={{ gap: 3 }}>
                <Text style={[s.bookTitle, { color: P.text }]}>{payment.promotionBookTitle || 'Kitap bilgisi bulunamadı'}</Text>
                <Text style={[s.meta, { color: P.muted }]}>{payment.nickname} · {payment.durationDays} gün · {formatTry(payment.amountKurus)}</Text>
                <Text style={[s.meta, { color: P.muted }]}>{stateText[payment.status] ?? payment.status} · {new Date(payment.createdAt).toLocaleString('tr-TR')}</Text>
              </View>
              <View style={[s.details, { backgroundColor: P.input }]}>
                <Text style={[s.meta, { color: P.text }]}>Referans: {payment.referenceCode}</Text>
                <Text style={[s.meta, { color: P.text }]}>Banka işlemi: {payment.bankReference || 'Henüz girilmedi'}</Text>
                <Text style={[s.meta, { color: P.text }]}>Ödeme tarihi: {payment.paymentDate ? new Date(payment.paymentDate).toLocaleDateString('tr-TR') : 'Henüz girilmedi'}</Text>
              </View>
              {payment.receiptReady ? <Pressable testID={`admin-book-payment-receipt-${payment.id}`}
                onPress={() => setReceiptId(payment.id)} style={[s.receipt, { borderColor: P.border }]}>
                <Feather name="image" size={15} color={P.gold} /><Text style={[s.meta, { color: P.text }]}>Dekontu görüntüle</Text>
              </Pressable> : <Text style={[s.meta, { color: P.muted }]}>Dekont yüklenmedi</Text>}
              {payment.status !== 'approved' && payment.status !== 'rejected' ? <>
                <TextInput value={reasons[payment.id] ?? ''} onChangeText={(value) => setReasons(old => ({ ...old, [payment.id]: value }))}
                  placeholder="Karar açıklaması (en az 3 karakter)" placeholderTextColor={P.muted}
                  maxLength={300} multiline style={[s.reason, { color: P.text, borderColor: P.border }]} />
                <View style={s.actions}>
                  <FoilButton label="Reddet" icon="x" variant="outline" testID={`admin-book-payment-reject-${payment.id}`}
                    busy={busyId === payment.id} disabled={!!busyId} onPress={() => void decidePayment(payment.id, 'reject')} />
                  <FoilButton label="Ödemeyi doğrula ve öner" icon="check" testID={`admin-book-payment-approve-${payment.id}`}
                    busy={busyId === payment.id} disabled={!!busyId || !payment.receiptReady || !payment.bankReference}
                    onPress={() => void decidePayment(payment.id, 'approve')} />
                </View>
              </> : <Text style={[s.meta, { color: P.muted }]}>Karar: {payment.decisionReason || stateText[payment.status]}</Text>}
            </View>)}
    </View>
    <Modal visible={!!receiptId} transparent animationType="fade" onRequestClose={() => setReceiptId(null)}>
      <Pressable style={s.scrim} onPress={() => setReceiptId(null)}>
        <View style={[s.receiptModal, { backgroundColor: P.card, borderColor: P.border }]} onStartShouldSetResponder={() => true}>
          {receiptLoading ? <ActivityIndicator color={P.gold} />
            : receiptError ? <Text style={[s.meta, { color: P.text }]}>Dekont açılamadı.</Text>
              : receiptUri ? <Image source={{ uri: receiptUri }} contentFit="contain" style={{ width: '100%', height: '100%' }} /> : null}
        </View>
      </Pressable>
    </Modal>
  </View>;
}

const useStyles = () => {
  const { magazine: P } = useTheme();
  return StyleSheet.create({
    panel: { padding: 13, gap: 9 },
    headingRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    heading: { fontFamily: F.serifBold, fontSize: 17 },
    sub: { fontFamily: F.body, fontSize: 11, lineHeight: 16 },
    request: { gap: 9, borderWidth: 1, borderRadius: 12, padding: 11, backgroundColor: P.card },
    bookTitle: { fontFamily: F.serifBold, fontSize: 15 },
    meta: { fontFamily: F.body, fontSize: 10, lineHeight: 15 },
    details: { gap: 3, borderRadius: 8, padding: 9 },
    receipt: { flexDirection: 'row', alignItems: 'center', gap: 7, borderWidth: 1, borderRadius: 8, padding: 9 },
    reason: { minHeight: 42, borderWidth: 1, borderRadius: 8, padding: 8, fontFamily: F.body, fontSize: 11 },
    actions: { flexDirection: 'row', gap: 7, flexWrap: 'wrap' },
    scrim: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 12, backgroundColor: 'rgba(0,0,0,0.8)' },
    receiptModal: { width: '100%', maxWidth: 620, height: '85%', borderWidth: 1, borderRadius: 12, overflow: 'hidden', padding: 8, alignItems: 'center', justifyContent: 'center' },
  });
};
