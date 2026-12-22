import React, { useState } from 'react';
import { ActivityIndicator, Image, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import * as ImagePicker from 'expo-image-picker';
import { File } from 'expo-file-system';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { fetch as expoFetch } from 'expo/fetch';
import { randomUUID } from 'expo-crypto';
import { Feather } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import {
  getCommunityChatPaymentCheckout, getGetMyBookPromotionQueryKey,
  useCompleteCommunityChatPaymentReceiptUpload, useCreateCommunityChatPaymentRequest,
  useGetMyBookPromotion, useRequestCommunityChatPaymentReceiptUpload,
  useSubmitCommunityChatPaymentTransfer,
} from '@workspace/api-client-react';
import { apiError } from '@/components/bulletins/common';
import { FoilButton, Notice, StateCard, useKitStyles } from '@/components/profile/kit';
import { F, tap } from '@/components/ui';
import { actorRequest, scoped, useOwnerGuard } from '@/components/profile/hooks';
import { useTheme } from '@/hooks/useTheme';
import { router } from 'expo-router';

type Props = { bookId: string; bookTitle: string; userId: string; published: boolean };
const formatTry = (kurus: number) => new Intl.NumberFormat('tr-TR', {
  style: 'currency', currency: 'TRY', minimumFractionDigits: 2, maximumFractionDigits: 2,
}).format(kurus / 100);
const statusText: Record<string, string> = {
  awaiting_payment: 'Ödeme bilgisi bekleniyor',
  awaiting_receipt: 'Dekont bekleniyor',
  under_review: 'Yönetici incelemesinde',
  approved: 'Ödeme onaylandı',
  rejected: 'Reddedildi',
};

async function prepareReceipt(asset: ImagePicker.ImagePickerAsset) {
  if (!asset.width || !asset.height || asset.width > 12_000 || asset.height > 12_000) {
    throw new Error('Dekont görselinin boyutları okunamadı.');
  }
  const scale = Math.min(1, 1400 / asset.width, 1800 / asset.height);
  const actions = scale < 1
    ? [asset.width / asset.height > 1400 / 1800
      ? { resize: { width: Math.round(asset.width * scale) } }
      : { resize: { height: Math.round(asset.height * scale) } }]
    : [];
  const image = await manipulateAsync(asset.uri, actions, { compress: 0.82, format: SaveFormat.JPEG });
  if (Platform.OS === 'web') {
    const blob = await (await expoFetch(image.uri)).blob();
    if (!blob.size || blob.size > 5 * 1024 * 1024) throw new Error('Dekont 5 MB sınırını aşıyor.');
    return { body: blob, size: blob.size };
  }
  const file = new File(image.uri);
  if (!file.exists || !file.size || file.size > 5 * 1024 * 1024) throw new Error('Dekont 5 MB sınırını aşıyor.');
  return { body: file, size: file.size };
}

export function BookPromotionPaymentButton({ bookId, bookTitle, userId, published }: Props) {
  const { magazine: P } = useTheme();
  const s = useStyles();
  const [visible, setVisible] = useState(false);
  if (!published || !userId) return null;
  return <>
    <Pressable testID={'writer-book-promotion-' + bookId} accessibilityRole="button"
      accessibilityLabel={bookTitle + ' kitabını Afilli Önerileri bölümünde tanıt'}
       onPress={() => {
         tap();
         if (Platform.OS !== 'web') {
           router.push({ pathname: '/web-purchase', params: { kind: 'book_promotion', bookId } });
           return;
         }
         setVisible(true);
       }}
      style={({ pressed }) => [s.inlineButton, { borderColor: P.border, backgroundColor: P.card, opacity: pressed ? 0.7 : 1 }]}>
      <Feather name="award" size={15} color={P.gold} /><Text style={[s.inlineText, { color: P.text }]}>Öner</Text>
    </Pressable>
    <BookPromotionPaymentDialog visible={visible} bookId={bookId} bookTitle={bookTitle} userId={userId}
      onClose={() => setVisible(false)} />
  </>;
}

function BookPromotionPaymentDialog({ visible, bookId, bookTitle, userId, onClose }: {
  visible: boolean; bookId: string; bookTitle: string; userId: string; onClose: () => void;
}) {
  const { magazine: P } = useTheme();
  const s = useStyles();
  const k = useKitStyles();
  const qc = useQueryClient();
  const alive = useOwnerGuard(userId);
  const promotionKey = scoped(getGetMyBookPromotionQueryKey(bookId), userId);
  const promotion = useGetMyBookPromotion(bookId, { request: actorRequest(userId), query: {
    enabled: visible && !!userId, queryKey: promotionKey, retry: false,
  } });
  const create = useCreateCommunityChatPaymentRequest({ request: actorRequest(userId) });
  const submitTransfer = useSubmitCommunityChatPaymentTransfer({ request: actorRequest(userId) });
  const requestUpload = useRequestCommunityChatPaymentReceiptUpload({ request: actorRequest(userId) });
  const completeUpload = useCompleteCommunityChatPaymentReceiptUpload({ request: actorRequest(userId) });
  const [duration, setDuration] = useState<number | null>(null);
  const [checkout, setCheckout] = useState<Awaited<ReturnType<typeof getCommunityChatPaymentCheckout>> | null>(null);
  const [paymentDate, setPaymentDate] = useState(new Date().toISOString().slice(0, 10));
  const [bankReference, setBankReference] = useState('');
  const [receipt, setReceipt] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [transferRecorded, setTransferRecorded] = useState(false);
  const [receiptUploadId, setReceiptUploadId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const lock = React.useRef(false);
  const createClientId = React.useRef<string | null>(null);
  const latest = promotion.data?.latestRequest;
  const pendingPayment = !!latest?.paymentRequestId
    && ['awaiting_payment', 'awaiting_receipt', 'under_review'].includes(latest.paymentStatus ?? '');
  const saving = busy || create.isPending || submitTransfer.isPending || requestUpload.isPending || completeUpload.isPending;
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: getGetMyBookPromotionQueryKey(bookId) });
  };

  const start = async () => {
    if (!duration || saving || lock.current) return;
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const result = await create.mutateAsync({ data: {
        clientId: createClientId.current ?? (createClientId.current = randomUUID()),
        purpose: 'book_promotion', promotionBookId: bookId, durationDays: duration as 3 | 7 | 10,
      } });
      if (!alive()) return;
      createClientId.current = null;
      setCheckout(result); setTransferRecorded(false); setReceipt(null); setReceiptUploadId('');
      setPaymentDate(new Date().toISOString().slice(0, 10)); setBankReference('');
      await refresh();
    } catch (cause) {
      if (alive()) {
        setError(apiError(cause, 'Tanıtım ödeme talebi oluşturulamadı.'));
        // The server may have accepted the request before the connection failed.
        // Refresh to offer resume; if it is still unreachable, retry with the same client ID.
        await refresh().catch(() => undefined);
      }
    }
    finally { lock.current = false; if (alive()) setBusy(false); }
  };

  const resume = async () => {
    if (!latest?.paymentRequestId || saving) return;
    setBusy(true); setError('');
    try {
      const result = await getCommunityChatPaymentCheckout(latest.paymentRequestId, { headers: { 'X-Afilli-Actor': userId } });
      if (!alive()) return;
      setCheckout(result);
      setPaymentDate(result.request.paymentDate ? new Date(result.request.paymentDate).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10));
      setBankReference(result.request.bankReference ?? '');
      setTransferRecorded(latest.paymentStatus === 'awaiting_receipt');
      setReceipt(null); setReceiptUploadId('');
    } catch (cause) { if (alive()) setError(apiError(cause, 'Ödeme bilgileri açılamadı.')); }
    finally { if (alive()) setBusy(false); }
  };

  const chooseReceipt = async () => {
    setError('');
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) throw new Error('Dekont seçmek için fotoğraf izni gerekiyor.');
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'], allowsMultipleSelection: false, allowsEditing: false, quality: 1,
      });
      if (!result.canceled && alive()) setReceipt(result.assets[0] ?? null);
    } catch (cause) { if (alive()) setError(apiError(cause, 'Dekont seçilemedi.')); }
  };

  const sendReceipt = async () => {
    if (!checkout || !receipt || !bankReference.trim() || saving || lock.current) return;
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try {
      if (!transferRecorded) {
        await submitTransfer.mutateAsync({ id: checkout.request.id, data: { paymentDate, bankReference: bankReference.trim() } });
        setTransferRecorded(true);
      }
      const image = await prepareReceipt(receipt);
      if (!alive()) return;
      const clientId = receiptUploadId || randomUUID();
      setReceiptUploadId(clientId);
      const upload = await requestUpload.mutateAsync({
        id: checkout.request.id,
        data: { clientId, contentType: 'image/jpeg', size: image.size },
      });
      if (!upload.ready) {
        if (!upload.uploadUrl) throw new Error('Güvenli yükleme bağlantısı oluşturulamadı.');
        const response = await expoFetch(upload.uploadUrl, {
          method: 'PUT', credentials: 'omit', headers: { 'Content-Type': 'image/jpeg' }, body: image.body,
        });
        if (!response.ok) throw new Error('Dekont güvenli depoya yüklenemedi.');
        await completeUpload.mutateAsync({ id: checkout.request.id, data: { clientId } });
      }
      if (!alive()) return;
      await refresh();
      setNotice('Dekont iletildi. Yönetici banka hareketini doğrulayıp onayladığında tanıtım başlar.');
      setCheckout(null); setReceiptUploadId('');
    } catch (cause) { if (alive()) setError(apiError(cause, 'Ödeme bilgileri gönderilemedi.')); }
    finally { lock.current = false; if (alive()) setBusy(false); }
  };

  return <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
    <View style={s.scrim}>
      <View testID="book-promotion-payment-dialog" style={[k.card, s.panel, { backgroundColor: P.card, borderColor: P.border }]}>
        <View style={s.header}>
          <View style={{ flex: 1 }}>
            <Text style={[s.eyebrow, { color: P.gold }]}>AFILLI ÖNERİLERİ</Text>
            <Text style={[s.title, { color: P.text }]}>Ücretli kitap tanıtımı</Text>
            <Text style={[s.subtitle, { color: P.muted }]} numberOfLines={1}>{bookTitle}</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Kapat" onPress={onClose} style={s.close}>
            <Feather name="x" size={20} color={P.text} />
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={{ gap: 12, padding: 14 }} keyboardShouldPersistTaps="handled">
          {promotion.isLoading && !promotion.data ? <ActivityIndicator color={P.gold} />
            : promotion.isError || !promotion.data ? <StateCard icon="wifi-off" title="Fiyatlar yüklenemedi"
              text={apiError(promotion.error, 'Bağlantıyı kontrol et.')}
              action={{ label: 'Yeniden dene', testID: 'book-promotion-retry', onPress: () => void promotion.refetch() }} />
              : <>
                {latest ? <View style={[s.statusBox, { borderColor: P.border }]}>
                  <Text style={[s.statusText, { color: P.text }]}>
                    {latest.durationDays} günlük tanıtım · {statusText[latest.paymentStatus ?? '']
                      ?? (latest.status === 'active' ? 'Yayında' : latest.status === 'pending' ? 'İncelemede' : latest.status === 'rejected' ? 'Reddedildi' : 'Süresi doldu')}
                  </Text>
                  {latest.paymentAmountKurus != null ? <Text style={[s.muted, { color: P.muted }]}>{formatTry(latest.paymentAmountKurus)}</Text> : null}
                  {latest.expiresAt ? <Text style={[s.muted, { color: P.muted }]}>Bitiş: {new Date(latest.expiresAt).toLocaleString('tr-TR')}</Text> : null}
                </View> : null}
                {!checkout && (pendingPayment ? latest?.paymentStatus === 'under_review'
                  ? <Notice text="Dekont ulaştı. Yönetici transferi doğrulayınca tanıtım başlayacak." />
                  : <FoilButton label={busy ? 'Açılıyor…' : 'IBAN ve dekont adımına devam et'} icon="credit-card"
                    testID="book-promotion-resume" busy={busy} onPress={() => void resume()} />
                  : latest?.status === 'pending' && !latest.paymentRequestId
                    ? <Notice text="Ücretsiz tanıtım talebiniz yönetici incelemesinde. Aynı kitap için yeni talep açılamaz." />
                    : latest?.status === 'active' ? <Notice text="Kitap tanıtımınız şu anda yayında." />
                    : !promotion.data.enabled ? <Notice text="Yeni kitap tanıtım talepleri şu anda kapalı." />
                    : promotion.data.checkoutAvailable ? <>
                      <Text style={[s.muted, { color: P.muted }]}>Havale/EFT ile ödeme yapılır. Tanıtım süresi, dekont onayından sonra başlar.</Text>
                      <View style={s.prices}>
                        {promotion.data.paidPrices.map((price) => {
                          const available = price.priceKurus != null && price.priceKurus > 0;
                          return <Pressable key={price.durationDays} testID={`book-promotion-duration-${price.durationDays}`}
                            accessibilityRole="button" accessibilityState={{ selected: duration === price.durationDays, disabled: !available }}
                            disabled={!available || saving} onPress={() => {
                              if (duration !== price.durationDays) createClientId.current = null;
                              setDuration(price.durationDays);
                            }}
                            style={[s.price, { backgroundColor: duration === price.durationDays ? P.input : P.card, borderColor: duration === price.durationDays ? P.gold : P.border }]}>
                            <Text style={[s.priceDays, { color: P.muted }]}>{price.durationDays} gün</Text>
                            <Text style={[s.priceValue, { color: P.gold }]}>{available ? formatTry(price.priceKurus!) : 'Fiyat belirlenmedi'}</Text>
                          </Pressable>;
                        })}
                      </View>
                      <FoilButton label={saving ? 'Talep oluşturuluyor…' : 'IBAN ödeme adımına geç'} icon="credit-card"
                        testID="book-promotion-start" busy={saving} disabled={!duration} onPress={() => void start()} />
                    </> : <Notice text="Yönetici IBAN ve alıcı bilgilerini tamamladığında tanıtım açılabilir." />)}
              </>}
          {checkout ? <View style={[s.payment, { borderColor: P.border }]}>
            <Text style={[s.sectionTitle, { color: P.text }]}>Banka havale bilgileri</Text>
            <Text style={[s.muted, { color: P.muted }]}>Banka: {checkout.bank.bankName}</Text>
            <Text style={[s.muted, { color: P.muted }]}>Alıcı: {checkout.bank.payeeName}</Text>
            <Text selectable style={[s.iban, { color: P.text }]}>{checkout.bank.iban}</Text>
            <Text style={[s.amount, { color: P.gold }]}>{formatTry(checkout.bank.amountKurus)}</Text>
            <Text style={[s.muted, { color: P.muted }]}>Açıklama: {checkout.bank.description} · {checkout.bank.referenceCode}</Text>
            <Notice text="Dekont tek başına onay değildir. Yönetici transferi kontrol eder." />
            <Text style={[s.label, { color: P.text }]}>Ödeme tarihi</Text>
            <TextInput testID="book-promotion-payment-date" accessibilityLabel="Ödeme tarihi" value={paymentDate}
              onChangeText={setPaymentDate} placeholder="YYYY-MM-DD" placeholderTextColor={P.muted}
              style={[s.input, { color: P.text, borderColor: P.border }]} />
            <Text style={[s.label, { color: P.text }]}>Banka işlem referansı</Text>
            <TextInput testID="book-promotion-bank-reference" accessibilityLabel="Banka işlem referansı"
              value={bankReference} onChangeText={setBankReference} maxLength={120}
              style={[s.input, { color: P.text, borderColor: P.border }]} />
            <Pressable testID="book-promotion-choose-receipt" accessibilityRole="button"
              onPress={() => void chooseReceipt()} style={[s.receiptButton, { borderColor: P.border }]}>
              {receipt ? <Image source={{ uri: receipt.uri }} style={s.receiptPreview} /> : <Feather name="image" size={18} color={P.gold} />}
              <Text style={[s.receiptText, { color: P.text }]}>{receipt ? 'Dekont seçildi · değiştirmek için dokun' : 'Dekont görseli seç'}</Text>
            </Pressable>
            <FoilButton label={saving ? 'İletiliyor…' : 'Ödeme ve dekontu gönder'} icon="upload"
              testID="book-promotion-send-receipt" busy={saving} disabled={!receipt || !bankReference.trim() || !paymentDate.trim()}
              onPress={() => void sendReceipt()} />
          </View> : null}
          {error ? <Notice tone="error" text={error} testID="book-promotion-payment-error" /> : null}
          {notice ? <Notice text={notice} testID="book-promotion-payment-notice" /> : null}
        </ScrollView>
      </View>
    </View>
  </Modal>;
}

