import React, { useEffect } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { router, usePathname, type Href } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useColors } from '@/hooks/useColors';
import { tap } from '@/components/ui';
import { useGetBookNotifications, getGetBookNotificationsQueryKey } from '@workspace/api-client-react';
import { useCommunity } from '@/context/CommunityContext';
import { scoped, actorRequest } from '@/components/profile/hooks';
import { WriteDisc } from '@/components/home/Marks';
import colors from '@/constants/colors';
import { useAppearance } from '@/context/AppearanceContext';
import { useTheme } from '@/hooks/useTheme';
import { getBottomNavigationLabel, getBottomNavigationLayout, getBottomNavigationTab, type MainNavigationTab } from '@/lib/bottom-navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useDirectMessages } from '@/context/DirectMessagesContext';
import { getHomePalette } from '@/lib/homeLuxuryPalette';

type NavItem = {
  tab: MainNavigationTab;
  path: Href;
  label: string;
  testID: string;
  icon: keyof typeof MaterialCommunityIcons.glyphMap;
  activeIcon: keyof typeof MaterialCommunityIcons.glyphMap;
};

const ITEMS: NavItem[] = [
  { tab: 'home', path: '/', label: 'Anasayfa', testID: 'tab-index', icon: 'home-outline', activeIcon: 'home' },
  { tab: 'library', path: '/library', label: 'Kitaplarım', testID: 'tab-library', icon: 'bookshelf', activeIcon: 'bookshelf' },
  { tab: 'write', path: '/write', label: 'Kitap Yaz', testID: 'tab-write', icon: 'feather', activeIcon: 'feather' },
  { tab: 'saved', path: '/saved', label: 'Bildirimler', testID: 'tab-saved', icon: 'bell-outline', activeIcon: 'bell' },
  { tab: 'profile', path: '/profile', label: 'Profil', testID: 'tab-profile', icon: 'account-outline', activeIcon: 'account' },
];

