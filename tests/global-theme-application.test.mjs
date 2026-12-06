import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const app = new URL('../app/', import.meta.url);
const [rootLayout, home, bottomNavigation, communityChat, themeHook] = await Promise.all([
  readFile(new URL('_layout.tsx', app), 'utf8'),
  readFile(new URL('(tabs)/index.tsx', app), 'utf8'),
  readFile(new URL('../components/BottomNavigation.tsx', import.meta.url), 'utf8'),
  readFile(new URL('community-chat.tsx', app), 'utf8'),
  readFile(new URL('../hooks/useTheme.ts', import.meta.url), 'utf8'),
]);

test('selected palette drives the home background, cards, pills, text and navigation', () => {
  assert.match(rootLayout, /homeLanding \? getHomePalette\(t\)\.background/);
  assert.match(home, /const palette = getHomePalette\(useTheme\(\)\)/);
  assert.match(home, /<HomeSilkBackdrop palette=\{palette\} \/>/);
  assert.match(home, /makeStyles\(\(theme\) =>/);
  assert.match(home, /borderColor: palette\.gold/);
  assert.match(bottomNavigation, /const homePalette = getHomePalette\(t\)/);
  assert.match(bottomNavigation, /containerBackground = isHomeLanding \? homePalette\.background/);
});

test('community chat uses the same app theme instead of forcing a fixed palette', () => {
  assert.doesNotMatch(communityChat, /CommunityChatTheme/);
  assert.doesNotMatch(themeHook, /CommunityChatThemeContext/);
  assert.match(themeHook, /getThemeTokens\(theme\)/);
});
