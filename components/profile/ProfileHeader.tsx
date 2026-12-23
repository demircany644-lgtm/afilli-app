import React, { useState } from 'react';
import { Alert, Image, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import { makeStyles, useTheme } from '@/hooks/useTheme';
import { LinearGradient } from 'expo-linear-gradient';
import type { CommunityChatMembershipResponse, ReaderProfile } from '@workspace/api-client-react';
import { router } from 'expo-router';
import { F } from '@/components/ui';
import { mediaUrl } from '@/components/bulletins/common';
import { GoldAvatar, StatusLine } from './kit';
import { OfficialInstagramIcon } from './SocialRow';
import { ConnectionsSheet } from './ConnectionsSheet';
import { compactCount } from './hooks';
import { StyledNickname } from './StyledNickname';
import { useImageViewer } from '@/components/ui/FullScreenImageViewer';

const WRITER_BADGE_NAMES = {
  successful: 'Afilli Başarılı Yazar',
  master: 'Afilli Usta Yazar',
  popular: 'Afilli Popüler Yazar',
} as const;
const PURCHASED_WRITER_BADGE_NAMES = {
  writer: 'Yazar Rozeti',
  master: 'Usta Yazar',
  popular: 'Popüler Yazar',
} as const;
const PREMIUM_FRAME_COLORS: Record<string, string> = {
  classic: '#C9A24B', gold: '#C9A24B', rose: '#B86678', midnight: '#69657F',
};
const PREMIUM_BACKGROUND_COLORS: Record<string, [string, string, ...string[]]> = {
  classic: ['#F7F0E2', '#E8D8BA'],
  linen: ['#F3E6D4', '#D8C6A7', '#F9F2E5'],
  wine: ['#541727', '#8A2D46', '#2F1020'],
  starlight: ['#171726', '#38314C', '#676184'],
};

/** Every profile displays the same centrally configured official icon, if set. */
export function ProfileHeader({ profile, actions, onBooks, purchaseInfo, purchaseInfoLoading, purchaseInfoError }: {
  profile: ReaderProfile;
  actions: React.ReactNode;
  onBooks: () => void;
  purchaseInfo?: CommunityChatMembershipResponse | null;
  purchaseInfoLoading?: boolean;
  purchaseInfoError?: boolean;
  viewerIsAdmin?: boolean;
}) {
  const { magazine: P } = useTheme();
  const { openImage } = useImageViewer();
  const st = useStStyles();
  const [list, setList] = useState<null | 'followers' | 'following'>(null);
  const crown = profile.premium ? 'premium' : profile.popular ? 'popular' : null;
  const preferences = profile.premiumPreferences;
  const frameColor = PREMIUM_FRAME_COLORS[preferences?.profileFrame ?? 'classic'];
  const background = PREMIUM_BACKGROUND_COLORS[preferences?.profileBackground ?? 'classic'];
  const presence = { online: profile.online, typing: profile.typing, lastSeen: profile.lastSeen };
  const bioLines = profile.bio.split('\n').map((l) => l.trim()).filter(Boolean);
  const badgeNames = profile.writerBadges.map((badge) => WRITER_BADGE_NAMES[badge]);
  const purchasedBadgeNames = (profile.purchasedWriterBadges ?? []).map((badge) => PURCHASED_WRITER_BADGE_NAMES[badge]);
  return (
    <View testID="profile-header">
      <Pressable
        disabled={!profile.cover}
        accessibilityRole={profile.cover ? 'button' : undefined}
        accessibilityLabel={profile.cover ? `${profile.nickname} profil kapak fotoğrafını tam ekran aç` : undefined}
        testID={profile.cover ? 'profile-cover-fullscreen' : undefined}
        onPress={() => profile.cover && openImage(mediaUrl(profile.cover), `${profile.nickname} profil kapak fotoğrafı`)}
        style={[st.coverWrap, preferences && preferences.profileFrame !== 'classic' && { borderColor: frameColor, borderWidth: 2 }]}
      >
        {profile.cover ? <Image source={{ uri: mediaUrl(profile.cover) }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityLabel="Kapak fotoğrafı" />
          : <LinearGradient colors={background} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />}
        {profile.cover && preferences && preferences.profileBackground !== 'classic' ? <LinearGradient
          colors={preferences?.profileBackground === 'wine' ? ['rgba(84,23,39,0.20)', 'rgba(47,16,32,0.20)']
            : preferences?.profileBackground === 'starlight' ? ['rgba(23,23,38,0.18)', 'rgba(56,49,76,0.18)']
              : ['rgba(243,230,212,0.20)', 'rgba(216,198,167,0.20)']}
          style={StyleSheet.absoluteFill} /> : null}
        <LinearGradient colors={['transparent', P.background]} style={[StyleSheet.absoluteFill, { top: '45%' }]} />
      </Pressable>
      <View style={st.profileCard}>
        <View style={st.avatarFloat}>
          <Pressable
            disabled={!profile.avatar}
            accessibilityRole={profile.avatar ? 'button' : undefined}
            accessibilityLabel={profile.avatar ? `${profile.nickname} profil fotoğrafını tam ekran aç` : undefined}
            testID={profile.avatar ? 'profile-avatar-fullscreen' : undefined}
            onPress={() => profile.avatar && openImage(mediaUrl(profile.avatar), `${profile.nickname} profil fotoğrafı`)}
            style={{ alignSelf: 'flex-start' }}
          >
            {preferences?.profileFrame && preferences.profileFrame !== 'classic' ? (
              <View style={[st.avatarFrame, { borderColor: frameColor }]}>
                <GoldAvatar nickname={profile.nickname} avatar={profile.avatar} size={112} crown={crown} presence={presence} />
              </View>
            ) : <GoldAvatar nickname={profile.nickname} avatar={profile.avatar} size={118} crown={crown} presence={presence} />}
          </Pressable>
        </View>
        <View style={st.identity}>
          <StyledNickname style={st.name} accessibilityRole="header" testID="profile-name"
            color={profile.premiumNameColor} effect={profile.premiumNameEffect} staff={profile.staff}
            usernameColor={profile.usernameColor}>{profile.nickname}</StyledNickname>
          <View style={st.metaRow}>
            <Text style={st.handle}>@{profile.handle}</Text>
            <View style={[st.metaDot, { backgroundColor: P.border }]} />
            <StatusLine presence={presence} />
            <OfficialInstagramIcon />
          </View>
          {crown || badgeNames.length || purchasedBadgeNames.length || profile.isAdmin ? (
            <View style={st.badgeRow}>
              {crown ? (
                <View style={[st.badge, st.featureBadge]} testID="profile-crown-badge">
                  <Text style={st.badgeText}>{crown === 'premium' ? 'Afilli Premium' : 'Çok Okunan Yazar'}</Text>
                </View>
              ) : null}
              {profile.isAdmin ? <View style={[st.badge, st.roleBadge]}><Text style={st.role}>Afilli ekibi</Text></View> : null}
              {badgeNames.length ? <View testID="profile-writer-badges" style={st.badgeRow}>
                {badgeNames.map((name) => <View key={name} style={st.writerBadge}><Text style={st.writerBadgeText}>{name}</Text></View>)}
              </View> : null}
              {purchasedBadgeNames.length ? <View testID="profile-purchased-writer-badges" style={st.badgeRow}>
                {purchasedBadgeNames.map((name) => <View key={name} style={[st.writerBadge, st.purchasedWriterBadge]}><Text style={st.purchasedWriterBadgeText}>{name}</Text></View>)}
              </View> : null}
            </View>
          ) : null}
          {bioLines.length || profile.quote ? (
            <View style={st.about}>
              {bioLines.length ? <Text style={st.bio}>{bioLines.join('\n')}</Text> : null}
              {profile.quote ? <Text style={st.quote}>"{profile.quote}"</Text> : null}
          {profile.isMe ? <View style={st.quickLinks}>
            <Pressable testID="profile-premium-link" accessibilityRole="link" onPress={() => router.push('/premium')} style={st.premiumLink}>
              <Feather name="sliders" size={13} color={P.gold} />
              <Text style={st.premiumLinkText} numberOfLines={1}>Görünüm tercihlerini düzenle</Text>
              <Feather name="chevron-right" size={13} color={P.gold} />
            </Pressable>
          </View> : null}
            </View>
          ) : null}
        </View>
        <View style={st.actions}>{actions}</View>
        {profile.isMe ? <ProfilePurchaseOptions profile={profile} purchaseInfo={purchaseInfo ?? null}
          loading={purchaseInfoLoading ?? false} failed={purchaseInfoError ?? false} /> : null}
        <View style={st.stats}>
          <ProfileMetric testID="profile-stat-books" icon="book-open-page-variant" value={compactCount(profile.bookCount)} label="Kitap" onPress={onBooks} />
          <View style={st.metricDivider} />
          <ProfileMetric testID="profile-stat-followers" icon="account-group" value={compactCount(profile.followersCount)} label="Takipçi" onPress={() => setList('followers')} />
          <View style={st.metricDivider} />
          <ProfileMetric testID="profile-stat-following" icon="account-heart" value={compactCount(profile.followingCount)} label="Takip" onPress={() => setList('following')} />
        </View>
      </View>
      <ConnectionsSheet profileId={profile.id} kind={list} onClose={() => setList(null)} />
    </View>
  );
}

function ProfilePurchaseOptions({ profile, purchaseInfo, loading, failed }: {
  profile: ReaderProfile;
  purchaseInfo: CommunityChatMembershipResponse | null;
  loading: boolean;
  failed: boolean;
}) {
  const { magazine: P } = useTheme();
  const { width: viewportWidth, fontScale } = useWindowDimensions();
  const vipPlan = purchaseInfo?.plans.find((plan) => plan.enabled && plan.tier === 'vip');
  const vipMembership = purchaseInfo?.membership ?? null;
  const price = (amount: number | undefined) => amount && amount > 0
    ? new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY', maximumFractionDigits: 0 }).format(amount)
    : 'Fiyat bekleniyor';
  const items = [
    {
      key: 'afilli-premium',
      title: 'Afilli Premium Üyelik',
      icon: 'award' as const,
      owned: profile.premium,
      manage: true,
      status: profile.premium ? 'Hesabında etkin' : '30 günlük üyelik',
      price: purchaseInfo?.profilePrices.afilliPremiumTry,
    },
    {
      key: 'vip-membership',
      title: 'VIP Üyelik',
      icon: 'shield' as const,
      owned: !!vipMembership,
      manage: true,
      status: vipMembership ? `Sohbet ${vipMembership.tier.toUpperCase()} etkin`
        : vipPlan ? `${vipPlan.durationDays} günlük sohbet üyeliği` : 'Paket bekleniyor',
      price: vipPlan?.priceTry,
    },
    {
      key: 'writer-badge',
      title: 'Yazar Rozeti',
      icon: 'edit-3' as const,
      owned: (profile.purchasedWriterBadges ?? []).includes('writer'),
      manage: false,
      status: (profile.purchasedWriterBadges ?? []).includes('writer') ? 'Hesabında var' : 'Kalıcı profil rozeti',
      price: purchaseInfo?.profilePrices.writerBadgeTry,
    },
    {
      key: 'master-writer-badge',
      title: 'Usta Yazar Rozeti',
      icon: 'star' as const,
      owned: (profile.purchasedWriterBadges ?? []).includes('master'),
      manage: false,
      status: (profile.purchasedWriterBadges ?? []).includes('master') ? 'Hesabında var' : 'Kalıcı profil rozeti',
      price: purchaseInfo?.profilePrices.masterWriterBadgeTry,
    },
  ];
  const priceInfo = failed ? 'Fiyat bilgisi alınamadı' : loading ? 'Fiyat bilgisi yükleniyor' : undefined;
  const availableRowWidth = Math.max(0, viewportWidth - 78);
  const minimumCardWidth = 120 + Math.min(Math.max(fontScale - 1, 0), 1) * 35;
  const columnCount = Math.max(1, Math.min(4, Math.floor((availableRowWidth + 6) / (minimumCardWidth + 6))));
  const cardBasis = columnCount === 1 ? '100%' : columnCount === 2 ? '48%' : columnCount === 3 ? '31%' : '23%';
  return (
    <View style={purchaseStyles.section} testID="profile-purchase-options">
      <View style={[purchaseStyles.frame, { backgroundColor: P.background, borderColor: P.gold }]}>
        <Text accessibilityRole="header" style={[purchaseStyles.heading, { color: P.gold }]}>Üyelikler ve yazar rozetleri</Text>
        <View style={purchaseStyles.row}>
        {items.map((item) => (
          <Pressable
            key={item.key}
            accessible
            accessibilityRole="button"
            accessibilityLanguage="tr-TR"
            accessibilityLabel={item.owned
              ? `${item.title}. ${item.status}. ${priceInfo ?? `Fiyat: ${price(item.price)}`}. ${item.manage ? 'Yönet.' : 'Etkin.'}`
              : `${item.title}. ${item.status}. ${priceInfo ?? `Fiyat: ${price(item.price)}`}. IBAN ve dekontla Web ödeme sayfasından satın al.`}
            testID={`profile-purchase-${item.key}`}
            onPress={() => {
              if (item.owned) {
                if (item.manage) router.push('/premium');
                else Alert.alert(item.title, 'Bu hak hesabında etkin.');
                return;
              }
              const product = item.key === 'afilli-premium' ? 'afilli_premium'
                : item.key === 'vip-membership' ? 'vip_membership'
                  : item.key === 'writer-badge' ? 'writer_badge_writer'
                    : 'writer_badge_master';
              router.push({ pathname: '/web-purchase', params: { kind: 'profile_product', product } });
            }}
            style={({ pressed }) => [
              purchaseStyles.card,
              { borderColor: P.gold, opacity: pressed ? 0.78 : 1, flexBasis: cardBasis },
            ]}
          >
            <LinearGradient colors={[P.card, P.background]} style={purchaseStyles.cardFill}>
              <View style={[purchaseStyles.icon, { borderColor: P.gold }]}>
                <Feather name={item.icon} size={18} color={P.gold} />
              </View>
              <Text allowFontScaling style={[purchaseStyles.title, { color: P.text }]}>{item.title}</Text>
              <Text allowFontScaling style={[purchaseStyles.status, { color: item.owned ? P.gold : P.muted }]}>
                {item.status}
              </Text>
              <Text allowFontScaling style={[purchaseStyles.price, { color: P.text }]}>
                {priceInfo ?? `Fiyat: ${price(item.price)}`}
              </Text>
              <View style={[purchaseStyles.buy, { backgroundColor: item.owned ? P.input : P.gold }]}>
                <Text allowFontScaling style={[purchaseStyles.buyText, { color: item.owned ? P.text : P.background }]}>
                  {item.owned ? (item.manage ? 'Yönet' : 'Etkin') : 'Satın Al'}
                </Text>
              </View>
            </LinearGradient>
          </Pressable>
        ))}
        </View>
      </View>
    </View>
  );
}

const purchaseStyles = StyleSheet.create({
  section: { width: '100%', marginTop: 15 },
  frame: { borderWidth: 1, borderRadius: 20, padding: 7, gap: 7 },
  heading: { fontFamily: F.semi, fontSize: 12, lineHeight: 16, letterSpacing: 1.1, textTransform: 'uppercase', textAlign: 'center' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  card: { flexGrow: 0, flexShrink: 0, minWidth: 0, minHeight: 176, borderWidth: 1, borderRadius: 15 },
  cardFill: { flex: 1, minHeight: 174, alignItems: 'center', justifyContent: 'flex-start', gap: 7, paddingHorizontal: 7, paddingVertical: 10 },
  icon: { width: 31, height: 31, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 16, backgroundColor: 'rgba(0,0,0,0.18)' },
  title: { width: '100%', fontFamily: F.serifBold, fontSize: 13, lineHeight: 18, textAlign: 'center' },
  status: { width: '100%', fontFamily: F.med, fontSize: 11, lineHeight: 15, textAlign: 'center' },
  price: { width: '100%', fontFamily: F.semi, fontSize: 12, lineHeight: 16, textAlign: 'center' },
  buy: { minHeight: 32, width: '100%', justifyContent: 'center', borderRadius: 12, paddingHorizontal: 5, paddingVertical: 4, marginTop: 'auto' },
  buyText: { fontFamily: F.semi, fontSize: 11, lineHeight: 15, textAlign: 'center' },
});

function ProfileMetric({ icon, value, label, onPress, testID }: { icon: keyof typeof MaterialCommunityIcons.glyphMap; value: string; label: string; onPress: () => void; testID: string }) {
  const { magazine: P } = useTheme();
  const st = useStStyles();
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={`${value} ${label}, listeyi aç`} onPress={onPress}
      style={({ pressed }) => [st.metric, pressed && { opacity: 0.65 }]}>
      <MaterialCommunityIcons name={icon} size={17} color={P.gold} />
      <Text style={st.metricValue}>{value}</Text>
      <Text style={st.metricLabel}>{label}</Text>
    </Pressable>
  );
}

const useStStyles = makeStyles((t) => {
  const { magazine: P, social: S } = t;
  return StyleSheet.create({
  // +76 dp from 120 dp is approximately 2 cm on the common Android 160 dpi baseline.
  coverWrap: { height: 196, marginHorizontal: 0, borderRadius: 0, overflow: 'hidden', borderWidth: 0, borderBottomWidth: 1, borderColor: P.gold },
  profileCard: { position: 'relative', marginHorizontal: 18, paddingTop: 70, paddingHorizontal: 14, paddingBottom: 14, borderRadius: 22, borderWidth: 1, borderColor: P.border, backgroundColor: P.card },
  avatarFloat: { position: 'absolute', top: -62, left: 0, right: 0, alignItems: 'center', zIndex: 2 },
  avatarFrame: { padding: 2, borderWidth: 2, borderRadius: 66, backgroundColor: P.card },
  identity: { alignItems: 'center', gap: 7 },
  name: { maxWidth: '100%', fontFamily: F.serifBold, fontSize: 29, lineHeight: 36, color: P.text, textAlign: 'center', marginTop: 2, textShadowColor: 'rgba(201,162,75,0.28)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 4 },
  metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', gap: 7, minHeight: 26 },
  handle: { fontFamily: F.med, fontSize: 13, color: P.muted },
  metaDot: { width: 3, height: 3, borderRadius: 2 },
  badgeRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', gap: 6 },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 14, borderWidth: 1, borderColor: P.border, backgroundColor: P.input },
  featureBadge: { borderColor: P.gold, backgroundColor: P.card },
  roleBadge: { borderColor: P.border, backgroundColor: P.card },
  badgeText: { fontFamily: F.semi, fontSize: 10, letterSpacing: 0.35, color: S.foilDeep, textTransform: 'uppercase' },
  writerBadge: { borderWidth: 1, borderColor: S.foilMid, backgroundColor: P.card, borderRadius: 12, paddingHorizontal: 8, paddingVertical: 4 },
  writerBadgeText: { fontFamily: F.semi, fontSize: 10, color: S.foilDeep },
  purchasedWriterBadge: { backgroundColor: S.foilDeep, borderColor: P.gold },
  purchasedWriterBadgeText: { fontFamily: F.semi, fontSize: 10, color: P.card },
  role: { fontFamily: F.semi, fontSize: 10, color: P.muted },
  about: { width: '100%', alignItems: 'center', gap: 6, marginTop: 2, paddingHorizontal: 8 },
  bio: { fontFamily: F.med, fontSize: 13, color: P.text, textAlign: 'center', lineHeight: 19 },
  quote: { fontFamily: 'PlayfairDisplay_400Regular_Italic', fontSize: 14, color: P.muted, textAlign: 'center', lineHeight: 20 },
  quickLinks: { width: '100%', flexDirection: 'row', alignItems: 'stretch', justifyContent: 'center', gap: 8, marginTop: 2 },
  premiumLink: { minHeight: 32, flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 9, borderRadius: 14, borderWidth: 1, borderColor: P.border, backgroundColor: P.input },
  premiumLinkText: { flexShrink: 1, fontFamily: F.semi, fontSize: 10, lineHeight: 13, color: P.text, textAlign: 'center' },
  stats: { flexDirection: 'row', alignItems: 'stretch', marginTop: 14, paddingVertical: 9, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: P.border },
  metric: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2, minHeight: 56 },
  metricValue: { fontFamily: F.serifBold, fontSize: 18, color: P.text },
  metricLabel: { fontFamily: F.body, fontSize: 11, color: P.muted },
  metricDivider: { width: StyleSheet.hairlineWidth, marginVertical: 8, backgroundColor: P.border },
  actions: { flexDirection: 'row', gap: 8, marginTop: 12 },
  });
});
