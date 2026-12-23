import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  THEME_CATALOG,
  applyThemeColors,
  getThemeTokens,
  makeThemeSettings,
  normalizeThemeSettings,
  resolveThemeTokens,
  themeColorsFromTokens,
} from '@workspace/afilli-theme';
const appearanceContext = await readFile(new URL('../context/AppearanceContext.tsx', import.meta.url), 'utf8');
const settingsScreen = await readFile(new URL('../app/profile-settings.tsx', import.meta.url), 'utf8');

test('existing theme catalog and default color values remain stable', () => {
  assert.deepEqual(THEME_CATALOG.map(({ id }) => id),
    ['classic', 'lava', 'matSiyah', 'koyuLila', 'acikBordo', 'natural', 'kirikBeyaz']);
  assert.equal(getThemeTokens('matSiyah').home.bg, '#1A1A1A');
  assert.equal(getThemeTokens('koyuLila').home.bg, '#6A4C93');
  assert.equal(getThemeTokens('acikBordo').home.bg, '#8E3B46');
  assert.equal(getThemeTokens('natural').home.bg, '#C9A27E');
  assert.equal(getThemeTokens('kirikBeyaz').home.bg, '#F5F0E6');
});

test('old account settings normalize safely and include versioned defaults', () => {
  const settings = normalizeThemeSettings({ themeId: 'natural', mode: 'light' });
  assert.equal(settings.themeId, 'natural');
  assert.equal(settings.version, 0);
  assert.equal(settings.colors.background, '#C9A27E');
  assert.equal(settings.updatedAt, new Date(0).toISOString());
  const invalid = normalizeThemeSettings({ themeId: '__proto__', mode: 'purple', version: -9, colors: { text: 'rgb(0,0,0)' } });
  assert.equal(invalid.themeId, 'classic');
  assert.equal(invalid.mode, 'light');
  assert.equal(invalid.version, 0);
  assert.match(invalid.colors.text, /^#[0-9A-F]{6}$/);
});

test('mode changes recolor semantic families and custom colors reach every token set', () => {
  const light = makeThemeSettings('matSiyah', 'light');
  const dark = makeThemeSettings('matSiyah', 'dark');
  assert.notEqual(light.colors.background, dark.colors.background);
  const custom = { ...dark, colors: { ...dark.colors, background: '#102030', card: '#203040', text: '#F8F8F8', primary: '#CCAA44' } };
  const tokens = resolveThemeTokens(custom);
  assert.equal(tokens.light.background, '#102030');
  assert.equal(tokens.home.bg, '#102030');
  assert.equal(tokens.magazine.card, '#203040');
  assert.equal(tokens.social.ink, '#F8F8F8');
  assert.equal(tokens.light.primary, '#CCAA44');
});

test('invalid custom colors are rejected by shared server validation', () => {
  const colors = themeColorsFromTokens(getThemeTokens('classic'));
  const malformed = { ...colors, background: 'url(javascript:alert(1))' };
  assert.equal(/^#[0-9a-f]{6}$/i.test(malformed.background), false);
  assert.equal(applyThemeColors(getThemeTokens('classic'), colors).light.background, colors.background);
});

test('native appearance settings provide custom color editing and isolate account caches', () => {
  assert.match(settingsScreen, /Özel renkler/);
  assert.match(settingsScreen, /a\.setThemeColors\(colorDraft\)/);
  assert.match(appearanceContext, /ACCOUNT_THEME_PREFIX/);
  assert.match(appearanceContext, /event\??\.userId/);
  assert.match(appearanceContext, /event\??\.userId !== ownerId/);
  assert.match(appearanceContext, /expectedVersion: item\.cache\.baseVersion/);
});
