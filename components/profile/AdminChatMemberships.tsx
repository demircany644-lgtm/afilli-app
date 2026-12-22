import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { LocalizedTextInput as TextInput } from '@/components/locale/LocalizedTextInput';
import { Image } from 'expo-image';
import { fetch as expoFetch } from 'expo/fetch';
import { File, Paths } from 'expo-file-system';
import { Feather } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import {
  getCommunityChatPaymentReceipt,
  getGetAdminAccountsQueryKey,
  getGetAdminCommunityChatMembershipSettingsQueryKey,
  getGetAdminCommunityChatMembershipsQueryKey,
  getGetAdminCommunityChatPaymentRequestsQueryKey,
  getGetCommunityChatMembershipQueryKey,
  useDecideAdminCommunityChatPaymentRequest,
  useGetAdminAccounts,
  useGetAdminCommunityChatMembershipSettings,
  useGetAdminCommunityChatMemberships,
  useGetAdminCommunityChatPaymentRequests,
  useGrantAdminCommunityChatMembership,
  useRevokeAdminCommunityChatMembership,
} from '@workspace/api-client-react';
import { makeStyles, useTheme } from '@/hooks/useTheme';
import { SectionLabel, Notice } from '@/components/profile/kit';
import { actorRequest, scoped } from '@/components/profile/hooks';
import { apiError } from '@/components/bulletins/common';

const ROLE_LABEL: Record<string, string> = {
  user: 'Kullanıcı', vip: 'VIP yetkisi', master: 'Master yetkisi',
  operator: 'Operatör', admin: 'Yönetici', management: 'Yönetim', superadmin: 'Süper yönetici',
};
const PAYMENT_LABEL: Record<string, string> = {
  awaiting_payment: 'Ödeme bekleniyor', awaiting_receipt: 'Dekont bekleniyor',
  under_review: 'İncelemede', approved: 'Onaylandı', rejected: 'Reddedildi',
};
const dateValue = (date: Date) => {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
};
function dateIso(value: string, endOfDay = false) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const date = new Date(year, month - 1, day, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date.toISOString();
}
function addDays(value: string, days: number) {
  const date = new Date(`${value}T12:00:00`);
  if (!Number.isFinite(date.getTime())) return value;
  date.setDate(date.getDate() + days - 1);
  return dateValue(date);
}
function fmtDate(value: string) {
  return new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(value));
}