// A normal-flow sibling of the screen navigator: reserves its entire height,
// including the raised circle, so no scrollable content sits behind the bar.
export function BottomNavigation() {
  const c = useColors();
  const queryClient = useQueryClient();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const { width, fontScale } = useWindowDimensions();
  const activeTab = getBottomNavigationTab(pathname);
  const { ready, userId } = useCommunity();
  const { videoNotificationRevision } = useDirectMessages();
  // Canonical server unread total for book notifications (chapter, book_like, book_comment, comment_reply).
  const book = useGetBookNotifications(undefined, { query: { enabled: ready && !!userId, queryKey: scoped(getGetBookNotificationsQueryKey(), userId), refetchInterval: 15000 }, request: actorRequest(userId) });
  useEffect(() => {
    if (!videoNotificationRevision || !userId) return;
    void queryClient.invalidateQueries({ queryKey: scoped(getGetBookNotificationsQueryKey(), userId) });
  }, [videoNotificationRevision, queryClient, userId]);
  const unreadCount = userId ? book.data?.unreadCount ?? 0 : 0;
  const hasUnread = unreadCount > 0;
  const { isLava } = useAppearance();
  const t = useTheme();
  const H = t.home;
  const homePalette = getHomePalette(t);
  const isHomeLanding = pathname === '/';
  const bottom = Platform.OS === 'web' ? 34 : insets.bottom;
  const layout = getBottomNavigationLayout(width, fontScale, bottom);
  const barBackground = isHomeLanding
    ? homePalette.nav
    : isLava
      ? colors.lava.pill
      : t.id === 'acikBordo'
        ? t.light.accent
        : H.navBar;
  const containerBackground = isHomeLanding ? homePalette.background : isLava ? colors.lava.bg : c.background;

  return (
    <View testID="bottom-navigation" style={[styles.container, { backgroundColor: containerBackground, paddingBottom: layout.bottomPadding }]}>
      <View testID="bottom-navigation-bar" style={[styles.bar, { height: layout.barHeight, backgroundColor: barBackground, borderColor: isHomeLanding ? homePalette.gold : t.social.onBrand, shadowColor: isHomeLanding ? homePalette.goldDark : isLava ? colors.lava.flame : '#2B1A0E' }, isHomeLanding && styles.homeBar, isLava && !isHomeLanding && { shadowOpacity: 0.45, shadowRadius: 14 }]}>
        {ITEMS.map((item, index) => {
          const active = activeTab === item.tab;
          const isWrite = index === 2;
          const label = getBottomNavigationLabel(item.tab, fontScale);
          // Only the Profile tab turns gold when active; the rest keep the original brown.
          const color = isHomeLanding
            ? active ? homePalette.goldLight : homePalette.creamMuted
            : isLava ? (active ? (index === 4 ? c.gold : c.brown) : c.mutedForeground) : active ? (index === 4 ? t.light.gold : H.ink) : t.light.mutedForeground;
          return (
            <Pressable
              key={item.testID}
              testID={item.testID}
              accessibilityRole="tab"
              accessibilityLabel={item.label + (index === 3 && hasUnread ? ', ' + unreadCount + ' okunmamış bildirim' : '')}
              accessibilityState={{ selected: active }}
              onPress={() => { tap(); router.navigate(item.path); }}
              style={({ pressed }) => [
                styles.item,
                isWrite && styles.writeItem,
                { opacity: pressed ? 0.75 : 1 },
              ]}
            >
              {isWrite ? (
                <>
                  <View testID="bottom-navigation-write-circle" style={[styles.writeCircle, { backgroundColor: barBackground, borderColor: isHomeLanding ? homePalette.goldLight : t.social.onBrand, shadowColor: isHomeLanding ? homePalette.goldDark : '#000' }, isHomeLanding && styles.homeWriteCircle]}>
                    <WriteDisc size={70} disc={isHomeLanding ? homePalette.backgroundDeep : colors.home.disc} ring={isHomeLanding ? homePalette.goldLight : colors.home.discRing} />
                  </View>
                  <Text testID="tab-label-write" allowFontScaling numberOfLines={layout.wrapLabels ? 2 : 1} ellipsizeMode="clip"
                    style={[styles.label, styles.writeLabel, { color: isHomeLanding ? homePalette.cream : isLava ? colors.home.ink : H.ink, fontFamily: 'Inter_700Bold' }]}>{label}</Text>
                </>
              ) : (
                <>
                  <View style={styles.icon}>
                    <MaterialCommunityIcons name={active ? item.activeIcon : item.icon} size={25} color={color} />
                    {index === 3 && hasUnread && (
                      <View testID="notification-unread-dot" style={[styles.dot, { backgroundColor: H.badge, borderColor: isLava ? c.background : barBackground }]} />
                    )}
                  </View>
                  <Text testID={`tab-label-${item.tab}`} allowFontScaling numberOfLines={layout.wrapLabels ? 2 : 1} ellipsizeMode="clip"
                    style={[styles.label, { color, fontFamily: active ? 'Inter_700Bold' : 'Inter_500Medium' }]}>{label}</Text>
                </>
              )}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flexShrink: 0, paddingTop: 34, paddingHorizontal: 10 },
    homeBar: { borderWidth: 1.5, shadowOpacity: 0.42, shadowRadius: 14, elevation: 8 },
    homeWriteCircle: { borderWidth: 2, shadowOpacity: 0.58, shadowRadius: 12, elevation: 9 },
  bar: {
    height: 76, flexDirection: 'row', alignItems: 'stretch',
    borderRadius: 999, borderWidth: 1,
    shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.15, shadowRadius: 8, elevation: 5,
  },
  item: { flex: 1, minWidth: 0, justifyContent: 'center', alignItems: 'center', gap: 4 },
  icon: { position: 'relative', width: 30, height: 29, alignItems: 'center', justifyContent: 'center' },
  label: { alignSelf: 'stretch', flexShrink: 1, fontSize: 10, textAlign: 'center' },
  writeItem: { zIndex: 1, justifyContent: 'flex-end', paddingBottom: 10 },
  writeLabel: { marginTop: 0 },
  writeCircle: {
    position: 'absolute', top: -32, width: 80, height: 80, borderRadius: 40, borderWidth: 1.5,
    alignItems: 'center', justifyContent: 'center',
    shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.2, shadowRadius: 6, elevation: 6,
  },
  dot: { position: 'absolute', right: 0, top: 0, width: 10, height: 10, borderRadius: 5, borderWidth: 2 },
});
