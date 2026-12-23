import { useOptionalAppearance } from '@/context/AppearanceContext';
import { applyThemeColors, getThemeTokens, type ThemeTokens } from '@/lib/themePalettes';
import type { ThemeId } from '@/lib/appearancePrefs';

/** Active account theme; cached palette tables are shared, user colors are layered immutably. */
export function useTheme(): ThemeTokens {
  const appearance = useOptionalAppearance();
  const theme = appearance?.theme ?? 'classic';
  const mode = appearance?.mode ?? 'light';
  const tokens = getThemeTokens(theme, mode);
  return appearance?.colors ? applyThemeColors(tokens, appearance.colors) : tokens;
}

/**
 * Per-palette StyleSheet factory. Each theme's sheet is created once and reused,
 * so components re-style on theme change without remounting (drafts stay intact).
 */
export function makeStyles<T>(factory: (t: ThemeTokens) => T): (() => T) & { get: (t: ThemeTokens) => T } {
  const cache = new Map<string, T>();
  const get = (t: ThemeTokens) => {
    const key = `${t.id}:${t.mode}:${JSON.stringify(t.light)}:${JSON.stringify(t.home)}`;
    let v = cache.get(key);
    if (v === undefined) { v = factory(t); cache.set(key, v); }
    return v;
  };
  function useStyles() { return get(useTheme()); }
  return Object.assign(useStyles, { get });
}
