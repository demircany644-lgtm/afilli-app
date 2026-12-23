import type { ThemeColorSet, ThemeId, ThemeMode } from './types.ts';

export type LightTokens = {
  text: string; tint: string; background: string; foreground: string; card: string; cardForeground: string;
  primary: string; primaryForeground: string; secondary: string; secondaryForeground: string;
  muted: string; mutedForeground: string; accent: string; accentForeground: string;
  destructive: string; destructiveForeground: string; writerChatLabel: string;
  border: string; input: string; gold: string; goldSoft: string; brown: string; paper: string; success: string;
};
export type HomeTokens = {
  bg: string; card: string; ink: string; muted: string; border: string; link: string; disc: string; discRing: string;
  navIcon: string; navBar: string; heart: string; badge: string; badgeText: string;
};
export type MagazineTokens = {
  background: string; card: string; text: string; gold: string; muted: string; input: string; border: string;
  danger: string; white: string; onAccent: string;
};
export type SocialTokens = {
  igYellow: string; igOrange: string; igPink: string; igPurple: string; igBlue: string; fbBlue: string; xBlack: string;
  onBrand: string; online: string; offline: string; typing: string;
  foilLight: string; foilMid: string; foilDeep: string; vein: string; ink: string;
  bubbleMine: string; bubbleMineText: string; scrim: string;
};
export type ThemeTokens = {
  id: ThemeId; mode: ThemeMode; isDark: boolean;
  light: LightTokens; home: HomeTokens; magazine: MagazineTokens; social: SocialTokens;
};

const BRAND = {
  igYellow: '#FEDA75', igOrange: '#F58529', igPink: '#DD2A7B', igPurple: '#8134AF', igBlue: '#515BD4',
  fbBlue: '#1877F2', xBlack: '#0F1419', onBrand: '#FFFFFF', online: '#3F9A5B', offline: '#9C9187', typing: '#E07A1F',
};
type Seed = {
  isDark: boolean; bg: string; card: string; input: string; border: string; text: string; muted: string;
  gold: string; goldSoft: string; danger: string; foil: [string, string, string]; onAccent: string;
  bubble: string; bubbleText: string; scrim: string; navBar: string; link: string;
};

function build(id: ThemeId, mode: ThemeMode, s: Seed): ThemeTokens {
  return {
    id, mode, isDark: mode === 'dark',
    light: {
      text: s.text, tint: s.gold, background: s.bg, foreground: s.text, card: s.card, cardForeground: s.text,
      primary: s.gold, primaryForeground: s.onAccent, secondary: s.input, secondaryForeground: s.text,
      muted: s.input, mutedForeground: s.muted, accent: s.goldSoft, accentForeground: s.text,
      destructive: s.danger, destructiveForeground: s.isDark ? '#1A1210' : '#FFF8EE', writerChatLabel: '#1877F2',
      border: s.border, input: s.border, gold: s.gold, goldSoft: s.goldSoft, brown: s.text, paper: s.card, success: '#22C55E',
    },
    home: {
      bg: s.bg, card: s.card, ink: s.text, muted: s.muted, border: s.border, link: s.link,
      disc: '#141210', discRing: s.foil[1], navIcon: s.text, navBar: s.navBar, heart: s.gold,
      badge: '#B3412E', badgeText: '#FFF8EE',
    },
    magazine: {
      background: s.bg, card: s.card, text: s.text, gold: s.gold, muted: s.muted, input: s.input, border: s.border,
      danger: s.danger, white: '#FFFFFF', onAccent: s.onAccent,
    },
    social: {
      ...BRAND, foilLight: s.foil[0], foilMid: s.foil[1], foilDeep: s.foil[2], vein: s.foil[1], ink: s.text,
      bubbleMine: s.bubble, bubbleMineText: s.bubbleText, scrim: s.scrim,
    },
  };
}

