import React, { useEffect, useState } from 'react';
import { Keyboard, Platform, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { Feather } from '@expo/vector-icons';
import { router, usePathname, type Href } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BlurView } from 'expo-blur';
import { tap } from '@/components/ui';
import { BOTTOM_NAV_COLORS, BOTTOM_NAV_DIMENSIONS, getBottomNavigationColors, getBottomNavigationLabel, getBottomNavigationLayout, getBottomNavigationTab, type MainNavigationTab } from '@/lib/bottom-navigation';
import { useDirectMessages } from '@/context/DirectMessagesContext';
import { useTheme } from '@/hooks/useTheme';

type NavItem = {
  tab: MainNavigationTab;
  path: Href;
  label: string;
  testID: string;
  icon: keyof typeof Feather.glyphMap;
};

const ITEMS: NavItem[] = [
  { tab: 'home', path: '/', label: 'Ana Sayfa', testID: 'tab-index', icon: 'home' },
  { tab: 'library', path: '/library', label: 'Kitaplarım', testID: 'tab-library', icon: 'book-open' },
  { tab: 'write', path: '/write', label: 'Kitap Yaz', testID: 'tab-write', icon: 'feather' },
  { tab: 'messages', path: '/messages', label: 'Mesajlar', testID: 'tab-messages', icon: 'message-circle' },
  { tab: 'profile', path: '/profile', label: 'Profilim', testID: 'tab-profile', icon: 'user' },
];

