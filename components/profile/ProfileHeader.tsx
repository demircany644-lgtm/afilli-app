import React, { useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import { makeStyles, useTheme } from '@/hooks/useTheme';
import { LinearGradient } from 'expo-linear-gradient';
import type { ReaderProfile } from '@workspace/api-client-react';
import { router } from 'expo-router';
import { F } from '@/components/ui';
import { mediaUrl } from '@/components/bulletins/common';
import { GoldAvatar, StatusLine } from './kit';
import { OfficialInstagramIcon } from './SocialRow';
import { ConnectionsSheet } from './ConnectionsSheet';
import { compactCount } from './hooks';
import { StyledNickname } from './StyledNickname';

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
export function ProfileHeader({ profile, actions, onBooks }: { profile: ReaderProfile; actions: React.ReactNode; onBooks: () => void; viewerIsAdmin?: boolean }) {
  const { magazine: P } = useTheme();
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
      <View style={[st.coverWrap, preferences && preferences.profileFrame !== 'classic' && { borderColor: frameColor, borderWidth: 2 }]}>
        {profile.cover ? <Image source={{ uri: mediaUrl(profile.cover) }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityLabel="Kapak fotoğrafı" />
          : <LinearGradient colors={background} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />}
        {profile.cover && preferences && preferences.profileBackground !== 'classic' ? <LinearGradient
          colors={preferences?.profileBackground === 'wine' ? ['rgba(84,23,39,0.20)', 'rgba(47,16,32,0.20)']
            : preferences?.profileBackground === 'starlight' ? ['rgba(23,23,38,0.18)', 'rgba(56,49,76,0.18)']
              : ['rgba(243,230,212,0.20)', 'rgba(216,198,167,0.20)']}
          style={StyleSheet.absoluteFill} /> : null}
        <LinearGradient colors={['transparent', P.background]} style={[StyleSheet.absoluteFill, { top: '45%' }]} />
      </View>
      <View style={st.profileCard}>
        <View style={st.avatarFloat}>
          {preferences?.profileFrame && preferences.profileFrame !== 'classic' ? (
            <View style={[st.avatarFrame, { borderColor: frameColor }]}>
              <GoldAvatar nickname={profile.nickname} avatar={profile.avatar} size={112} crown={crown} presence={presence} />
            </View>
          ) : <GoldAvatar nickname={profile.nickname} avatar={profile.avatar} size={118} crown={crown} presence={presence} />}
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
            </View>
          ) : null}
          <View style={st.quickLinks}>
            <Pressable testID="profile-premium-link" accessibilityRole="link" onPress={() => router.push('/premium')} style={st.premiumLink}>
              <Feather name="award" size={15} color={P.gold} />
              <Text style={st.premiumLinkText} numberOfLines={2}>{profile.isMe && profile.premium ? 'Özel görünüm tercihlerini düzenle' : 'Özel görünüm ve yazar rozetleri'}</Text>
              <Feather name="chevron-right" size={15} color={P.gold} />
            </Pressable>
          </View>
        </View>
        <View style={st.stats}>
          <ProfileMetric testID="profile-stat-books" icon="book-open-page-variant" value={compactCount(profile.bookCount)} label="Kitap" onPress={onBooks} />
          <View style={st.metricDivider} />
          <ProfileMetric testID="profile-stat-followers" icon="account-group" value={compactCount(profile.followersCount)} label="Takipçi" onPress={() => setList('followers')} />
          <View style={st.metricDivider} />
          <ProfileMetric testID="profile-stat-following" icon="account-heart" value={compactCount(profile.followingCount)} label="Takip" onPress={() => setList('following')} />
        </View>
        <View style={st.actions}>{actions}</View>
      </View>
      <ConnectionsSheet profileId={profile.id} kind={list} onClose={() => setList(null)} />
    </View>
  );
}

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
  coverWrap: { height: 196, marginHorizontal: 18, borderRadius: 22, overflow: 'hidden', borderWidth: 1, borderColor: P.border },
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
  premiumLink: { minHeight: 44, flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 9, borderRadius: 14, borderWidth: 1, borderColor: P.border, backgroundColor: P.input },
  premiumLinkText: { flexShrink: 1, fontFamily: F.semi, fontSize: 11, lineHeight: 15, color: P.text, textAlign: 'center' },
  stats: { flexDirection: 'row', alignItems: 'stretch', marginTop: 14, paddingVertical: 9, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: P.border },
  metric: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2, minHeight: 56 },
  metricValue: { fontFamily: F.serifBold, fontSize: 18, color: P.text },
  metricLabel: { fontFamily: F.body, fontSize: 11, color: P.muted },
  metricDivider: { width: StyleSheet.hairlineWidth, marginVertical: 8, backgroundColor: P.border },
  actions: { flexDirection: 'row', gap: 8, marginTop: 12 },
  });
});
