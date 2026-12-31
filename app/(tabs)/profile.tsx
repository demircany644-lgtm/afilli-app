import React, { useRef, useState } from 'react';
import { ScrollView, Share, StyleSheet, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { makeStyles, useTheme } from '@/hooks/useTheme';
import {
  useGetAccountSession, getGetAccountSessionQueryKey,
  useGetCommunityChatMembership, getGetCommunityChatMembershipQueryKey,
  useGetMyProfile, getGetMyProfileQueryKey,
} from '@workspace/api-client-react';
import { useCommunity } from '@/context/CommunityContext';
import { F } from '@/components/ui';
import { FoilButton, MarbleBackground, Notice, ProfileSkeleton, RoundIcon, StateCard, TopBar } from '@/components/profile/kit';
import { ProfileHeader } from '@/components/profile/ProfileHeader';
import { ProfileTabs, type ContentTab } from '@/components/profile/ProfileTabs';
import { OnlineVisibility } from '@/components/profile/OnlineVisibility';
import { actorRequest, go, scoped, withIdentity } from '@/components/profile/hooks';

const ACCOUNT_ROLE_LABEL: Record<string, string> = {
  user: 'Kullanıcı', vip: 'VIP yetkisi', master: 'Master yetkisi',
  operator: 'Operatör', admin: 'Yönetici', management: 'Yönetim', superadmin: 'Süper yönetici',
};

function MembershipStatus({ role, membership, scheduled, payment, loading, error, onManage, onRetry }: {
  role: string | null;
  membership: { planName: string; tier: 'vip' | 'premium'; startsAt: string; expiresAt: string } | null;
  scheduled: { planName: string; tier: 'vip' | 'premium'; startsAt: string; expiresAt: string } | null;
  payment: { planName: string | null; referenceCode: string } | null;
  loading: boolean; error: boolean; onManage: () => void; onRetry: () => void;
}) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  const date = (value: string) => new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(value));
  const title = loading ? 'Abonelik yükleniyor…' : error ? 'Abonelik durumu alınamadı'
    : membership?.planName ?? (scheduled ? `${scheduled.planName} · Başlamadı` : payment ? 'Ödeme onayı bekleniyor' : 'Aktif sohbet aboneliği yok');
  const detail = error ? 'Durumu yeniden yükleyebilir veya yönetim sayfasını açabilirsin.'
    : membership ? `Sohbet ${membership.tier.toUpperCase()} · ${date(membership.expiresAt)} tarihine kadar`
    : scheduled ? `Sohbet ${scheduled.tier.toUpperCase()} · Başlangıç ${date(scheduled.startsAt)}`
      : payment ? `${payment.planName ?? 'Sohbet paketi'} · ${payment.referenceCode}` : 'VIP ve Premium seçenekleri';
  return (
    <View style={[st.membership, { backgroundColor: P.card, borderColor: P.border }]} testID="profile-chat-membership">
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[st.membershipTitle, { color: P.text }]} testID="profile-chat-membership-status">{title}</Text>
        <Text style={[st.membershipDetail, { color: P.muted }]} numberOfLines={1}>{detail}</Text>
        <Text style={[st.membershipRole, { color: P.muted }]} testID="profile-account-role">Hesap rolü: {role ? ACCOUNT_ROLE_LABEL[role] ?? role : 'Yükleniyor…'}</Text>
      </View>
      <FoilButton variant="outline" label={error ? 'Yenile' : 'Yönet'} icon={error ? 'refresh-cw' : 'arrow-up-right'} testID="profile-chat-membership-manage"
        onPress={error ? onRetry : onManage} style={{ flex: 0 }} />
    </View>
  );
}

function Guest() {
  const st = useStStyles();
  return (
    <View testID="profile-guest">
      <View style={st.crest}>
        <Text style={st.kicker}>Afilli okur kulübü</Text>
        <Text style={st.guestTitle}>Yazarlar burada kitaplarıyla tanınır.</Text>
        <Text style={st.guestText}>Giriş yaptığında profilin, takipçilerin, kitapların ve mesajların seninle birlikte her cihaza gelir.</Text>
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 14, alignSelf: 'stretch' }}>
          <FoilButton label="Giriş yap" icon="log-in" testID="profile-guest-signin" onPress={() => go('/sign-in')} />
          <FoilButton variant="outline" label="Hesap oluştur" icon="user-plus" testID="profile-guest-signup" onPress={() => go('/sign-up')} />
        </View>
      </View>
    </View>
  );
}

