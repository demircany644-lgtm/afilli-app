import { defaultModeForTheme, isThemeId, isThemeMode, normalizeThemeColors } from './appearancePrefs.ts';
import { applyThemeColors, getThemeTokens, themeColorsFromTokens } from './themePalettes.ts';
import type { AccountThemeSettings, ThemeAvailableItem, ThemeColorSet, ThemeId, ThemeMode } from './types.ts';

export const THEME_CATALOG: readonly ThemeAvailableItem[] = [
  { id: 'classic', label: 'Klasik Krem', swatch: '#FFF8E7', defaultMode: 'light' },
  { id: 'lava', label: 'Alev / Lav - 3D Canlı', swatch: '#210009', defaultMode: 'light' },
  { id: 'matSiyah', label: 'Mat Siyah', swatch: '#1A1A1A', defaultMode: 'dark' },
  { id: 'koyuLila', label: 'Koyu Lila', swatch: '#6A4C93', defaultMode: 'dark' },
  { id: 'acikBordo', label: 'Açık Bordo', swatch: '#8E3B46', defaultMode: 'dark' },
  { id: 'natural', label: 'Natural', swatch: '#C9A27E', defaultMode: 'light' },
  { id: 'kirikBeyaz', label: 'Kırık Beyaz', swatch: '#F5F0E6', defaultMode: 'light' },
];

export function makeThemeSettings(
  themeId: ThemeId,
  mode: ThemeMode = defaultModeForTheme(themeId),
  version = 0,
  updatedAt = new Date(0).toISOString(),
  colors?: Partial<ThemeColorSet>,
): AccountThemeSettings {
  const defaults = themeColorsFromTokens(getThemeTokens(themeId, mode));
  return { themeId, mode, colors: normalizeThemeColors(colors, defaults), version, updatedAt };
}

export function normalizeThemeSettings(input: unknown): AccountThemeSettings {
  if (!input || typeof input !== 'object') return makeThemeSettings('classic');
  const value = input as Record<string, unknown>;
  const themeId = isThemeId(value.themeId) ? value.themeId : 'classic';
  const mode = isThemeMode(value.mode) ? value.mode : defaultModeForTheme(themeId);
  const version = Number.isSafeInteger(value.version) && Number(value.version) >= 0 ? Number(value.version) : 0;
  const updatedAt = typeof value.updatedAt === 'string' && Number.isFinite(Date.parse(value.updatedAt))
    ? new Date(value.updatedAt).toISOString()
    : new Date(0).toISOString();
  return makeThemeSettings(themeId, mode, version, updatedAt,
    value.colors && typeof value.colors === 'object' ? value.colors as Partial<ThemeColorSet> : undefined);
}

export function resolveThemeTokens(settings: AccountThemeSettings) {
  return applyThemeColors(getThemeTokens(settings.themeId, settings.mode), settings.colors);
}

export function isThemeHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}
