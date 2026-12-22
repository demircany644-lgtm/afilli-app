import React, { useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, View } from 'react-native';
import { randomUUID } from 'expo-crypto';
import { useQueryClient } from '@tanstack/react-query';
import {
  useUpdateVisualStoryPaymentTransfer,
  useRequestVisualStoryReceiptUpload,
  useCompleteVisualStoryReceiptUpload,
  getGetMyVisualStoryPaymentsQueryKey,
  getGetVisualStoryAccessQueryKey,
} from '@workspace/api-client-react';
import type { VisualStoryPaymentCheckout } from '@workspace/api-client-react';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { useColors } from '@/hooks/useColors';
import { pickVisualStoryImage, uploadVisualStoryReceipt } from '@/lib/visual-story-media';
import type { LocalImage } from '@/lib/writer-store';

type Props = {
  checkout: VisualStoryPaymentCheckout;
  onSubmitted: () => void;
};

export function VisualStoryManualPayment({ checkout, onSubmitted }: Props) {
  const colors = useColors();
  const queryClient = useQueryClient();
  const [paymentDate, setPaymentDate] = useState(new Date().toISOString().slice(0, 10));
  const [bankReference, setBankReference] = useState('');
  const [receipt, setReceipt] = useState<LocalImage | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const transfer = useUpdateVisualStoryPaymentTransfer();
  const requestReceipt = useRequestVisualStoryReceiptUpload();
  const completeReceipt = useCompleteVisualStoryReceiptUpload();
  const busy = transfer.isPending || requestReceipt.isPending || completeReceipt.isPending;

  const chooseReceipt = async () => {
    const result = await pickVisualStoryImage();
    if ('cancelled' in result) return;
    if ('error' in result) { setNotice(result.error); return; }
    if (result.image.size > 5 * 1024 * 1024) { setNotice('Dekont görseli en fazla 5 MB olmalı.'); return; }
    setReceipt(result.image);
    setNotice(null);
  };

  const submitReceipt = async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate) || Number.isNaN(Date.parse(paymentDate))) {
      setNotice('Havale tarihini YYYY-AA-GG biçiminde yaz.');
      return;
    }
    if (!bankReference.trim()) { setNotice('Banka işlem numarasını yaz.'); return; }
    if (!receipt) { setNotice('Dekont görselini seç.'); return; }
    try {
      setNotice(null);
      await transfer.mutateAsync({
        id: checkout.payment.id,
        data: { paymentDate, bankReference: bankReference.trim() },
      });
      const receiptId = randomUUID();
      const requested = await requestReceipt.mutateAsync({
        id: checkout.payment.id,
        data: { clientId: receiptId, contentType: receipt.mimeType, size: receipt.size },
      });
      if (!requested.ready) {
        if (!requested.uploadUrl) throw new Error('Dekont için güvenli yükleme bağlantısı alınamadı.');
        await uploadVisualStoryReceipt(receipt, requested.uploadUrl);
      }
      await completeReceipt.mutateAsync({ id: checkout.payment.id, data: { clientId: receiptId } });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getGetMyVisualStoryPaymentsQueryKey() }),
        queryClient.invalidateQueries({ queryKey: getGetVisualStoryAccessQueryKey() }),
      ]);
      onSubmitted();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Dekont gönderilemedi.');
    }
  };

  if (checkout.payment.status === 'under_review') {
    return (
      <View style={[styles.status, { backgroundColor: colors.secondary, borderColor: colors.border }]}>
        <Text style={{ color: colors.foreground, fontWeight: '700' }}>Dekont yönetici incelemesinde</Text>
        <Text style={{ color: colors.mutedForeground, lineHeight: 19 }}>Erişim ancak yönetici onayından sonra açılır. Gerçek banka hareketi uygulama tarafından doğrulanmaz.</Text>
      </View>
    );
  }
  if (checkout.payment.status === 'approved') {
    return <View style={[styles.status, { backgroundColor: colors.secondary, borderColor: colors.border }]}><Text style={{ color: colors.foreground, fontWeight: '700' }}>Ödeme yönetici tarafından onaylandı</Text></View>;
  }
  if (checkout.payment.status === 'rejected') {
    return <View style={[styles.status, { backgroundColor: colors.secondary, borderColor: colors.border }]}><Text style={{ color: colors.destructive, fontWeight: '700' }}>Ödeme reddedildi</Text><Text style={{ color: colors.mutedForeground }}>{checkout.payment.decisionReason}</Text></View>;
  }

  return (
    <View testID="visual-story-manual-payment" style={[styles.panel, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <Text style={[styles.panelTitle, { color: colors.foreground }]}>IBAN ile ödeme</Text>
      <Text style={{ color: colors.mutedForeground, lineHeight: 19 }}>Havale/EFT’yi kendin tamamla. Dekont, banka işlem numarası ve tarih yönetici incelemesine gönderilir.</Text>
      <View style={[styles.bank, { backgroundColor: colors.secondary, borderColor: colors.border }]}>
        <Text style={[styles.bankLabel, { color: colors.mutedForeground }]}>BANKA</Text>
        <Text selectable style={[styles.bankValue, { color: colors.foreground }]}>{checkout.bank.bankName}</Text>
        <Text style={[styles.bankLabel, { color: colors.mutedForeground }]}>IBAN · uzun basarak kopyalayabilirsin</Text>
        <Text selectable style={[styles.bankValue, { color: colors.foreground }]}>{checkout.bank.iban}</Text>
        <Text style={[styles.bankLabel, { color: colors.mutedForeground }]}>ALICI</Text>
        <Text selectable style={[styles.bankValue, { color: colors.foreground }]}>{checkout.bank.payeeName}</Text>
        <Text style={[styles.bankLabel, { color: colors.mutedForeground }]}>TUTAR / AÇIKLAMA</Text>
        <Text selectable style={[styles.bankValue, { color: colors.foreground }]}>{checkout.bank.amountTry.toLocaleString('tr-TR')} TL · {checkout.bank.description}</Text>
        <Text style={{ color: colors.gold, fontSize: 12, fontWeight: '700', marginTop: 8 }}>Referans: {checkout.bank.referenceCode}</Text>
      </View>
      <TextInput testID="visual-story-payment-date" value={paymentDate} onChangeText={setPaymentDate}
        placeholder="Havale tarihi (YYYY-AA-GG)" placeholderTextColor={colors.mutedForeground}
        style={[styles.input, { borderColor: colors.border, color: colors.foreground }]} />
      <TextInput testID="visual-story-bank-reference" value={bankReference} onChangeText={setBankReference}
        placeholder="Banka işlem numarası" placeholderTextColor={colors.mutedForeground} maxLength={120}
        style={[styles.input, { borderColor: colors.border, color: colors.foreground }]} />
      <Pressable testID="visual-story-receipt-pick" accessibilityRole="button" accessibilityLabel="Dekont görseli seç"
        onPress={() => void chooseReceipt()} style={[styles.receiptPick, { borderColor: colors.border }]}>
        {receipt ? <Image source={{ uri: receipt.uri }} style={styles.receiptPreview} resizeMode="cover" /> : <Text style={{ color: colors.primary, fontWeight: '700' }}>Dekont görseli seç (en fazla 5 MB)</Text>}
      </Pressable>
      <Pressable testID="visual-story-receipt-submit" accessibilityRole="button" disabled={busy}
        onPress={() => void submitReceipt()} style={[styles.submit, { backgroundColor: colors.primary, opacity: busy ? 0.6 : 1 }]}>
        {busy ? <ActivityIndicator color={colors.primaryForeground} /> : <Text style={{ color: colors.primaryForeground, fontWeight: '700' }}>Dekontu incelemeye gönder</Text>}
      </Pressable>
      {notice ? <Text accessibilityLiveRegion="polite" style={{ color: colors.destructive, fontSize: 12 }}>{notice}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { borderWidth: 1, borderRadius: 18, padding: 14, marginTop: 14, gap: 10 },
  panelTitle: { fontSize: 19, fontWeight: '700' },
  bank: { padding: 12, borderWidth: 1, borderRadius: 14, gap: 3 },
  bankLabel: { fontSize: 9, fontWeight: '700', letterSpacing: 1, marginTop: 5 },
  bankValue: { fontSize: 13, fontWeight: '600' },
  input: { minHeight: 44, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, fontSize: 13 },
  receiptPick: { minHeight: 70, borderWidth: 1, borderStyle: 'dashed', borderRadius: 14, alignItems: 'center', justifyContent: 'center', padding: 8 },
  receiptPreview: { width: '100%', height: 130, borderRadius: 10 },
  submit: { minHeight: 46, borderRadius: 13, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  status: { borderWidth: 1, borderRadius: 16, padding: 14, gap: 6, marginTop: 14 },
});
