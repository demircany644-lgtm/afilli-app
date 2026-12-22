export type MainNavigationTab = 'home' | 'library' | 'write' | 'messages' | 'profile';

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
  const wrapLabels = fontScale >= ENLARGED_TEXT_THRESHOLD || width <= NARROW_NAVIGATION_WIDTH;
  const labelLineCount = wrapLabels ? 2 : 1;
  const minTextLineHeight = 12 * Math.max(1, fontScale);
  const labelHeight = minTextLineHeight * labelLineCount;
  const regularItemHeight = 19 + 2 + labelHeight + 4;
  const raisedItemHeight = 40 + labelHeight - 7;
  return {
    itemWidth: Math.max(0, (width - 52) / 5),
    barHeight: Math.ceil(Math.max(54, regularItemHeight, raisedItemHeight)),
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