export function AdminChatMemberships({ userId, live }: { userId: string; live: boolean }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const qc = useQueryClient();
  const settingsKey = scoped(getGetAdminCommunityChatMembershipSettingsQueryKey(), userId);
  const membershipsKey = scoped(getGetAdminCommunityChatMembershipsQueryKey(), userId);
  const paymentParams = { purpose: 'membership' as const };
  const paymentsKey = scoped(getGetAdminCommunityChatPaymentRequestsQueryKey(paymentParams), userId);
  const settings = useGetAdminCommunityChatMembershipSettings({
    request: actorRequest(userId), query: { enabled: !!userId, queryKey: settingsKey },
  });
  const payments = useGetAdminCommunityChatPaymentRequests(paymentParams, {
    request: actorRequest(userId), query: { enabled: !!userId && live, queryKey: paymentsKey, refetchInterval: live ? 20_000 : false },
  });
  const memberships = useGetAdminCommunityChatMemberships({
    request: actorRequest(userId), query: { enabled: !!userId && live, queryKey: membershipsKey, refetchInterval: live ? 60_000 : false },
  });
  const [search, setSearch] = useState('');
  const [selectedUser, setSelectedUser] = useState<{ id: string; nickname: string; role: string } | null>(null);
  const accountParams = { q: search.trim() || undefined, offset: 0 };
  const accounts = useGetAdminAccounts(accountParams, {
    request: actorRequest(userId),
    query: { enabled: !!userId && search.trim().length >= 2, queryKey: scoped(getGetAdminAccountsQueryKey(accountParams), userId) },
  });
  const [planKey, setPlanKey] = useState('');
  const [startsAt, setStartsAt] = useState(() => dateValue(new Date()));
  const [expiresAt, setExpiresAt] = useState(() => dateValue(new Date(Date.now() + 29 * 24 * 60 * 60 * 1000)));
  const [grantReason, setGrantReason] = useState('');
  const [reasonById, setReasonById] = useState<Record<string, string>>({});
  const [revokeTarget, setRevokeTarget] = useState<string | null>(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [receiptViewRequestId, setReceiptViewRequestId] = useState<string | null>(null);
  const [receiptViewUri, setReceiptViewUri] = useState<string | null>(null);
  const [receiptViewLoading, setReceiptViewLoading] = useState(false);
  const [receiptViewError, setReceiptViewError] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const decide = useDecideAdminCommunityChatPaymentRequest({ request: actorRequest(userId) });
  const grant = useGrantAdminCommunityChatMembership({ request: actorRequest(userId) });
  const revoke = useRevokeAdminCommunityChatMembership({ request: actorRequest(userId) });
  const plans = settings.data?.plans.filter((plan) => plan.enabled) ?? [];

  useEffect(() => {
    if (!receiptViewRequestId) {
      setReceiptViewUri(null);
      setReceiptViewLoading(false);
      setReceiptViewError(false);
      return;
    }
    let alive = true;
    let objectUrl: string | null = null;
    let cacheFile: File | null = null;
    const controller = new AbortController();
    setReceiptViewUri(null);
    setReceiptViewLoading(true);
    setReceiptViewError(false);
    getCommunityChatPaymentReceipt(receiptViewRequestId, {
      ...actorRequest(userId),
      signal: controller.signal,
      responseType: 'blob',
      fetcher: expoFetch as typeof globalThis.fetch,
    }).then(async (blob) => {
      if (!alive) return;
      if (Platform.OS === 'web') {
        objectUrl = URL.createObjectURL(blob);
      } else {
        cacheFile = new File(Paths.cache, `community-chat-payment-receipt-${receiptViewRequestId}.jpg`);
        await cacheFile.write(new Uint8Array(await blob.arrayBuffer()));
        objectUrl = cacheFile.uri;
      }
      if (alive) setReceiptViewUri(objectUrl);
    }).catch(() => {
      if (alive) setReceiptViewError(true);
    }).finally(() => {
      if (alive) setReceiptViewLoading(false);
    });
    return () => {
      alive = false;
      controller.abort();
      if (objectUrl?.startsWith('blob:')) URL.revokeObjectURL(objectUrl);
      if (cacheFile?.exists) cacheFile.delete();
    };
  }, [receiptViewRequestId, userId]);

  useEffect(() => {
    if (!planKey && plans[0]) {
      setPlanKey(plans[0].planKey);
      setExpiresAt(addDays(startsAt, plans[0].durationDays));
    }
  }, [planKey, plans, startsAt]);

  const refresh = async () => Promise.all([
    qc.invalidateQueries({ queryKey: getGetAdminCommunityChatMembershipSettingsQueryKey() }),
    qc.invalidateQueries({ queryKey: getGetAdminCommunityChatMembershipsQueryKey() }),
    qc.invalidateQueries({ queryKey: getGetAdminCommunityChatPaymentRequestsQueryKey() }),
    qc.invalidateQueries({ queryKey: getGetCommunityChatMembershipQueryKey() }),
  ]);
  const decideRequest = async (id: string, decision: 'approve' | 'reject') => {
    const reason = (reasonById[id] ?? '').trim();
    if (reason.length < 3) { setError('Karar gerekçesi en az 3 karakter olmalı.'); return; }
    setError(''); setNotice('');
    try {
      await decide.mutateAsync({ id, data: { decision, reason } });
      await refresh();
      setNotice(decision === 'approve' ? 'Ödeme doğrulandı ve talep onaylandı.' : 'Talep reddedildi.');
    } catch (reasonError) { setError(apiError(reasonError, 'Karar kaydedilemedi.')); }
  };
  const grantMembership = async () => {
    const start = dateIso(startsAt), end = dateIso(expiresAt, true);
    if (!selectedUser || !planKey || !start || !end || new Date(end) <= new Date(start)) {
      setError('Kullanıcı, paket ve geçerli başlangıç/bitiş tarihleri seçilmelidir.');
      return;
    }
    if (grantReason.trim().length < 3) { setError('Yönetici açıklaması en az 3 karakter olmalı.'); return; }
    setError(''); setNotice('');
    try {
      await grant.mutateAsync({ userId: selectedUser.id, data: {
        planKey, startsAt: start, expiresAt: end, reason: grantReason.trim(),
      } });
      await refresh();
      setSelectedUser(null); setSearch(''); setGrantReason('');
      setNotice('Sohbet üyeliği tanımlandı.');
    } catch (reasonError) { setError(apiError(reasonError, 'Üyelik tanımlanamadı.')); }
  };
  const revokeMembership = async () => {
    if (!revokeTarget || revokeReason.trim().length < 3) {
      setError('Kaldırma nedeni en az 3 karakter olmalı.');
      return;
    }
    setError(''); setNotice('');
    try {
      await revoke.mutateAsync({ userId: revokeTarget, data: { reason: revokeReason.trim() } });
      await refresh();
      setRevokeTarget(null); setRevokeReason('');
      setNotice('Sohbet üyeliği kaldırıldı.');
    } catch (reasonError) { setError(apiError(reasonError, 'Üyelik kaldırılamadı.')); }
  };

  return (
    <View style={st.wrap} testID="admin-chat-memberships">
      <SectionLabel>Sohbet VIP / Premium üyelikleri</SectionLabel>
      <Text style={[st.help, { color: P.muted }]}>Hesap rolü ile sohbet paketi ayrı kayıtlardır. Atama, onay ve kaldırma sunucuda denetlenir.</Text>
      {error ? <Notice tone="error" text={error} testID="admin-chat-membership-error" /> : null}
      {notice ? <Notice text={notice} testID="admin-chat-membership-notice" /> : null}

      <View style={[st.card, { borderColor: P.border, backgroundColor: P.card }]}>
        <View style={st.heading}>
          <View style={{ flex: 1 }}><Text style={[st.title, { color: P.text }]}>Ödeme talepleri</Text><Text style={[st.help, { color: P.muted }]}>Dekont ve banka işlem bilgisi doğrulanmadan onaylanamaz.</Text></View>
          <Pressable accessibilityRole="button" accessibilityLabel="Ödeme taleplerini yenile" onPress={() => void payments.refetch()} style={st.refresh}><Feather name="refresh-cw" size={16} color={P.gold} /></Pressable>
        </View>
        {payments.isLoading ? <ActivityIndicator color={P.gold} /> : payments.isError ? <Text style={[st.help, { color: P.danger }]}>Talepler yüklenemedi. Yenilemeyi dene.</Text> : !payments.data?.length ? <Text style={[st.help, { color: P.muted }]}>Bekleyen veya geçmiş sohbet ödeme talebi yok.</Text> :
          payments.data.map((request) => <View key={request.id} style={[st.row, { borderColor: P.border }]} testID={`admin-chat-payment-${request.id}`}>
            <Text style={[st.title, { color: P.text }]}>{request.nickname} · {request.planName ?? 'Sohbet paketi'}</Text>
            <Text style={[st.help, { color: P.muted }]}>{PAYMENT_LABEL[request.status] ?? request.status} · {request.amountTry.toLocaleString('tr-TR')} TL · {request.durationDays} gün</Text>
            <Text style={[st.help, { color: P.muted }]}>Referans: {request.referenceCode} · Banka işlemi: {request.bankReference ?? 'Eksik'} · Ödeme tarihi: {request.paymentDate ? fmtDate(request.paymentDate) : 'Eksik'} · Dekont: {request.receiptReady ? 'Yüklendi' : 'Bekleniyor'}</Text>
            {request.receiptReady ? <Pressable
              onPress={() => setReceiptViewRequestId(request.id)}
              accessibilityRole="button"
              accessibilityLabel={`${request.nickname} ödeme dekontunu görüntüle`}
              style={[st.action, { borderColor: P.gold }]}
              testID={`button-view-chat-payment-receipt-${request.id}`}
            ><Feather name="image" size={15} color={P.gold} /><Text style={{ color: P.gold }}>Dekontu görüntüle</Text></Pressable> : null}
            <TextInput value={reasonById[request.id] ?? ''} onChangeText={(value) => setReasonById((current) => ({ ...current, [request.id]: value }))} placeholder="Karar gerekçesi (en az 3 karakter)" accessibilityLabel={`${request.nickname} karar gerekçesi`} maxLength={300} style={[st.input, { color: P.text, borderColor: P.border }]} />
            {request.decisionReason ? <Text style={[st.help, { color: P.muted }]}>Önceki karar: {request.decisionReason}</Text> : null}
            {!['approved', 'rejected'].includes(request.status) ? <View style={st.actions}>
              <Pressable onPress={() => void decideRequest(request.id, 'reject')} disabled={decide.isPending} style={[st.action, { borderColor: P.danger }]} testID={`button-reject-chat-payment-${request.id}`}><Text style={{ color: P.danger }}>Reddet</Text></Pressable>
              <Pressable onPress={() => void decideRequest(request.id, 'approve')} disabled={decide.isPending || !request.receiptReady || !request.bankReference || !request.paymentDate} style={[st.action, { backgroundColor: P.gold, opacity: !request.receiptReady || !request.bankReference || !request.paymentDate ? 0.45 : 1 }]} testID={`button-approve-chat-payment-${request.id}`}><Text style={{ color: P.background }}>Doğrula ve onayla</Text></Pressable>
            </View> : null}
          </View>)}
      </View>

      <Modal
        visible={!!receiptViewRequestId}
        transparent
        animationType="fade"
        onRequestClose={() => setReceiptViewRequestId(null)}
      >
        <View style={st.receiptScrim} testID="admin-chat-payment-receipt-modal">
          <View style={[st.receiptDialog, { borderColor: P.border, backgroundColor: P.card }]}>
            <View style={st.heading}>
              <Text style={[st.title, { color: P.text }]}>Ödeme dekontu</Text>
              <Pressable onPress={() => setReceiptViewRequestId(null)} accessibilityRole="button" accessibilityLabel="Dekontu kapat" testID="button-close-chat-payment-receipt">
                <Feather name="x" size={21} color={P.text} />
              </Pressable>
            </View>
            {receiptViewLoading ? <View style={st.receiptState} testID="admin-chat-payment-receipt-loading"><ActivityIndicator accessibilityLabel="Dekont yükleniyor" color={P.gold} /></View>
              : receiptViewError || !receiptViewUri ? <Text accessibilityRole="alert" style={[st.help, { color: P.danger }]} testID="admin-chat-payment-receipt-error">Dekont açılamadı. Talep listesini yenileyip tekrar dene.</Text>
                : <Image
                  source={{ uri: receiptViewUri }}
                  contentFit="contain"
                  cachePolicy="none"
                  accessibilityLabel="Yüklenen banka ödeme dekontu"
                  onError={() => { setReceiptViewLoading(false); setReceiptViewError(true); }}
                  testID="admin-chat-payment-receipt-image"
                  style={st.receiptImage}
                />}
          </View>
        </View>
      </Modal>

      <View style={[st.card, { borderColor: P.border, backgroundColor: P.card }]}>
        <Text style={[st.title, { color: P.text }]}>Paketi kullanıcıya tanımla</Text>
        {selectedUser ? <View style={[st.selected, { borderColor: P.gold }]}>
          <View style={{ flex: 1 }}><Text style={[st.title, { color: P.text }]}>{selectedUser.nickname}</Text><Text style={[st.help, { color: P.muted }]}>Hesap rolü: {ROLE_LABEL[selectedUser.role] ?? selectedUser.role} · {selectedUser.id}</Text></View>
          <Pressable onPress={() => setSelectedUser(null)} accessibilityRole="button" accessibilityLabel="Başka kullanıcı seç"><Feather name="x-circle" size={20} color={P.gold} /></Pressable>
        </View> : <>
          <TextInput value={search} onChangeText={setSearch} placeholder="Takma ad veya e-posta ile ara" accessibilityLabel="Üyelik için kullanıcı ara" style={[st.input, { color: P.text, borderColor: P.border }]} />
          {accounts.isLoading ? <ActivityIndicator color={P.gold} /> : accounts.isError ? <Text style={[st.help, { color: P.danger }]}>Hesap araması başarısız: {apiError(accounts.error)}</Text> :
            accounts.data?.items.filter((account) => !account.disabled).map((account) => <Pressable key={account.id} onPress={() => { setSelectedUser({ id: account.id, nickname: account.nickname, role: account.role }); setSearch(''); }} style={[st.option, { borderColor: P.border }]} testID={`button-select-chat-membership-user-${account.id}`}>
              <Text style={[st.optionName, { color: P.text }]}>{account.nickname}</Text><Text style={[st.help, { color: P.muted }]}>{ROLE_LABEL[account.role] ?? account.role}</Text>
            </Pressable>)}
          {search.trim().length >= 2 && !accounts.isLoading && !accounts.isError && !accounts.data?.items.filter((account) => !account.disabled).length ? <Text style={[st.help, { color: P.muted }]}>Etkin hesap bulunamadı.</Text> : null}
        </>}
        <Text style={[st.label, { color: P.muted }]}>Paket</Text>
        {settings.isLoading ? <ActivityIndicator color={P.gold} /> : settings.isError ? <Text style={[st.help, { color: P.danger }]}>Paketler yüklenemedi: {apiError(settings.error)}</Text> : plans.map((plan) => <Pressable key={plan.planKey} onPress={() => { setPlanKey(plan.planKey); setExpiresAt(addDays(startsAt, plan.durationDays)); }} style={[st.option, { borderColor: planKey === plan.planKey ? P.gold : P.border }]} accessibilityRole="radio" accessibilityState={{ selected: planKey === plan.planKey }} testID={`button-select-chat-plan-${plan.planKey}`}>
          <Text style={[st.optionName, { color: P.text }]}>{plan.name} · {plan.tier.toUpperCase()}</Text><Text style={[st.help, { color: P.muted }]}>{plan.durationDays} gün · {plan.priceTry.toLocaleString('tr-TR')} TL</Text>
        </Pressable>)}
        <View style={st.dateRow}>
          <View style={{ flex: 1 }}><Text style={[st.label, { color: P.muted }]}>Başlangıç · YYYY-AA-GG</Text><TextInput value={startsAt} onChangeText={(value) => { setStartsAt(value); const plan = plans.find((item) => item.planKey === planKey); if (plan) setExpiresAt(addDays(value, plan.durationDays)); }} placeholder="2026-12-14" accessibilityLabel="Üyelik başlangıç tarihi" testID="input-chat-membership-start" style={[st.input, { color: P.text, borderColor: P.border }]} /></View>
          <View style={{ flex: 1 }}><Text style={[st.label, { color: P.muted }]}>Bitiş · YYYY-AA-GG</Text><TextInput value={expiresAt} onChangeText={setExpiresAt} placeholder="2027-01-12" accessibilityLabel="Üyelik bitiş tarihi" testID="input-chat-membership-end" style={[st.input, { color: P.text, borderColor: P.border }]} /></View>
        </View>
        <TextInput value={grantReason} onChangeText={setGrantReason} placeholder="Yönetici açıklaması (en az 3 karakter)" accessibilityLabel="Üyelik atama gerekçesi" maxLength={300} style={[st.input, { color: P.text, borderColor: P.border }]} />
        <Pressable onPress={() => void grantMembership()} disabled={!selectedUser || !planKey || grant.isPending} style={[st.primaryButton, { backgroundColor: P.gold, opacity: !selectedUser || !planKey || grant.isPending ? 0.45 : 1 }]} testID="button-grant-chat-membership">
          {grant.isPending ? <ActivityIndicator color={P.background} /> : <><Feather name="user-plus" size={16} color={P.background} /><Text style={[st.buttonText, { color: P.background }]}>Paketi tanımla</Text></>}
        </Pressable>
      </View>

      <View style={[st.card, { borderColor: P.border, backgroundColor: P.card }]}>
        <View style={st.heading}><Text style={[st.title, { color: P.text }]}>Aktif ve geçmiş üyelikler</Text><Pressable onPress={() => void memberships.refetch()} accessibilityRole="button" accessibilityLabel="Üyelikleri yenile" style={st.refresh}><Feather name="refresh-cw" size={16} color={P.gold} /></Pressable></View>
        {memberships.isLoading ? <ActivityIndicator color={P.gold} /> : memberships.isError ? <Text style={[st.help, { color: P.danger }]}>Üyelikler yüklenemedi: {apiError(memberships.error)}</Text> : !memberships.data?.items.length ? <Text style={[st.help, { color: P.muted }]}>Henüz üyelik kaydı yok.</Text> : memberships.data.items.map((item) => <View key={`${item.userId}-${item.startsAt}`} style={[st.row, { borderColor: P.border }]} testID={`card-chat-membership-${item.userId}-${item.startsAt}`}>
          <Text style={[st.title, { color: P.text }]}>{item.nickname} · Sohbet {item.tier.toUpperCase()}</Text>
          <Text style={[st.help, { color: P.muted }]}>Hesap rolü: {ROLE_LABEL[item.accountRole] ?? item.accountRole}</Text>
          <Text style={[st.help, { color: item.active ? P.gold : P.muted }]}>{item.active ? 'Etkin' : item.revokedAt ? 'Kaldırıldı' : new Date(item.startsAt) > new Date() ? 'Başlamadı' : 'Süresi doldu'} · {item.planName}</Text>
          <Text style={[st.help, { color: P.muted }]}>{fmtDate(item.startsAt)} – {fmtDate(item.expiresAt)} · {item.source === 'payment' ? 'Banka ödemesi' : 'Yönetici tanımı'}</Text>
          {!item.revokedAt && new Date(item.expiresAt) > new Date() && revokeTarget !== item.userId ? <Pressable onPress={() => { setRevokeTarget(item.userId); setRevokeReason(''); }} style={[st.action, { borderColor: P.danger }]} testID={`button-revoke-chat-membership-${item.userId}`}><Text style={{ color: P.danger }}>Üyeliği kaldır</Text></Pressable> : null}
          {!item.revokedAt && new Date(item.expiresAt) > new Date() && revokeTarget === item.userId ? <View style={st.row}>
            <TextInput value={revokeReason} onChangeText={setRevokeReason} placeholder="Kaldırma nedeni" accessibilityLabel="Üyeliği kaldırma nedeni" maxLength={300} style={[st.input, { color: P.text, borderColor: P.border }]} />
            <View style={st.actions}><Pressable onPress={() => void revokeMembership()} disabled={revoke.isPending} style={[st.action, { borderColor: P.danger }]}><Text style={{ color: P.danger }}>Kaldır</Text></Pressable><Pressable onPress={() => setRevokeTarget(null)} style={[st.action, { borderColor: P.border }]}><Text style={{ color: P.muted }}>Vazgeç</Text></Pressable></View>
          </View> : null}
        </View>)}
      </View>
    </View>
  );
}

const useStStyles = makeStyles((theme) => {
  const { magazine: P } = theme;
  return StyleSheet.create({
    wrap: { gap: 12, paddingHorizontal: 18 },
    card: { gap: 9, padding: 14, borderWidth: 1, borderRadius: 16 },
    heading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
    title: { fontFamily: 'System', fontSize: 15, fontWeight: '700' },
    help: { fontFamily: 'System', fontSize: 12, lineHeight: 17 },
    label: { fontFamily: 'System', fontSize: 12, fontWeight: '600', marginTop: 4 },
    input: { minHeight: 42, borderWidth: 1, borderRadius: 10, paddingHorizontal: 11, paddingVertical: 8, fontSize: 13, backgroundColor: P.input },
    option: { borderWidth: 1, borderRadius: 10, padding: 10, gap: 3 },
    optionName: { fontFamily: 'System', fontSize: 13, fontWeight: '600' },
    dateRow: { flexDirection: 'row', gap: 8 },
    row: { gap: 7, borderTopWidth: 1, paddingTop: 10, marginTop: 4 },
    actions: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
    action: { minHeight: 38, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
    refresh: { padding: 8 },
    selected: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 10, padding: 10 },
    primaryButton: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 11, padding: 10 },
    buttonText: { fontFamily: 'System', fontSize: 13, fontWeight: '700' },
    receiptScrim: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 18, backgroundColor: 'rgba(0,0,0,0.72)' },
    receiptDialog: { width: '100%', maxWidth: 520, minHeight: 240, maxHeight: '90%', gap: 12, padding: 14, borderWidth: 1, borderRadius: 16 },
    receiptState: { minHeight: 220, alignItems: 'center', justifyContent: 'center' },
    receiptImage: { width: '100%', height: 520, maxHeight: '78%' },
  });
});
