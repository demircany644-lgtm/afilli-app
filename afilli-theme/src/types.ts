export type EffectThemeId = 'classic' | 'lava';
export type ColorThemeId = 'matSiyah' | 'koyuLila' | 'acikBordo' | 'natural' | 'kirikBeyaz';
export type ThemeId = EffectThemeId | ColorThemeId;
export type ThemeMode = 'light' | 'dark';

export type ThemeColorSet = {
  primary: string;
  secondary: string;
  background: string;
  surface: string;
  card: string;
  text: string;
  muted: string;
  border: string;
  success: string;
  tabActive: string;
  tabInactive: string;
};

export type AccountThemeSettings = {
  themeId: ThemeId;
  mode: ThemeMode;
  colors: ThemeColorSet;
  version: number;
  updatedAt: string;
};

export type AppearancePrefs = {
  theme: ThemeId;
  mode: ThemeMode;
  colors: ThemeColorSet;
  sound: boolean;
  volume: number;
};

export type ThemeAvailableItem = {
  id: ThemeId;
  label: string;
  swatch: string;
  defaultMode: ThemeMode;
};
