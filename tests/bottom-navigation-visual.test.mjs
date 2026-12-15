import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  getBottomNavigationLabel,
  getBottomNavigationLayout,
} from '../lib/bottom-navigation.ts';

test('the bottom bar fits the supported 320–390 px widths at normal and enlarged text scales', () => {
  for (const width of [320, 350, 360, 375, 390, 430, 600, 768, 1024, 1280]) {
    for (const fontScale of [1, 1.2, 1.5, 1.75, 2]) {
      const layout = getBottomNavigationLayout(width, fontScale, 24);
      const labelHeight = 15 * fontScale * (layout.wrapLabels ? 2 : 1);
      const itemContentHeight = 27 + 3 + labelHeight + 8;
      const raisedButtonContentHeight = 48 + labelHeight;
      assert.ok(layout.itemWidth > 0, `positive item width at ${width}px`);
      assert.equal(layout.itemWidth, (width - 20) / 5);
      assert.equal(layout.bottomPadding, 24, 'the Android safe-area inset is retained');
      assert.equal(layout.wrapLabels, fontScale >= 1.15 || width <= 360);
      assert.ok(layout.barHeight >= itemContentHeight, `label and icon fit at scale ${fontScale}`);
      if (layout.wrapLabels) {
        assert.ok(layout.barHeight >= raisedButtonContentHeight, `the raised button does not overlap its label at scale ${fontScale}`);
      }
    }
  }
});

test('narrow phones wrap navigation labels before the controls lose readable tap space', () => {
  for (const width of [320, 350, 360]) {
    for (const tab of ['home', 'library', 'write', 'messages', 'profile']) {
      const label = getBottomNavigationLabel(tab, 1, width);
      assert.ok(label.split('\n').every((line) => line.length <= 6), `${tab} stays compact at ${width}px`);
      if (!['profile', 'messages'].includes(tab)) assert.ok(label.includes('\n'), `${tab} wraps at ${width}px`);
    }
  }

  assert.equal(getBottomNavigationLabel('messages', 1, 390), 'Mesaj');
});

test('enlarged labels split into at most two short, readable lines without changing accessible names', () => {
  const labels = {
    home: 'Anasayfa',
    library: 'Kitaplarım',
    write: 'Kitap Yaz',
    messages: 'Mesaj',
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
  assert.match(source, /paddingTop: 22/);
  assert.match(source, /top: -21/);
  assert.match(source, /numberOfLines=\{layout\.wrapLabels \? 2 : 1\}/);
  assert.match(source, /accessibilityLabel=\{item\.label/);
  assert.match(source, /allowFontScaling/);
  assert.match(source, /maxWidth:\s*TABLET_CONTENT_MAX_WIDTH/);
  assert.match(source, /path: '\/messages', label: 'Mesaj'/);
  assert.match(source, /item\.tab === 'messages' && hasUnreadMessages/);
});
