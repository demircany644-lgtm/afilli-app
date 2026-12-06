import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  getBottomNavigationLabel,
  getBottomNavigationLayout,
} from '../lib/bottom-navigation.ts';

test('the bottom bar fits the supported 320–390 px widths at normal and enlarged text scales', () => {
  for (const width of [320, 350, 390]) {
    for (const fontScale of [1, 1.2, 1.5, 1.75, 2]) {
      const layout = getBottomNavigationLayout(width, fontScale, 24);
      const itemContentHeight = 29 + 4 + (15 * fontScale * (layout.wrapLabels ? 2 : 1)) + 16;
      const raisedButtonContentHeight = 48 + 10 + (15 * fontScale * (layout.wrapLabels ? 2 : 1)) + 4;

      assert.ok(layout.itemWidth > 0, `positive item width at ${width}px`);
      assert.equal(layout.itemWidth, (width - 20) / 5);
      assert.equal(layout.bottomPadding, 24, 'the Android safe-area inset is retained');
      assert.equal(layout.wrapLabels, fontScale >= 1.15);
      assert.ok(layout.barHeight >= itemContentHeight, `label and icon fit at scale ${fontScale}`);
      if (layout.wrapLabels) {
        assert.ok(layout.barHeight >= raisedButtonContentHeight, `the raised button does not overlap its label at scale ${fontScale}`);
      }
    }
  }
});

test('enlarged labels split into at most two short, readable lines without changing accessible names', () => {
  const labels = {
    home: 'Anasayfa',
    library: 'Kitaplarım',
    write: 'Kitap Yaz',
    saved: 'Bildirimler',
    profile: 'Profil',
  };

  for (const [tab, expectedAccessibleLabel] of Object.entries(labels)) {
    const visibleLines = getBottomNavigationLabel(tab, 2).split('\n');
    assert.ok(visibleLines.length <= 2, `${tab} uses no more than two lines`);
    assert.ok(visibleLines.every((line) => line.length <= 6), `${tab} lines fit a narrow item`);
    assert.equal(getBottomNavigationLabel(tab, 1), expectedAccessibleLabel);
  }
});

test('the visual layout keeps the raised center button and system safe-area spacing', () => {
  const source = readFileSync(new URL('../components/BottomNavigation.tsx', import.meta.url), 'utf8');
  assert.match(source, /useWindowDimensions\(\)/);
  assert.match(source, /height: layout\.barHeight/);
  assert.match(source, /paddingBottom: layout\.bottomPadding/);
  assert.match(source, /paddingTop: 34/);
  assert.match(source, /top: -32/);
  assert.match(source, /numberOfLines=\{layout\.wrapLabels \? 2 : 1\}/);
  assert.match(source, /accessibilityLabel=\{item\.label/);
  assert.match(source, /allowFontScaling/);
});
