import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { contrastRatio, readableForeground } from '../lib/community-chat-contrast.ts';
import { getThemeTokens } from '../lib/themePalettes.ts';
import { THEME_IDS } from '../lib/appearancePrefs.ts';

const source = readFileSync(new URL('../components/writer/BookEntities.tsx', import.meta.url), 'utf8');

test('character and location save text stays readable on every theme color', () => {
  for (const themeId of THEME_IDS) {
    const { light } = getThemeTokens(themeId);
    for (const [background, preferred, label] of [
      [light.primary, light.primaryForeground, 'enabled'],
      [light.secondary, light.secondaryForeground, 'disabled'],
    ]) {
      const foreground = readableForeground(preferred, background, light.foreground);
      assert.ok(contrastRatio(foreground, background) >= 4.5, `${themeId}: ${label} label has AA contrast`);
    }
  }

  assert.match(source, /const saveBackground = hasName \? theme\.light\.primary : theme\.light\.secondary/);
  assert.match(source, /const saveForeground = readableForeground\(/);
  assert.match(source, /color=\{saveForeground\}/);
  assert.match(source, /style=\{\[s\.saveText, \{ color: saveForeground \}\]\}/);
  assert.match(source, /accessibilityState=\{\{ disabled: !hasName \}\}/);
  assert.doesNotMatch(source, /saveText: \{[^}]*color:\s*W\.paper/);
});
