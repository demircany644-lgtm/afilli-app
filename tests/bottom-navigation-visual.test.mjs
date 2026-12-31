import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  BOTTOM_NAV_COLORS,
  BOTTOM_NAV_DIMENSIONS,
  getBottomNavigationColors,
  getBottomNavigationLabel,
  getBottomNavigationLayout,
} from '../lib/bottom-navigation.ts';
import { makeThemeSettings } from '@workspace/afilli-theme';

function readFinalDockVariables(stylesheet) {
  const variables = {};
  const rules = stylesheet.matchAll(/([^{}]+)\{([^{}]*)\}/g);
  for (const [, selectorText, declarations] of rules) {
    if (selectorText.includes('@media(max-width:220px)')) continue;
    const selectors = selectorText.split(',').map((selector) => selector.trim());
    if (!selectors.includes('.writer-bottom-nav') && !selectors.includes('.app-bottom-nav')) continue;
    for (const [, name, value] of declarations.matchAll(/(--bottom-dock-[\w-]+)\s*:\s*([^;]+);/g)) {
      variables[name] = value.trim();
    }
  }
  return variables;
}

test('the bottom bar fits the supported 320–390 px widths at normal and enlarged text scales', () => {
  for (const width of [320, 350, 360, 375, 390, 430, 600, 768, 1024, 1280]) {
    for (const fontScale of [1, 1.2, 1.5, 1.75, 2]) {
      const layout = getBottomNavigationLayout(width, fontScale, 24);
      const labelHeight = 10.35 * fontScale * (layout.wrapLabels ? 2 : 1);
      const itemContentHeight = 19 + 2 + labelHeight + 4;
      const raisedButtonContentHeight = 40 + labelHeight - 7;
      assert.ok(layout.itemWidth > 0, `positive item width at ${width}px`);
      assert.equal(layout.barWidth, Math.min(Math.max(0, width - 36), width >= 681 ? 980 : 344));
      assert.equal(layout.itemWidth, Math.max(0, (layout.barWidth - 16) / 5));
      assert.equal(layout.itemHeight, Math.max(46, itemContentHeight, raisedButtonContentHeight));
      assert.equal(layout.barHeight, Math.ceil(Math.max(54, layout.itemHeight)));
      assert.equal(layout.labelLineHeight, 10.35 * fontScale);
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
      assert.ok(label.split('\n').every((line) => line.length <= 7), `${tab} stays compact at ${width}px`);
      if (!['profile', 'messages'].includes(tab)) assert.ok(label.includes('\n'), `${tab} wraps at ${width}px`);
    }
  }

  assert.equal(getBottomNavigationLabel('messages', 1, 390), 'Mesajlar');
});

test('enlarged labels split into at most two short, readable lines without changing accessible names', () => {
  const labels = {
    home: 'Ana Sayfa',
    library: 'Kitaplarım',
    write: 'Kitap Yaz',
    messages: 'Mesajlar',
    profile: 'Profilim',
  };

  for (const [tab, expectedAccessibleLabel] of Object.entries(labels)) {
    const visibleLines = getBottomNavigationLabel(tab, 2).split('\n');
    assert.ok(visibleLines.length <= 2, `${tab} uses no more than two lines`);
    assert.ok(visibleLines.every((line) => line.length <= 7), `${tab} lines fit a narrow item`);
    assert.equal(getBottomNavigationLabel(tab, 1), expectedAccessibleLabel);
  }
});