const CLASSIC: Seed = {
  isDark: false, bg: '#FFF8E7', card: '#FFFDF6', input: '#F1E6D2', border: '#D9C3A0', text: '#2B211B', muted: '#7A6350',
  gold: '#B8893A', goldSoft: '#E9CF8E', danger: '#A6392D', foil: ['#F3DE9F', '#C9A24B', '#B08B40'], onAccent: '#2B211B',
  bubble: '#4A2E1C', bubbleText: '#FFF8EC', scrim: 'rgba(62,42,26,0.42)', navBar: 'rgba(255,251,240,0.94)', link: '#876020',
};
const SEEDS: Record<ThemeId, Seed> = {
  classic: CLASSIC,
  lava: CLASSIC,
  matSiyah: {
    isDark: true, bg: '#1A1A1A', card: '#252321', input: '#302D2A', border: '#4A433B', text: '#F4ECDF', muted: '#B9AD9C',
    gold: '#D9B66A', goldSoft: '#6E5A33', danger: '#EC8A7D', foil: ['#F3DE9F', '#D4AF5F', '#A7803A'], onAccent: '#1A1A1A',
    bubble: '#D4AF5F', bubbleText: '#1A1A1A', scrim: 'rgba(0,0,0,0.55)', navBar: 'rgba(37,35,33,0.96)', link: '#D9B66A',
  },
  koyuLila: {
    isDark: true, bg: '#6A4C93', card: '#5A3F80', input: '#4E366F', border: '#9479BA', text: '#FBF6EE', muted: '#E6DBF3',
    gold: '#F2D28C', goldSoft: '#8C6FB4', danger: '#FFC2B8', foil: ['#FBF1DA', '#F0D394', '#D2AD62'], onAccent: '#2E1F45',
    bubble: '#F0D394', bubbleText: '#2E1F45', scrim: 'rgba(30,18,48,0.55)', navBar: 'rgba(90,63,128,0.96)', link: '#F2D28C',
  },
  acikBordo: {
    isDark: true, bg: '#8E3B46', card: '#7A313B', input: '#6B2A33', border: '#B66B75', text: '#FFF5EC', muted: '#F4D6D1',
    gold: '#F4D18E', goldSoft: '#A9545F', danger: '#FFD0C4', foil: ['#FCEFE2', '#F1CFA5', '#D3A56E'], onAccent: '#3E141B',
    bubble: '#F1CFA5', bubbleText: '#3E141B', scrim: 'rgba(40,10,15,0.55)', navBar: 'rgba(122,49,59,0.96)', link: '#F4D18E',
  },
  natural: {
    isDark: false, bg: '#C9A27E', card: '#E6CEB2', input: '#D9B995', border: '#8E6A48', text: '#24180F', muted: '#47301F',
    gold: '#5E3E17', goldSoft: '#B48E66', danger: '#7E1D12', foil: ['#7A5634', '#5E3F22', '#432C16'], onAccent: '#FFF3E3',
    bubble: '#4E3420', bubbleText: '#FFF3E3', scrim: 'rgba(36,24,15,0.45)', navBar: 'rgba(230,206,178,0.96)', link: '#4E3010',
  },
  kirikBeyaz: {
    isDark: false, bg: '#F5F0E6', card: '#FCF9F3', input: '#EAE2D3', border: '#D3C5AB', text: '#2E2620', muted: '#6B5F51',
    gold: '#9A7835', goldSoft: '#E4D3AC', danger: '#A6392D', foil: ['#EFE0BA', '#C9A962', '#987737'], onAccent: '#080603',
    bubble: '#3B302A', bubbleText: '#F5F0E6', scrim: 'rgba(46,38,32,0.42)', navBar: 'rgba(252,249,243,0.95)', link: '#806027',
  },
};

