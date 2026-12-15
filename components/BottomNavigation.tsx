import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { router, usePathname, type Href } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useColors } from '@/hooks/useColors';
import { tap } from '@/components/ui';
import { WriteDisc } from '@/components/home/Marks';
import colors from '@/constants/colors';
import { useAppearance } from '@/context/AppearanceContext';
import { useTheme } from '@/hooks/useTheme';
import { getBottomNavigationLabel, getBottomNavigationLayout, getBottomNavigationTab, type MainNavigationTab } from '@/lib/bottom-navigation';
import { useDirectMessages } from '@/context/DirectMessagesContext';
import { getHomePalette } from '@/lib/homeLuxuryPalette';
import { TABLET_CONTENT_MAX_WIDTH } from '@/lib/responsive-layout';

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
  { tab: 'messages', path: '/messages', label: 'Mesaj', testID: 'tab-messages', icon: 'message-outline', activeIcon: 'message' },
  { tab: 'profile', path: '/profile', label: 'Profil', testID: 'tab-profile', icon: 'account-outline', activeIcon: 'account' },
];

// A normal-flow sibling of the screen navigator: reserves its entire height,
// including the raised circle, so no scrollable content sits behind the bar.
export function BottomNavigation() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const { width, fontScale } = useWindowDimensions();
  const activeTab = getBottomNavigationTab(pathname);
  const { conversations } = useDirectMessages();
  const unreadMessages = conversations.reduce((sum, conversation) => sum + conversation.unreadCount, 0);
  const hasUnreadMessages = unreadMessages > 0;
  const { isLava } = useAppearance();
  const t = useTheme();
  const H = t.home;
  const homePalette = getHomePalette(t);
  const isHomeLanding = pathname === '/';
  const bottom = Platform.OS === 'web' ? 34 : insets.bottom;
  const layout = getBottomNavigationLayout(width, fontScale, bottom);
  const barBackground = isHomeLanding ? homePalette.nav : isLava ? colors.lava.pill : H.navBar;
  const containerBackground = isHomeLanding ? homePalette.background : isLava ? colors.lava.bg : c.background;
  const outline = isHomeLanding ? homePalette.gold : t.light.gold;

  return (
    <View testID="bottom-navigation" style={[styles.container, { backgroundColor: containerBackground, paddingBottom: layout.bottomPadding }]}>
      <View testID="bottom-navigation-bar" style={[styles.bar, { height: layout.barHeight, backgroundColor: barBackground, borderColor: outline, shadowColor: isLava ? colors.lava.flame : outline }, isLava && { shadowOpacity: 0.4, shadowRadius: 14 }]}>
        {ITEMS.map((item, index) => {
          const active = activeTab === item.tab;
          const isWrite = index === 2;
          const label = getBottomNavigationLabel(item.tab, fontScale, width);
          const color = isHomeLanding
            ? active ? homePalette.goldLight : homePalette.creamMuted
            : active ? t.light.gold : (isLava ? c.mutedForeground : t.light.mutedForeground);
          return (
            <Pressable
              key={item.testID}
              testID={item.testID}
              accessibilityRole="tab"
              accessibilityLabel={item.label + (item.tab === 'messages' && hasUnreadMessages ? ', ' + unreadMessages + ' okunmamış mesaj' : '')}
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
                  <View testID="bottom-navigation-write-circle" style={[styles.writeCircle, { backgroundColor: barBackground, borderColor: outline, shadowColor: outline }]}>
                    <WriteDisc size={44} disc={isHomeLanding ? homePalette.backgroundDeep : t.home.disc} ring={outline} />
                  </View>
                  <Text testID="tab-label-write" allowFontScaling numberOfLines={layout.wrapLabels ? 2 : 1} ellipsizeMode="clip"
                    style={[styles.label, styles.writeLabel, { color: isHomeLanding ? homePalette.cream : t.light.gold, fontFamily: 'Inter_700Bold' }]}>{label}</Text>
                </>
              ) : (
                <>
                  <View style={styles.icon}>
                    <MaterialCommunityIcons name={active ? item.activeIcon : item.icon} size={23} color={color} />
                    {item.tab === 'messages' && hasUnreadMessages && (
                      <View testID="messages-unread-dot" style={[styles.dot, { backgroundColor: H.badge, borderColor: barBackground }]} />
                    )}
                  </View>
                  <Text testID={`tab-label-${item.tab}`} allowFontScaling numberOfLines={layout.wrapLabels ? 2 : 1} ellipsizeMode="clip"
                    style={[styles.label, { color, fontFamily: active ? 'Inter_700Bold' : 'Inter_500Medium' }, active && styles.activeLabel]}>{label}</Text>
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
  container: { flexShrink: 0, width: '100%', maxWidth: TABLET_CONTENT_MAX_WIDTH, alignSelf: 'center', paddingTop: 22, paddingHorizontal: 10 },
  bar: {
    height: 68, flexDirection: 'row', alignItems: 'stretch', overflow: 'visible',
    borderRadius: 999, borderWidth: 1,
    shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.2, shadowRadius: 8, elevation: 5,
  },
  item: { flex: 1, minWidth: 0, justifyContent: 'center', alignItems: 'center', gap: 3 },
  icon: { position: 'relative', width: 28, height: 27, alignItems: 'center', justifyContent: 'center' },
  label: { alignSelf: 'stretch', flexShrink: 1, fontSize: 10, textAlign: 'center' },
  activeLabel: { textShadowColor: 'rgba(217,166,78,0.42)', textShadowRadius: 5, textShadowOffset: { width: 0, height: 1 } },
  writeItem: { zIndex: 1, justifyContent: 'flex-end', paddingBottom: 6 },
  writeLabel: { marginTop: 0 },
  writeCircle: {
    position: 'absolute', top: -21, width: 52, height: 52, borderRadius: 26, borderWidth: 1.5,
    alignItems: 'center', justifyContent: 'center',
    shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.32, shadowRadius: 8, elevation: 6,
  },
  dot: { position: 'absolute', right: 0, top: 0, width: 10, height: 10, borderRadius: 5, borderWidth: 2 },
});
