import React from 'react';
import { Platform, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { router, usePathname, type Href } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { tap } from '@/components/ui';
import { getBottomNavigationLabel, getBottomNavigationLayout, getBottomNavigationTab, type MainNavigationTab } from '@/lib/bottom-navigation';
import { useDirectMessages } from '@/context/DirectMessagesContext';

type NavItem = {
  tab: MainNavigationTab;
  path: Href;
  label: string;
  testID: string;
  icon: keyof typeof MaterialCommunityIcons.glyphMap;
  activeIcon: keyof typeof MaterialCommunityIcons.glyphMap;
};

const ITEMS: NavItem[] = [
  { tab: 'home', path: '/', label: 'Ana Sayfa', testID: 'tab-index', icon: 'home-outline', activeIcon: 'home' },
  { tab: 'library', path: '/library', label: 'Kitaplarım', testID: 'tab-library', icon: 'bookshelf', activeIcon: 'bookshelf' },
  { tab: 'write', path: '/write', label: 'Kitap Yaz', testID: 'tab-write', icon: 'feather', activeIcon: 'feather' },
  { tab: 'messages', path: '/messages', label: 'Mesajlar', testID: 'tab-messages', icon: 'message-outline', activeIcon: 'message' },
  { tab: 'profile', path: '/profile', label: 'Profilim', testID: 'tab-profile', icon: 'account-outline', activeIcon: 'account' },
];

export function BottomNavigation() {
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const { width, fontScale } = useWindowDimensions();
  const activeTab = getBottomNavigationTab(pathname);
  const { conversations } = useDirectMessages();
  const unreadMessages = conversations.reduce((sum, conversation) => sum + conversation.unreadCount, 0);
  const bottom = Platform.OS === 'web' ? 34 : insets.bottom;
  const barWidth = Math.min(Math.max(0, width - 36), width >= 680 ? 368 : 344);
  const layout = getBottomNavigationLayout(width, fontScale, bottom);
  const wrapLabels = layout.wrapLabels;
  const hasUnreadMessages = unreadMessages > 0;

  return (
    <View testID="bottom-navigation" style={[styles.container, { paddingBottom: bottom + 12 }]}>
      <View testID="bottom-navigation-bar" style={[styles.bar, { width: barWidth, height: layout.barHeight }]}>
        <View pointerEvents="none" style={styles.blurLayer}>
          <BlurView intensity={20} tint="dark" style={StyleSheet.absoluteFill} />
        </View>
        {ITEMS.map((item, index) => {
          const active = activeTab === item.tab;
          const isWrite = index === 2;
          const label = getBottomNavigationLabel(item.tab, fontScale, width);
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
                active && !isWrite && styles.activeItem,
                isWrite && styles.writeItem,
                { opacity: pressed ? 0.88 : 1 },
              ]}
            >
              {isWrite ? (
                <>
                  <LinearGradient
                    testID="bottom-navigation-write-circle"
                    colors={['#22c55e', '#15803d']}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    style={styles.writeCircle}
                  >
                    <MaterialCommunityIcons name="pencil" size={18} color="#ffffff" />
                  </LinearGradient>
                  <Text testID="tab-label-write" allowFontScaling numberOfLines={wrapLabels ? 2 : 1} ellipsizeMode="clip"
                    style={[styles.label, styles.writeLabel]}>{label}</Text>
                </>
              ) : (
                <>
                  <View style={styles.icon}>
                    <MaterialCommunityIcons name={active ? item.activeIcon : item.icon} size={17} color={active ? '#4ade80' : '#8e98aa'} />
                    {item.tab === 'messages' && hasUnreadMessages && (
                      <View testID="messages-unread-dot" style={styles.badge}>
                        <Text style={styles.badgeText}>{unreadMessages > 99 ? '99+' : unreadMessages}</Text>
                      </View>
                    )}
                  </View>
                  <Text testID={`tab-label-${item.tab}`} allowFontScaling numberOfLines={wrapLabels ? 2 : 1} ellipsizeMode="clip"
                    style={[styles.label, active && styles.activeLabel]}>{label}</Text>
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
  container: {
    flexShrink: 0, width: '100%', alignSelf: 'center', alignItems: 'center',
    paddingTop: 7, justifyContent: 'flex-end',
  },
  bar: {
    height: 54, flexDirection: 'row', alignItems: 'center', overflow: 'visible',
    borderRadius: 999, borderWidth: 1, borderColor: 'rgba(255,255,255,0.14)',
    backgroundColor: 'transparent',
    shadowColor: '#000', shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.52, shadowRadius: 14, elevation: 10,
  },
  blurLayer: {
    position: 'absolute', top: 0, right: 0, bottom: 0, left: 0,
    borderRadius: 999, overflow: 'hidden', backgroundColor: 'rgba(18,22,30,0.90)',
  },
  item: {
    position: 'relative', flex: 1, minWidth: 0, height: 42, marginHorizontal: 1,
    borderRadius: 999, justifyContent: 'center', alignItems: 'center', gap: 2,
  },
  activeItem: { backgroundColor: 'rgba(22,163,74,0.15)' },
  icon: { position: 'relative', width: 20, height: 19, alignItems: 'center', justifyContent: 'center' },
  label: { alignSelf: 'stretch', flexShrink: 1, fontSize: 9, lineHeight: 12, textAlign: 'center', color: '#8e98aa', fontFamily: 'Inter_700Bold' },
  activeLabel: { color: '#4ade80' },
  writeItem: { zIndex: 1, justifyContent: 'center', gap: 0, overflow: 'visible' },
  writeLabel: { marginTop: -7, color: '#86efac', fontSize: 8.5, lineHeight: 11, fontFamily: 'Inter_700Bold' },
  writeCircle: {
    width: 40, height: 40, borderRadius: 20, borderWidth: 2, borderColor: '#0b0d11',
    alignItems: 'center', justifyContent: 'center', transform: [{ translateY: -7 }],
    shadowColor: 'rgba(22,163,74,0.48)', shadowOffset: { width: 0, height: 6 }, shadowOpacity: 1, shadowRadius: 8, elevation: 8,
  },
  badge: {
    position: 'absolute', top: -2, right: -5, minWidth: 14, height: 14, paddingHorizontal: 3,
    borderRadius: 999, backgroundColor: '#ef4444', borderWidth: 1.5, borderColor: '#12161e',
    alignItems: 'center', justifyContent: 'center',
  },
  badgeText: { color: '#ffffff', fontFamily: 'Inter_700Bold', fontSize: 8.5, lineHeight: 10 },
});
