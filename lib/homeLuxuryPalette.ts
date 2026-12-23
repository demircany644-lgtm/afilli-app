import type { ThemeTokens } from './themePalettes';

export const HOME_LUXURY = {
  background: '#210009',
  backgroundDeep: '#120006',
  wine: '#4B0014',
  wineRaised: '#65001C',
  wineGlow: '#9B1238',
  card: '#30000D',
  pill: '#430011',
  pillText: '#FFF4E2',
  cream: '#FFF4E2',
  creamMuted: '#E6CBB5',
  gold: '#D9A64E',
  goldLight: '#FFE5A0',
  goldDark: '#8B5521',
  goldGlow: 'rgba(255, 196, 93, 0.52)',
  nav: 'rgba(42, 0, 12, 0.97)',
  shadow: '#080003',
} as const;

export type HomePalette = {
  background: string;
  backgroundDeep: string;
  wine: string;
  wineRaised: string;
  wineGlow: string;
  card: string;
  pill: string;
  pillText: string;
  cream: string;
  creamMuted: string;
  gold: string;
  goldLight: string;
  goldDark: string;
  goldGlow: string;
  nav: string;
  shadow: string;
};

function withAlpha(hex: string, alpha: number) {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return hex;
  const value = match[1];
  const red = Number.parseInt(value.slice(0, 2), 16);
  const green = Number.parseInt(value.slice(2, 4), 16);
  const blue = Number.parseInt(value.slice(4, 6), 16);
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

/** The five selectable color palettes also drive home-page chrome. Keep the
 * classic/lava home look unchanged; the separate color choices are opt-in. */
export function getHomePalette(theme: ThemeTokens): HomePalette {
  const legacyClassicSurface = theme.mode === 'light'
    && theme.home.bg === '#FFF8E7'
    && theme.light.primary === '#B8893A';
  if ((theme.id === 'classic' || theme.id === 'lava') && legacyClassicSurface) return HOME_LUXURY;
  const { home, light, magazine } = theme;
  return {
    background: home.bg,
    backgroundDeep: home.bg,
    wine: home.card,
    wineRaised: light.accent,
    wineGlow: magazine.gold,
    card: home.card,
    pill: light.primary,
    pillText: light.primaryForeground,
    cream: home.ink,
    creamMuted: home.muted,
    gold: home.link,
    goldLight: home.link,
    goldDark: home.border,
    goldGlow: withAlpha(home.link, 0.35),
    nav: home.navBar,
    shadow: home.bg,
  };
}