function hexToHsl(hex: string): [number, number, number] {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return [0, 0, 0.5];
  const value = match[1];
  const r = Number.parseInt(value.slice(0, 2), 16) / 255;
  const g = Number.parseInt(value.slice(2, 4), 16) / 255;
  const b = Number.parseInt(value.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
  let h = 0;
  if (delta) {
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
  }
  h = (h * 60 + 360) % 360;
  const l = (max + min) / 2;
  const s = delta ? delta / (1 - Math.abs(2 * l - 1)) : 0;
  return [h, s, l];
}

function foregroundFor(hex: string): string {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return '#17120F';
  const rgb = match[1].match(/../g)!.map(channel => Number.parseInt(channel, 16) / 255)
    .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  const luminance = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  const darkRatio = (luminance + 0.05) / (0.005 + 0.05);
  const lightRatio = 1.05 / (luminance + 0.05);
  return darkRatio >= lightRatio ? '#17120F' : '#FFF8EC';
}

function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs((h / 60) % 2 - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
    : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return `#${[r, g, b].map(v => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('')}`;
}

function makeModeSeed(base: Seed, mode: ThemeMode): Seed {
  if (base.isDark === (mode === 'dark')) return base;
  const [hue, saturation] = hexToHsl(base.bg);
  const sat = Math.max(0.12, Math.min(0.72, saturation));
  if (mode === 'dark') {
    const bg = hslToHex(hue, sat * 0.62, 0.095);
    const card = hslToHex(hue, sat * 0.58, 0.15);
    return {
      ...base, isDark: true, bg, card, input: hslToHex(hue, sat * 0.5, 0.21),
      border: hslToHex(hue, sat * 0.36, 0.34), text: '#F8F4EC', muted: '#C7BCAE',
      onAccent: foregroundFor(base.gold), bubble: base.gold, bubbleText: foregroundFor(base.gold),
      scrim: 'rgba(0,0,0,0.56)', navBar: card,
    };
  }
  const bg = hslToHex(hue, sat * 0.16, 0.965);
  const card = hslToHex(hue, sat * 0.11, 0.99);
  return {
    ...base, isDark: false, bg, card, input: hslToHex(hue, sat * 0.15, 0.92),
    border: hslToHex(hue, sat * 0.25, 0.76), text: '#241B17', muted: '#675B50',
    onAccent: foregroundFor(base.gold), bubble: '#44342A', bubbleText: '#FFF8EC',
    scrim: 'rgba(36,27,23,0.42)', navBar: card,
  };
}

const CACHE = new Map<string, ThemeTokens>();
export function getThemeTokens(id: ThemeId, mode: ThemeMode = SEEDS[id]?.isDark ? 'dark' : 'light'): ThemeTokens {
  const safeId: ThemeId = Object.prototype.hasOwnProperty.call(SEEDS, id) ? id : 'classic';
  const key = `${safeId}:${mode}`;
  let tokens = CACHE.get(key);
  if (!tokens) {
    tokens = build(safeId, mode, makeModeSeed(SEEDS[safeId], mode));
    CACHE.set(key, tokens);
  }
  return tokens;
}

export function themeColorsFromTokens(tokens: ThemeTokens): ThemeColorSet {
  return {
    primary: tokens.light.primary,
    secondary: tokens.light.secondary,
    background: tokens.magazine.background,
    surface: tokens.light.input,
    card: tokens.magazine.card,
    text: tokens.magazine.text,
    muted: tokens.magazine.muted,
    border: tokens.magazine.border,
    success: tokens.light.success,
    tabActive: tokens.home.heart,
    tabInactive: tokens.home.muted,
  };
}

export function applyThemeColors(tokens: ThemeTokens, colors: ThemeColorSet): ThemeTokens {
  return {
    ...tokens,
    light: {
      ...tokens.light, text: colors.text, foreground: colors.text, cardForeground: colors.text,
      tint: colors.primary, primary: colors.primary, primaryForeground: foregroundFor(colors.primary),
      secondary: colors.secondary, secondaryForeground: foregroundFor(colors.secondary),
      muted: colors.surface, mutedForeground: colors.muted, accent: colors.primary, accentForeground: foregroundFor(colors.primary),
      border: colors.border, input: colors.surface, gold: colors.primary, success: colors.success,
      paper: colors.card, background: colors.background, card: colors.card,
    },
    home: {
      ...tokens.home, bg: colors.background, card: colors.card, ink: colors.text, muted: colors.tabInactive,
      border: colors.border, link: colors.primary, navIcon: colors.tabInactive, navBar: colors.card, heart: colors.tabActive,
    },
    magazine: {
      ...tokens.magazine, background: colors.background, card: colors.card, text: colors.text,
      gold: colors.primary, muted: colors.muted, input: colors.surface, border: colors.border,
      onAccent: foregroundFor(colors.primary),
    },
    social: {
      ...tokens.social, ink: colors.text, bubbleMine: colors.secondary, bubbleMineText: foregroundFor(colors.secondary),
    },
  };
}

export function themeColorsToCssHsl(colors: ThemeColorSet): Record<string, string> {
  return Object.fromEntries(Object.entries(colors).map(([key, color]) => {
    const [h, s, l] = hexToHsl(color);
    return [key, `${h.toFixed(1)} ${Math.round(s * 1000) / 10}% ${Math.round(l * 1000) / 10}%`];
  }));
}