function Profile() {
  const { magazine: P } = useTheme();
  const { ready, userId, error: sessionError, refreshProfile } = useCommunity();
  const [tab, setTab] = useState<ContentTab>('books');
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const tabsY = useRef(0);
  const me = useGetMyProfile({ query: { enabled: ready && !!userId, queryKey: scoped(getGetMyProfileQueryKey(), userId), refetchInterval: 30000 } });
  const accountSession = useGetAccountSession({ query: { enabled: ready && !!userId, queryKey: scoped(getGetAccountSessionQueryKey(), userId), retry: false } });
  const chatMembership = useGetCommunityChatMembership({
    request: actorRequest(userId),
    query: { enabled: ready && !!userId, queryKey: scoped(getGetCommunityChatMembershipQueryKey(), userId), retry: false },
  });
  // Mask everything private until the fetched profile provably belongs to this session.
  const p = me.data && me.data.id === userId ? me.data : undefined;
  const accountRole = accountSession.data?.user?.id === userId ? accountSession.data.user.role ?? 'user' : null;
  const activeMembership = chatMembership.data?.membership ?? null;
  const scheduledMembership = chatMembership.data?.scheduledMembership ?? null;
  const pendingMembership = chatMembership.data?.payments.find((item) => item.purpose === 'membership'
    && ['awaiting_payment', 'awaiting_receipt', 'under_review'].includes(item.status)) ?? null;

  let body: React.ReactNode;
  if (!ready) body = <ProfileSkeleton />;
  else if (!userId) body = <Guest />;
  else if (!p && (me.isLoading || (me.data && me.data.id !== userId))) body = <ProfileSkeleton />;
  else if (!p) {
    body = <StateCard testID="profile-error" icon="wifi-off" title="Profilin açılamadı" text="İnternet bağlantısı yok, tekrar dene. Cihazdaki kitapların güvende."
      action={{ label: 'Tekrar dene', icon: 'refresh-cw', testID: 'profile-retry', onPress: () => { me.refetch(); refreshProfile().catch(() => {}); } }} />;
  } else {
    body = (
      <>
        {sessionError ? <Notice tone="error" text={sessionError} action={{ label: 'Tekrar dene', onPress: () => { refreshProfile().catch(() => {}); } }} /> : null}
        <ProfileHeader profile={p} viewerIsAdmin={p.isAdmin} purchaseInfo={chatMembership.data}
          purchaseInfoLoading={chatMembership.isLoading} purchaseInfoError={chatMembership.isError}
          onBooks={() => { setTab('books'); scroll.current?.scrollTo({ y: tabsY.current, animated: true }); }}
          actions={<>
            <FoilButton variant="outline" label="Profili Düzenle" icon="edit-2" testID="profile-edit" onPress={() => go('/profile-edit')} />
            <FoilButton variant="outline" label="Paylaş" icon="share-2" testID="profile-share" onPress={() => {
              void Share.share({ title: `${p.nickname} · Afilli`, message: `${p.nickname} profilini Afilli’de görüntüle: https://afilli.site/profil/${encodeURIComponent(p.id)}` });
            }} />
          </>} />
        <MembershipStatus role={accountRole} membership={activeMembership} scheduled={scheduledMembership}
          payment={pendingMembership} loading={chatMembership.isLoading} error={chatMembership.isError && !chatMembership.data}
          onRetry={() => { void chatMembership.refetch(); }} onManage={() => go('/web-purchase?kind=premium')} />
        {p.isAdmin ? <OnlineVisibility profile={p} /> : null}
        <View onLayout={(e) => { tabsY.current = e.nativeEvent.layout.y; }}>
          <ProfileTabs profileId={p.id} isMe tab={tab} onTab={setTab} onRules={() => go('/afilli-rules')} />
        </View>
      </>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: P.background }}>
      <MarbleBackground />
      <ScrollView ref={scroll} contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <TopBar back backFallback="/" title="Profil" right={<>
          <RoundIcon icon="search" label="Okurları bul" testID="profile-people" onPress={() => go('/search?tab=people')} />
          <RoundIcon icon="message-circle" label="Mesajlar" testID="profile-messages" onPress={() => go('/messages')} />
          <RoundIcon icon="more-horizontal" label="Ayarlar" testID="profile-settings" onPress={() => go('/profile-settings')} />
        </>} />
        {body}
      </ScrollView>
    </View>
  );
}

export default withIdentity(Profile);

const useStStyles = makeStyles((t) => {
  const { magazine: P } = t;
  return StyleSheet.create({
  crest: { marginHorizontal: 18, marginTop: 10, padding: 22, borderRadius: 24, borderWidth: 1, borderColor: P.gold, backgroundColor: P.card, alignItems: 'center', gap: 6 },
  membership: { marginHorizontal: 18, marginTop: 8, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 14, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  membershipTitle: { fontFamily: F.serifBold, fontSize: 12 },
  membershipDetail: { fontFamily: F.body, fontSize: 9, lineHeight: 13, marginTop: 1 },
  membershipRole: { fontFamily: F.body, fontSize: 8, lineHeight: 11, marginTop: 1 },
  kicker: { fontFamily: F.script, fontSize: 26, color: P.gold },
  guestTitle: { fontFamily: F.serifBold, fontSize: 24, lineHeight: 31, color: P.text, textAlign: 'center' },
  guestText: { fontFamily: F.body, fontSize: 14, lineHeight: 21, color: P.muted, textAlign: 'center' },
  });
});