test('the visual layout keeps the raised center button and system safe-area spacing', () => {
  const source = readFileSync(new URL('../components/BottomNavigation.tsx', import.meta.url), 'utf8');
  assert.match(source, /useWindowDimensions\(\)/);
  assert.match(source, /height: layout\.barHeight/);
  assert.match(source, /paddingBottom: bottom \+ BOTTOM_NAV_DIMENSIONS\.bottomOffset/);
  assert.match(source, /paddingTop: 7/);
  assert.match(source, /BOTTOM_NAV_DIMENSIONS\.writeButtonOffsetY/);
  assert.equal(BOTTOM_NAV_DIMENSIONS.writeButtonOffsetY, -7);
  assert.match(source, /numberOfLines=\{wrapLabels \? 2 : 1\}/);
  assert.match(source, /accessibilityLabel=\{item\.label/);
  assert.match(source, /allowFontScaling/);
  assert.match(source, /paddingHorizontal: BOTTOM_NAV_DIMENSIONS\.paddingHorizontal/);
  assert.match(source, /const barWidth = layout\.barWidth/);
  assert.match(source, /accessibilityRole="tablist"/);
  assert.match(source, /lineHeight: layout\.labelLineHeight/);
  assert.match(source, /path: '\/messages', label: 'Mesajlar'/);
  assert.match(source, /item\.tab === 'messages' && hasUnreadMessages/);
});

test('native navigation keeps the shared dock colors regardless of account theme', () => {
  const settings = makeThemeSettings('natural', 'dark');
  settings.colors.tabActive = '#E0B85A';
  settings.colors.tabInactive = '#D0C4B4';
  const navigation = getBottomNavigationColors();
  assert.equal(navigation.active, BOTTOM_NAV_COLORS.active);
  assert.equal(navigation.inactive, BOTTOM_NAV_COLORS.inactive);
  assert.equal(navigation.glassBackground, '#ffffff');
  assert.equal(navigation.glassBorder, BOTTOM_NAV_COLORS.glassBorder);
  assert.equal(navigation.writeButton, BOTTOM_NAV_COLORS.writeButton);
  assert.equal(navigation.writeLabel, BOTTOM_NAV_COLORS.writeLabel);
  assert.equal(navigation.white, BOTTOM_NAV_COLORS.white);
  assert.equal(navigation.unread, BOTTOM_NAV_COLORS.unread);
});

test('the native menu matches the web dock sizing, icons, and spacing', () => {
  const nativeSource = readFileSync(new URL('../components/BottomNavigation.tsx', import.meta.url), 'utf8');
  const webStyles = readFileSync(new URL('../afilli-web/src/index.css', import.meta.url), 'utf8');
  const css = readFinalDockVariables(webStyles);

  assert.match(nativeSource, /import \{ Feather \} from '@expo\/vector-icons'/);
  for (const icon of ["home", "book-open", "feather", "message-circle", "user"]) {
    assert.match(nativeSource, new RegExp(`icon: '${icon}'`));
  }
  assert.match(nativeSource, /strokeWidth=\{active \? 2\.3 : 1\.85\}/);
  assert.match(webStyles, /@media\(min-width:681px\)\s*\{\s*\.app-bottom-nav,\.writer-bottom-nav \{ max-width:var\(--bottom-dock-wide-max-width\); \}/);

  const pixelValues = [
    ['--bottom-dock-side-inset', BOTTOM_NAV_DIMENSIONS.sideInset],
    ['--bottom-dock-max-width', BOTTOM_NAV_DIMENSIONS.maxWidth],
    ['--bottom-dock-wide-max-width', BOTTOM_NAV_DIMENSIONS.wideMaxWidth],
    ['--bottom-dock-bar-height', BOTTOM_NAV_DIMENSIONS.barHeight],
    ['--bottom-dock-bottom-offset', BOTTOM_NAV_DIMENSIONS.bottomOffset],
    ['--bottom-dock-padding-inline', BOTTOM_NAV_DIMENSIONS.paddingHorizontal],
    ['--bottom-dock-item-height', BOTTOM_NAV_DIMENSIONS.itemHeight],
    ['--bottom-dock-item-min-height', BOTTOM_NAV_DIMENSIONS.itemMinHeight],
    ['--bottom-dock-item-gap', BOTTOM_NAV_DIMENSIONS.itemGap],
    ['--bottom-dock-item-margin-inline', BOTTOM_NAV_DIMENSIONS.itemMarginHorizontal],
    ['--bottom-dock-item-padding-inline', BOTTOM_NAV_DIMENSIONS.itemPaddingHorizontal],
    ['--bottom-dock-icon-size', BOTTOM_NAV_DIMENSIONS.iconSize],
    ['--bottom-dock-write-border-width', BOTTOM_NAV_DIMENSIONS.writeButtonBorderWidth],
    ['--bottom-dock-write-offset-y', BOTTOM_NAV_DIMENSIONS.writeButtonOffsetY],
    ['--bottom-dock-write-label-offset-y', BOTTOM_NAV_DIMENSIONS.writeLabelOffsetY],
    ['--bottom-dock-active-offset-y', BOTTOM_NAV_DIMENSIONS.activePositionOffsetY],
    ['--bottom-dock-unread-size', BOTTOM_NAV_DIMENSIONS.unreadBadgeSize],
    ['--bottom-dock-unread-top', BOTTOM_NAV_DIMENSIONS.unreadBadgeTop],
    ['--bottom-dock-unread-right', BOTTOM_NAV_DIMENSIONS.unreadBadgeRight],
    ['--bottom-dock-unread-padding-inline', BOTTOM_NAV_DIMENSIONS.unreadBadgePaddingHorizontal],
    ['--bottom-dock-unread-font-size', BOTTOM_NAV_DIMENSIONS.unreadBadgeFontSize],
  ];
  for (const [name, value] of pixelValues) {
    assert.equal(css[name], `${value}px`, `${name} stays aligned with the Android token`);
  }
  assert.equal(css['--bottom-dock-item-radius'], `${BOTTOM_NAV_DIMENSIONS.itemRadius}px`);
  assert.equal(css['--bottom-dock-label-font-size'], `${BOTTOM_NAV_DIMENSIONS.labelFontSize}px`);
  assert.equal(css['--bottom-dock-line-height'], '1.15');
  assert.equal(
    BOTTOM_NAV_DIMENSIONS.labelLineHeight,
    BOTTOM_NAV_DIMENSIONS.labelFontSize * Number(css['--bottom-dock-line-height']),
  );
  assert.equal(css['--bottom-dock-write-label-font-size'], `${BOTTOM_NAV_DIMENSIONS.writeLabelFontSize}px`);
  assert.match(webStyles, /--bottom-dock-write-icon-size:18px/);
  assert.match(webStyles, /--bottom-dock-write-size:40px/);
  assert.equal(css['--bottom-dock-background'], '#ffffff');
  assert.equal(css['--bottom-dock-border'], BOTTOM_NAV_COLORS.glassBorder);
  assert.equal(css['--bottom-dock-inactive'], BOTTOM_NAV_COLORS.inactive);
  assert.equal(css['--bottom-dock-active'], BOTTOM_NAV_COLORS.active);
  assert.equal(css['--bottom-dock-active-background'], BOTTOM_NAV_COLORS.activeBackground);
  assert.equal(css['--bottom-dock-write-background'], BOTTOM_NAV_COLORS.writeButton);
  assert.equal(css['--bottom-dock-write-border'], BOTTOM_NAV_COLORS.writeBorder);
  assert.equal(css['--bottom-dock-write-label'], BOTTOM_NAV_COLORS.writeLabel);
  assert.equal(css['--bottom-dock-write-shadow'], '0 6px 16px rgba(22,163,74,0.48)');
  assert.equal(css['--bottom-dock-unread'], BOTTOM_NAV_COLORS.unread);
  assert.equal(css['--bottom-dock-unread-border'], BOTTOM_NAV_COLORS.unreadBorder);
  assert.equal(css['--bottom-dock-foreground'], BOTTOM_NAV_COLORS.white);
  assert.equal(
    css['--bottom-dock-radius'],
    `${BOTTOM_NAV_DIMENSIONS.barTopRadius}px ${BOTTOM_NAV_DIMENSIONS.barTopRadius}px 0 0`,
  );
  assert.equal(css['--bottom-dock-shadow'], '0 -5px 22px rgba(79,81,48,0.52)');
});