export function BottomNavigation() {
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const { width, fontScale } = useWindowDimensions();
  const theme = useTheme();
  const navColors = getBottomNavigationColors(theme);
  const activeTab = getBottomNavigationTab(pathname);
  const { conversations } = useDirectMessages();
  const unreadMessages = conversations.reduce((sum, conversation) => sum + conversation.unreadCount, 0);
  const bottom = Platform.OS === 'web' ? 34 : insets.bottom;
  const layout = getBottomNavigationLayout(width, fontScale, bottom);
  const barWidth = layout.barWidth;
  const wrapLabels = layout.wrapLabels;
  const hasUnreadMessages = unreadMessages > 0;

  useEffect(() => {
    if (Platform.OS === 'web') return undefined;
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSubscription = Keyboard.addListener(showEvent, () => setKeyboardVisible(true));
    const hideSubscription = Keyboard.addListener(hideEvent, () => setKeyboardVisible(false));
    return () => {
      showSubscription.remove();
      hideSubscription.remove();
    };
  }, []);

  if (Platform.OS !== 'web' && pathname === '/write' && keyboardVisible) return null;

  return (
    <View testID="bottom-navigation" style={[styles.container, { paddingBottom: bottom + BOTTOM_NAV_DIMENSIONS.bottomOffset }]}>
      <View
        testID="bottom-navigation-bar"
        accessibilityRole="tablist"
        accessibilityLabel="Alt menü"
        style={[styles.bar, { width: barWidth, height: layout.barHeight, backgroundColor: navColors.glassBackground,
          borderColor: navColors.glassBorder, shadowColor: navColors.shadow }]}
      >
        <View pointerEvents="none" style={[styles.blurLayer, { backgroundColor: navColors.glassBackground }]}>
          <BlurView intensity={20} tint={theme.mode === 'dark' ? 'dark' : 'light'} style={StyleSheet.absoluteFill} />
        </View>
        {ITEMS.map((item) => {
          const active = activeTab === item.tab;
          const isWrite = item.tab === 'write';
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
                active && !isWrite && [styles.activeItem, { backgroundColor: navColors.activeBackground }],
                active && styles.activePosition,
                isWrite && styles.writeItem,
                { height: layout.itemHeight, opacity: pressed ? 0.82 : 1 },
              ]}
            >
              {isWrite ? (
                <>
                  <View
                    testID="bottom-navigation-write-circle"
                    style={[styles.writeCircle, { backgroundColor: navColors.writeButton, borderColor: navColors.writeBorder, shadowColor: navColors.writeShadow }]}
                  >
                    <Feather name={item.icon} size={BOTTOM_NAV_DIMENSIONS.writeIconSize} color={navColors.white} strokeWidth={active ? 2.3 : 1.85} />
                  </View>
                  <Text testID="tab-label-write" allowFontScaling numberOfLines={wrapLabels ? 2 : 1} ellipsizeMode="clip"
                    style={[styles.label, styles.writeLabel, { color: navColors.writeLabel, lineHeight: layout.writeLabelLineHeight }]}>{label}</Text>
                </>
              ) : (
                <>
                  <View style={styles.icon}>
                    <Feather name={item.icon} size={BOTTOM_NAV_DIMENSIONS.iconSize} color={active ? navColors.active : navColors.inactive} strokeWidth={active ? 2.3 : 1.85} />
                    {item.tab === 'messages' && hasUnreadMessages && (
                      <View testID="messages-unread-dot" style={[styles.badge, { borderColor: navColors.unreadBorder }]}>
                        <Text style={styles.badgeText}>{unreadMessages > 99 ? '99+' : unreadMessages}</Text>
                      </View>
                    )}
                  </View>
                  <Text testID={`tab-label-${item.tab}`} allowFontScaling numberOfLines={wrapLabels ? 2 : 1} ellipsizeMode="clip"
                    style={[styles.label, { color: active ? navColors.active : navColors.inactive, lineHeight: layout.labelLineHeight }]}>{label}</Text>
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
    height: BOTTOM_NAV_DIMENSIONS.barHeight, flexDirection: 'row', alignItems: 'center', overflow: 'visible',
    paddingHorizontal: BOTTOM_NAV_DIMENSIONS.paddingHorizontal, borderTopLeftRadius: BOTTOM_NAV_DIMENSIONS.barTopRadius, borderTopRightRadius: BOTTOM_NAV_DIMENSIONS.barTopRadius,
    borderBottomLeftRadius: 0, borderBottomRightRadius: 0, borderWidth: 1,
    shadowOffset: { width: 0, height: -5 }, shadowOpacity: 0.08, shadowRadius: 11, elevation: 3,
  },
  blurLayer: {
    position: 'absolute', top: 0, right: 0, bottom: 0, left: 0,
    borderTopLeftRadius: BOTTOM_NAV_DIMENSIONS.barTopRadius, borderTopRightRadius: BOTTOM_NAV_DIMENSIONS.barTopRadius,
    borderBottomLeftRadius: 0, borderBottomRightRadius: 0,
    overflow: 'hidden',
  },
  item: {
    position: 'relative', flex: 1, minWidth: 0, height: BOTTOM_NAV_DIMENSIONS.itemMinHeight,
    marginHorizontal: BOTTOM_NAV_DIMENSIONS.itemMarginHorizontal,
    paddingHorizontal: BOTTOM_NAV_DIMENSIONS.itemPaddingHorizontal,
    borderRadius: BOTTOM_NAV_DIMENSIONS.itemRadius, justifyContent: 'center', alignItems: 'center', gap: BOTTOM_NAV_DIMENSIONS.itemGap,
  },
  activeItem: {},
  activePosition: { transform: [{ translateY: BOTTOM_NAV_DIMENSIONS.activePositionOffsetY }] },
  icon: { position: 'relative', width: 20, height: 19, alignItems: 'center', justifyContent: 'center' },
  label: { alignSelf: 'stretch', flexShrink: 1, fontSize: BOTTOM_NAV_DIMENSIONS.labelFontSize, textAlign: 'center', color: BOTTOM_NAV_COLORS.inactive, fontFamily: 'Inter_700Bold' },
  writeItem: { zIndex: 1, justifyContent: 'center', gap: 0, overflow: 'visible' },
  writeLabel: { marginTop: BOTTOM_NAV_DIMENSIONS.writeLabelOffsetY, fontSize: BOTTOM_NAV_DIMENSIONS.writeLabelFontSize, fontFamily: 'Inter_700Bold' },
  writeCircle: {
    width: BOTTOM_NAV_DIMENSIONS.writeButtonSize, height: BOTTOM_NAV_DIMENSIONS.writeButtonSize,
    borderRadius: BOTTOM_NAV_DIMENSIONS.writeButtonSize / 2, borderWidth: BOTTOM_NAV_DIMENSIONS.writeButtonBorderWidth,
    alignItems: 'center', justifyContent: 'center', transform: [{ translateY: BOTTOM_NAV_DIMENSIONS.writeButtonOffsetY }],
    shadowOffset: { width: 0, height: 6 }, shadowOpacity: 1, shadowRadius: 8, elevation: 8,
  },
  badge: {
    position: 'absolute', top: BOTTOM_NAV_DIMENSIONS.unreadBadgeTop, right: BOTTOM_NAV_DIMENSIONS.unreadBadgeRight,
    minWidth: BOTTOM_NAV_DIMENSIONS.unreadBadgeSize, height: BOTTOM_NAV_DIMENSIONS.unreadBadgeSize,
    paddingHorizontal: BOTTOM_NAV_DIMENSIONS.unreadBadgePaddingHorizontal,
    borderRadius: 999, backgroundColor: BOTTOM_NAV_COLORS.unread, borderWidth: 1.5,
    alignItems: 'center', justifyContent: 'center',
  },
  badgeText: { color: BOTTOM_NAV_COLORS.white, fontFamily: 'Inter_700Bold', fontSize: BOTTOM_NAV_DIMENSIONS.unreadBadgeFontSize, lineHeight: 10 },
});
