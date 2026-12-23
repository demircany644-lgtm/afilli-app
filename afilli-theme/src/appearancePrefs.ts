import { getThemeTokens, themeColorsFromTokens } from './themePalettes.ts';
import type { AppearancePrefs, ColorThemeId, ThemeColorSet, ThemeId, ThemeMode } from './types.ts';

export type { AppearancePrefs, ColorThemeId, EffectThemeId, ThemeColorSet, ThemeId, ThemeMode } from './types.ts';
export const COLOR_THEMES: readonly { id: ColorThemeId; label: string; swatch: string; dark: boolean }[] = [
  { id: 'matSiyah', label: 'Mat Siyah', swatch: '#1A1A1A', dark: true },
  { id: 'koyuLila', label: 'Koyu Lila', swatch: '#6A4C93', dark: true },
  { id: 'acikBordo', label: 'Açık Bordo', swatch: '#8E3B46', dark: true },
  { id: 'natural', label: 'Natural', swatch: '#C9A27E', dark: false },
  { id: 'kirikBeyaz', label: 'Kırık Beyaz', swatch: '#F5F0E6', dark: false },
];
export const THEME_IDS: readonly ThemeId[] = ['classic', 'lava', ...COLOR_THEMES.map(theme => theme.id)];
export const MAX_VOLUME = 0.15;
export const APPEARANCE_KEY = 'afilli.appearance.v1';
export const DEFAULT_THEME_MODE: ThemeMode = 'light';
export const DEFAULT_PREFS: AppearancePrefs = {
  theme: 'classic', mode: DEFAULT_THEME_MODE, colors: themeColorsFromTokens(getThemeTokens('classic', DEFAULT_THEME_MODE)),
  sound: true, volume: 0.12,
};

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && (THEME_IDS as readonly string[]).includes(value);
}
export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark';
}
export function isDarkTheme(id: ThemeId): boolean {
  return getThemeTokens(id).isDark;
}
export function defaultModeForTheme(id: ThemeId): ThemeMode {
  return getThemeTokens(id).isDark ? 'dark' : 'light';
}
export function clampVolume(value: unknown, fallback = DEFAULT_PREFS.volume): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(MAX_VOLUME, Math.round(n * 100) / 100));
}
const COLOR_FIELDS: (keyof ThemeColorSet)[] = [
  'primary', 'secondary', 'background', 'surface', 'card', 'text', 'muted', 'border', 'success', 'tabActive', 'tabInactive',
];
export function normalizeThemeColors(input: unknown, fallback: ThemeColorSet): ThemeColorSet {
  if (!input || typeof input !== 'object') return { ...fallback };
  const values = input as Record<string, unknown>;
  const result = { ...fallback };
  for (const key of COLOR_FIELDS) {
    const value = values[key];
    if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)) result[key] = value.toUpperCase();
  }
  return result;
}

export function normalizePrefs(input: unknown): AppearancePrefs {
  if (!input || typeof input !== 'object') return { ...DEFAULT_PREFS, colors: { ...DEFAULT_PREFS.colors } };
  const values = input as Record<string, unknown>;
  const theme = isThemeId(values.theme) ? values.theme : 'classic';
  const mode = isThemeMode(values.mode) ? values.mode : defaultModeForTheme(theme);
  const colors = themeColorsFromTokens(getThemeTokens(theme, mode));
  return {
    theme, mode, colors: normalizeThemeColors(values.colors, colors),
    sound: typeof values.sound === 'boolean' ? values.sound : DEFAULT_PREFS.sound,
    volume: clampVolume(values.volume),
  };
}
export function parsePrefs(raw: string | null | undefined): AppearancePrefs {
  if (!raw) return normalizePrefs(null);
  try { return normalizePrefs(JSON.parse(raw)); } catch { return normalizePrefs(null); }
}
export function serializePrefs(prefs: AppearancePrefs): string {
  return JSON.stringify(normalizePrefs(prefs));
}

/** Serializes persistence while retaining only the newest pending value. */
export function createLatestWriter<T>(write: (value: T) => Promise<void>, onResult: (error: unknown | null) => void) {
  let busy = false;
  let pending: { value: T } | null = null;
  const pump = async () => {
    if (busy) return;
    busy = true;
    while (pending) {
      const { value } = pending;
      pending = null;
      try { await write(value); if (!pending) onResult(null); }
      catch (error) { if (!pending) onResult(error); }
    }
    busy = false;
  };
  return { save(value: T) { pending = { value }; return pump(); } };
}
