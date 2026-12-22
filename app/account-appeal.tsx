import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { router } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetMyAccountAppealQueryKey, getGetBookNotificationsQueryKey,
  useGetMyAccountAppeal, useSubmitFreeAccountAppeal,
} from '@workspace/api-client-react';
import { useAuth } from '@/context/AuthContext';
import { useCommunity } from '@/context/CommunityContext';
import { F } from '@/components/ui';
import { apiError } from '@/components/bulletins/common';
import { FoilButton, MarbleBackground, Notice, TopBar } from '@/components/profile/kit';
import { actorRequest, scoped } from '@/components/profile/hooks';
import { useTheme } from '@/hooks/useTheme';
const NOTICE = 'Uygulama erişiminiz yönetici tarafından kısıtlanmıştır. Engel kaldırma başvurusu ücretsiz gönderilir ve yönetici tarafından incelenir. Hesabınız yalnızca yönetici onayından sonra yeniden etkinleştirilir.';

export default function AccountAppeal() {
  const { magazine: P } = useTheme();
  const { ready, userId } = useCommunity();
  const { retry: retryAuth } = useAuth();
  const qc = useQueryClient();
  const request = actorRequest(userId);
  const status = useGetMyAccountAppeal({
    query: { enabled: ready && !!userId, queryKey: scoped(getGetMyAccountAppealQueryKey(), userId), staleTime: 0, refetchOnMount: 'always', refetchInterval: 12_000 },
    request,
  });
  const submitAppeal = useSubmitFreeAccountAppeal({ request });
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const restored = useRef(false);

  const appeal = status.data?.appeal;

  useEffect(() => {
    if (restored.current || status.data?.blocked !== false || status.data.appeal?.status !== 'approved') return;
    restored.current = true;
    void retryAuth().then(() => router.replace('/')).catch(() => { restored.current = false; });
  }, [status.data?.blocked, status.data?.appeal?.status, retryAuth]);

  const sendAppeal = async () => {
    if (busy || !userId || status.data?.blocked !== true || appeal?.status === 'pending') return;
    setBusy(true); setError(''); setMessage('');
    try {
      const created = await submitAppeal.mutateAsync();
      qc.setQueryData(scoped(getGetMyAccountAppealQueryKey(), userId), (old: typeof status.data | undefined) =>
        old ? { ...old, appeal: created, blocked: true } : old);
      await Promise.all([
        qc.invalidateQueries({ queryKey: scoped(getGetMyAccountAppealQueryKey(), userId) }),
        qc.invalidateQueries({ queryKey: scoped(getGetBookNotificationsQueryKey(), userId) }),
      ]);
      setMessage('Ücretsiz başvurun yönetici incelemesine gönderildi. Onaylanana kadar hesabın kısıtlı kalır.');
    } catch (e) {
      setError(apiError(e, 'Başvuru gönderilemedi. Biraz sonra yeniden dene.'));
    } finally { setBusy(false); }
  };

  const statusText = appeal?.status === 'pending' ? appeal.paymentStatus === 'not_required'
    ? 'Ücretsiz başvuru · Yönetici incelemesi bekleniyor' : 'Ödeme alındı · Yönetici incelemesi bekleniyor'
    : appeal?.status === 'approved' ? 'Başvurun onaylandı'
      : appeal?.status === 'rejected' ? 'Başvurun reddedildi · Engel devam ediyor' : '';

  return (
    <View style={{ flex: 1, backgroundColor: P.background }} testID="account-appeal-page">
      <MarbleBackground />
      <ScrollView contentContainerStyle={s.content} showsVerticalScrollIndicator={false}>
        <TopBar back title="Engel kaldırma başvurusu" />
        {!ready || status.isLoading && !status.data ? <View style={s.loading}><ActivityIndicator color={P.gold} /></View>
          : !userId ? <Notice text="Başvuru durumunu görüntülemek için giriş yap." />
            : status.isError && !status.data ? <Notice tone="error" text={apiError(status.error, 'Başvuru durumu yüklenemedi.')} action={{ label: 'Tekrar dene', onPress: () => void status.refetch() }} />
              : <>
                {status.data?.blocked ? (
                  <View style={[s.notice, { backgroundColor: P.card, borderColor: P.gold }]}>
                    <View style={s.noticeIcon}><Feather name="shield" size={20} color={P.gold} /></View>
                    <Text style={[s.noticeText, { color: P.text }]}>{NOTICE}</Text>
                    {status.data.blockReason ? <Text style={[s.meta, { color: P.muted }]}>Engel gerekçesi: {status.data.blockReason}</Text> : null}
                    {status.data.blockedAt ? <Text style={[s.meta, { color: P.muted }]}>Engel tarihi: {new Date(status.data.blockedAt).toLocaleString('tr-TR')}</Text> : null}
                  </View>
                ) : (
                  <View style={[s.notice, { backgroundColor: P.card, borderColor: P.gold }]}>
                    <View style={s.noticeIcon}><Feather name={appeal?.status === 'approved' ? 'check-circle' : 'info'} size={20} color={P.gold} /></View>
                    <Text style={[s.noticeText, { color: P.text }]}>{appeal?.status === 'approved' ? 'Hesabın yeniden etkinleştirildi.' : 'Bu hesap şu anda engelli değil.'}</Text>
                    <FoilButton label="Afilli’ye dön" icon="home" testID="appeal-return-home" onPress={() => router.replace('/')} style={{ flex: 0 }} />
                  </View>
                )}

                {appeal ? (
                  <View style={[s.status, { backgroundColor: P.card, borderColor: P.border }]}>
                    <View style={s.statusHead}><Feather name={appeal.status === 'approved' ? 'check-circle' : appeal.status === 'rejected' ? 'x-circle' : 'clock'} size={18} color={appeal.status === 'rejected' ? P.danger : P.gold} />
                      <Text style={[s.statusTitle, { color: P.text }]}>{statusText}</Text></View>
                    <Text style={[s.meta, { color: P.muted }]}>Talep: {new Date(appeal.createdAt).toLocaleString('tr-TR')} · {appeal.paymentStatus === 'not_required' ? 'Ücret alınmadı' : 'Ödeme doğrulandı'}</Text>
                    {appeal.decisionReason ? <Text style={[s.meta, { color: P.muted }]}>Yönetici notu: {appeal.decisionReason}</Text> : null}
                  </View>
                ) : null}

                {status.data?.blocked && appeal?.status !== 'pending' ? (
                  <View style={[s.fee, { backgroundColor: P.card, borderColor: P.border }]}>
                    <Text style={[s.feeLabel, { color: P.muted }]}>Ücretsiz engel kaldırma başvurusu</Text>
                    <Text style={[s.feeValue, { color: P.text }]}>Ücretsiz</Text>
                    <Text style={[s.meta, { color: P.muted }]}>Başvurun yönetici paneline iletilir. Ödeme alınmaz; hesabın yalnızca yönetici onayından sonra açılır.</Text>
                    {error ? <Notice tone="error" text={error} /> : null}
                    {message ? <Notice text={message} /> : null}
                    <FoilButton label={busy ? 'Başvuru gönderiliyor…' : 'Ücretsiz başvuru gönder'}
                      icon="send" testID="account-appeal-submit" busy={busy} disabled={busy} onPress={() => void sendAppeal()} style={{ flex: 0, marginTop: 10 }} />
                  </View>
                ) : null}
              </>}
        <Pressable testID="appeal-notifications-link" accessibilityRole="link" onPress={() => router.push('/saved')} style={s.notifications}>
          <Feather name="bell" size={16} color={P.gold} />
          <Text style={[s.notificationsText, { color: P.gold }]}>Başvuru bildirimleri</Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  content: { paddingBottom: 42 },
  loading: { height: 240, alignItems: 'center', justifyContent: 'center' },
  notice: { marginHorizontal: 18, marginTop: 12, padding: 16, gap: 9, borderWidth: 1, borderRadius: 18 },
  noticeIcon: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 20 },
  noticeText: { fontFamily: F.body, fontSize: 15, lineHeight: 22 },
  meta: { fontFamily: F.body, fontSize: 13, lineHeight: 19 },
  status: { marginHorizontal: 18, marginTop: 12, padding: 15, gap: 9, borderWidth: 1, borderRadius: 16 },
  statusHead: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  statusTitle: { flex: 1, fontFamily: F.semi, fontSize: 15, lineHeight: 20 },
  fee: { marginHorizontal: 18, marginTop: 12, padding: 16, gap: 7, borderWidth: 1, borderRadius: 18 },
  feeLabel: { fontFamily: F.semi, fontSize: 13 },
  feeValue: { fontFamily: F.serifBold, fontSize: 28 },
  notifications: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 18, padding: 12 },
  notificationsText: { fontFamily: F.semi, fontSize: 14 },
});