const useStyles = () => {
  const { magazine: P } = useTheme();
  return StyleSheet.create({
    inlineButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 5 },
    inlineText: { fontFamily: F.body, fontSize: 10, fontWeight: '700' },
    scrim: { flex: 1, justifyContent: 'center', padding: 12, backgroundColor: 'rgba(0,0,0,0.72)' },
    panel: { maxHeight: '92%', borderWidth: 1, borderRadius: 20, overflow: 'hidden' },
    header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: P.border },
    eyebrow: { fontFamily: F.body, fontSize: 9, fontWeight: '800', letterSpacing: 1.8 },
    title: { fontFamily: F.serifBold, fontSize: 20, marginTop: 2 },
    subtitle: { fontFamily: F.body, fontSize: 12, marginTop: 2 },
    close: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
    statusBox: { gap: 3, borderWidth: 1, borderRadius: 12, padding: 11 },
    statusText: { fontFamily: F.body, fontSize: 12, fontWeight: '700' },
    muted: { fontFamily: F.body, fontSize: 11, lineHeight: 16 },
    prices: { flexDirection: 'row', gap: 8 },
    price: { flex: 1, minWidth: 0, borderWidth: 1, borderRadius: 12, padding: 10 },
    priceDays: { fontFamily: F.body, fontSize: 10 },
    priceValue: { fontFamily: F.body, fontSize: 12, fontWeight: '700', marginTop: 3 },
    payment: { gap: 9, borderWidth: 1, borderRadius: 14, padding: 12 },
    sectionTitle: { fontFamily: F.serifBold, fontSize: 16 },
    iban: { fontFamily: F.body, fontSize: 14, fontWeight: '700' },
    amount: { fontFamily: F.serifBold, fontSize: 22 },
    label: { fontFamily: F.body, fontSize: 11, fontWeight: '700', marginTop: 2 },
    input: { minHeight: 42, borderWidth: 1, borderRadius: 9, paddingHorizontal: 10, fontFamily: F.body, fontSize: 13 },
    receiptButton: { minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderStyle: 'dashed', borderRadius: 10, padding: 10 },
    receiptPreview: { width: 40, height: 40, borderRadius: 5 },
    receiptText: { fontFamily: F.body, flex: 1, fontSize: 11 },
  });
};
