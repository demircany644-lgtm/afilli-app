import type { ThemeTokens } from './themePalettes';

export type MainNavigationTab = 'home' | 'library' | 'write' | 'messages' | 'profile';
/**
 * Mirror the final .writer-bottom-nav CSS cascade in afilli-web/src/index.css.
 * The CSS remains the visual source of truth; bottom-navigation-visual.test.mjs
 * checks that these native values stay aligned with its rendered dock tokens.
 */
export const BOTTOM_NAV_COLORS = {
  glassBackground: '#ffffff',
  glassBorder: 'rgba(255,255,255,0.14)',
  inactive: '#8e98aa',
  active: '#4ade80',
  activeBackground: 'rgba(22,163,74,0.15)',
  writeButton: '#1A1A1A',
  writeBorder: '#0b0d11',
  writeLabel: '#86efac',
  writeShadow: 'rgba(22,163,74,0.48)',
  shadow: '#4f5130',
  unread: '#ef4444',
  unreadBorder: '#12161e',
  white: '#ffffff',
} as const;

function withAlpha(hex: string, alpha: number) {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return hex;
  const value = match[1];
  const red = Number.parseInt(value.slice(0, 2), 16);
  const green = Number.parseInt(value.slice(2, 4), 16);
  const blue = Number.parseInt(value.slice(4, 6), 16);
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

export function getBottomNavigationColors(theme: ThemeTokens) {
  return {
    ...BOTTOM_NAV_COLORS,
    glassBackground: theme.light.card,
    glassBorder: theme.light.border,
    active: theme.home.heart,
    activeBackground: withAlpha(theme.home.heart, 0.16),
    writeButton: theme.light.primary,
    writeBorder: theme.light.border,
    writeLabel: theme.home.heart,
    writeShadow: withAlpha(theme.home.heart, 0.42),
    inactive: theme.home.muted,
    shadow: theme.light.background,
    unreadBorder: theme.light.card,
    white: theme.light.primaryForeground,
  };
}

/**
 * Shared web/native dock geometry. Keep values synchronized with the
 * --bottom-dock-* declarations in afilli-web/src/index.css.
 */
export const BOTTOM_NAV_DIMENSIONS = {
  sideInset: 36,
  maxWidth: 344,
  wideBreakpoint: 681,
  wideMaxWidth: 980,
  barHeight: 54,
  bottomOffset: 12,
  paddingHorizontal: 8,
  itemHeight: 42,
  itemMinHeight: 46,
  itemGap: 2,
  itemMarginHorizontal: 1,
  itemPaddingHorizontal: 1,
  itemRadius: 999,
  barTopRadius: 24,
  iconSize: 17,
  writeIconSize: 18,
  writeButtonSize: 40,
  writeButtonBorderWidth: 2,
  writeButtonOffsetY: -7,
  writeLabelOffsetY: -7,
  activePositionOffsetY: -1,
  labelFontSize: 9,
  writeLabelFontSize: 8.5,
  labelLineHeight: 10.35,
  writeLabelLineHeight: 9.775,
  unreadBadgeSize: 14,
  unreadBadgeTop: -3,
  unreadBadgeRight: -8,
  unreadBadgePaddingHorizontal: 3,
  unreadBadgeFontSize: 8,
} as const;

const LABELS: Record<MainNavigationTab, { standard: string; enlarged: string }> = {
  home: { standard: 'Ana Sayfa', enlarged: 'Ana\nSayfa' },
  library: { standard: 'Kitaplarım', enlarged: 'Kitap-\nlarım' },
  write: { standard: 'Kitap Yaz', enlarged: 'Kitap\nYaz' },
  messages: { standard: 'Mesajlar', enlarged: 'Mesaj\nlar' },
  profile: { standard: 'Profilim', enlarged: 'Profi\nlim' },
};

const ENLARGED_TEXT_THRESHOLD = 1.15;
const NARROW_NAVIGATION_WIDTH = 360;

export function getBottomNavigationLabel(tab: MainNavigationTab, fontScale: number, width = Infinity): string {
  return LABELS[tab][fontScale >= ENLARGED_TEXT_THRESHOLD || width <= NARROW_NAVIGATION_WIDTH ? 'enlarged' : 'standard'];
}

export function getBottomNavigationLayout(width: number, fontScale: number, bottomInset: number) {
  const barWidth = Math.min(
    Math.max(0, width - BOTTOM_NAV_DIMENSIONS.sideInset),
    width >= BOTTOM_NAV_DIMENSIONS.wideBreakpoint
      ? BOTTOM_NAV_DIMENSIONS.wideMaxWidth
      : BOTTOM_NAV_DIMENSIONS.maxWidth,
  );
  const wrapLabels = fontScale >= ENLARGED_TEXT_THRESHOLD || width <= NARROW_NAVIGATION_WIDTH;
  const labelLineCount = wrapLabels ? 2 : 1;
  const minTextLineHeight = BOTTOM_NAV_DIMENSIONS.labelLineHeight * Math.max(1, fontScale);
  const labelHeight = minTextLineHeight * labelLineCount;
  const regularItemHeight = 19 + BOTTOM_NAV_DIMENSIONS.itemGap + labelHeight + 4;
  const raisedItemHeight = BOTTOM_NAV_DIMENSIONS.writeButtonSize + labelHeight + BOTTOM_NAV_DIMENSIONS.writeLabelOffsetY;
  const itemHeight = Math.max(BOTTOM_NAV_DIMENSIONS.itemMinHeight, regularItemHeight, raisedItemHeight);
  return {
    barWidth,
    itemWidth: Math.max(0, (barWidth - BOTTOM_NAV_DIMENSIONS.paddingHorizontal * 2) / 5),
    itemHeight,
    labelLineHeight: minTextLineHeight,
    writeLabelLineHeight: BOTTOM_NAV_DIMENSIONS.writeLabelLineHeight * Math.max(1, fontScale),
    barHeight: Math.ceil(Math.max(BOTTOM_NAV_DIMENSIONS.barHeight, itemHeight)),
    wrapLabels,
    bottomPadding: bottomInset,
  };
}

const EXACT_PATHS: Record<string, MainNavigationTab> = {
  '/': 'home',
  '/library': 'library',
  '/write': 'write',
  '/messages': 'messages',
  '/messages-inbox': 'messages',
  '/profile': 'profile',
  '/bultenler': 'home',
  '/dergi': 'home',
};

const CHILD_PATHS: Array<{ pattern: RegExp; tab: MainNavigationTab }> = [
  { pattern: /^\/book\/[^/]+$/, tab: 'home' },
  { pattern: /^\/read\/[^/]+$/, tab: 'home' },
  { pattern: /^\/article\/[^/]+$/, tab: 'home' },
  { pattern: /^\/bulletin\/[^/]+$/, tab: 'home' },
  { pattern: /^\/magazine\/[^/]+$/, tab: 'home' },
  { pattern: /^\/magazine\/comments\/[^/]+$/, tab: 'home' },
  { pattern: /^\/authored-book\/[^/]+$/, tab: 'library' },
  { pattern: /^\/profile-edit$/, tab: 'profile' },
  { pattern: /^\/profile-settings$/, tab: 'profile' },
  { pattern: /^\/people\/[^/]+$/, tab: 'profile' },
];

/**
 * Returns the owning top-level section for routes that are unambiguously part
 * of one tab. Cross-section pages such as search remain unselected; messages
 * have their own dedicated destination.
 */
export function getBottomNavigationTab(pathname: string): MainNavigationTab | null {
  const path = pathname.split(/[?#]/, 1)[0].replace(/\/+$/, '') || '/';
  const exact = EXACT_PATHS[path];
  if (exact) return exact;
  return CHILD_PATHS.find((route) => route.pattern.test(path))?.tab ?? null;
}
