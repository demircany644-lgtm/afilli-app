import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import {
  getBottomNavigationLabel,
  getBottomNavigationLayout,
} from '../lib/bottom-navigation.ts';

const require = createRequire(import.meta.url);
const ts = require('typescript');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const viewport = { width: 320, fontScale: 1 };
let notificationUnreadCount = 0;
let pathname = '/';
const host = (name) => function Host({ children, ...props }) {
  return React.createElement(name, props, children);
};

const colors = {
  home: { disc: '#000', discRing: '#fff' },
  lava: { bg: '#111', pill: '#222', flame: '#f80' },
};
const palette = {
  background: '#fff',
  gold: '#c90',
  brown: '#654',
  mutedForeground: '#777',
};
const homeTheme = {
  navBar: '#f0e0d0',
  ink: '#211',
  mutedForeground: '#777',
  badge: '#d00',
};
const theme = {
  id: 'classic',
  home: homeTheme,
  social: { onBrand: '#fff' },
  light: { accent: '#633', gold: '#ca0', mutedForeground: '#777' },
};
const Icon = host('Icon');
Icon.glyphMap = {};

const mocks = {
  react: React,
  'react-native': {
    View: host('View'),
    Text: host('Text'),
    Pressable: host('Pressable'),
    StyleSheet: { create: (styles) => styles },
    Platform: { OS: 'android' },
    useWindowDimensions: () => ({ width: viewport.width, fontScale: viewport.fontScale }),
  },
  '@expo/vector-icons': { MaterialCommunityIcons: Icon },
  'expo-router': { router: { navigate() {} }, usePathname: () => pathname },
  'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 24 }) },
  '@/hooks/useColors': { useColors: () => palette },
  '@/components/ui': { tap() {} },
  '@tanstack/react-query': { useQueryClient: () => ({ invalidateQueries() {} }) },
  '@workspace/api-client-react': {
    useGetBookNotifications: () => ({ data: { unreadCount: notificationUnreadCount } }),
    getGetBookNotificationsQueryKey: () => ['book-notifications'],
  },
  '@/context/CommunityContext': { useCommunity: () => ({ ready: true, userId: 'synthetic-user' }) },
  '@/components/profile/hooks': {
    scoped: (queryKey) => queryKey,
    actorRequest: () => undefined,
  },
  '@/components/home/Marks': { WriteDisc: host('WriteDisc') },
  '@/constants/colors': colors,
  '@/lib/homeLuxuryPalette': { HOME_LUXURY: {
    background: '#210009', backgroundDeep: '#120006', cream: '#FFF4E2', creamMuted: '#E6CBB5',
    gold: '#D9A64E', goldLight: '#FFE5A0', goldDark: '#8B5521', nav: 'rgba(42, 0, 12, 0.97)',
  } },
  '@/context/AppearanceContext': { useAppearance: () => ({ isLava: false }) },
  '@/context/DirectMessagesContext': { useDirectMessages: () => ({ videoNotificationRevision: 0 }) },
  '@/hooks/useTheme': { useTheme: () => theme },
  '@/lib/bottom-navigation': await import('../lib/bottom-navigation.ts'),
};

const componentSource = readFileSync(
  new URL('../components/BottomNavigation.tsx', import.meta.url),
  'utf8',
);
const componentModule = { exports: {} };
const compiled = ts.transpileModule(componentSource, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.React,
    esModuleInterop: true,
  },
}).outputText;
vm.runInNewContext(compiled, {
  module: componentModule,
  exports: componentModule.exports,
  require(name) {
    assert.ok(Object.hasOwn(mocks, name), `Unexpected component import: ${name}`);
    return mocks[name];
  },
}, { filename: 'components/BottomNavigation.tsx' });

const BottomNavigation = componentModule.exports.BottomNavigation;

function styleObjects(style) {
  return (Array.isArray(style) ? style.flat(Infinity) : [style]).filter(
    (value) => value && typeof value === 'object',
  );
}

test('the real bottom bar renders readable labels and preserves its center button at 320–390 px', async () => {
  for (const width of [320, 350, 390]) {
    for (const fontScale of [1, 1.5, 2]) {
      viewport.width = width;
      viewport.fontScale = fontScale;
      const layout = getBottomNavigationLayout(width, fontScale, 24);
      let renderer;

      await act(async () => {
        renderer = TestRenderer.create(React.createElement(BottomNavigation));
      });

      try {
        const root = renderer.root.findByProps({ testID: 'bottom-navigation' });
        const rootStyles = styleObjects(root.props.style);
        assert.ok(rootStyles.some((style) => style.paddingTop === 34));
        assert.ok(rootStyles.some((style) => style.paddingBottom === 24));

        const bar = renderer.root.findByProps({ testID: 'bottom-navigation-bar' });
        const barStyles = styleObjects(bar.props.style);
        assert.ok(barStyles.some((style) => style.height === layout.barHeight));
        assert.ok(barStyles.some((style) => style.borderRadius === 999));

        const circle = renderer.root.findByProps({ testID: 'bottom-navigation-write-circle' });
        const circleStyles = styleObjects(circle.props.style);
        assert.ok(circleStyles.some((style) => style.top === -32 && style.width === 80));
         assert.ok(circleStyles.some((style) => style.borderColor === '#FFE5A0'));

        const buttonIDs = {
          home: 'tab-index',
          library: 'tab-library',
          write: 'tab-write',
          saved: 'tab-saved',
          profile: 'tab-profile',
        };
        const accessibleNames = {
          home: 'Anasayfa',
          library: 'Kitaplarım',
          write: 'Kitap Yaz',
          saved: 'Bildirimler',
          profile: 'Profil',
        };
        for (const tab of ['home', 'library', 'write', 'saved', 'profile']) {
          const label = renderer.root.findByProps({ testID: `tab-label-${tab}` });
          assert.equal(label.props.children, getBottomNavigationLabel(tab, fontScale));
          assert.equal(label.props.allowFontScaling, true);
          assert.equal(label.props.numberOfLines, layout.wrapLabels ? 2 : 1);
          assert.equal(label.props.ellipsizeMode, 'clip');
          const button = renderer.root.findByProps({ testID: buttonIDs[tab] });
          assert.equal(button.props.accessibilityLabel, accessibleNames[tab]);
        }

        const selectedTabs = renderer.root.findAllByType('Pressable')
          .filter((node) => node.props.accessibilityState?.selected);
        assert.equal(selectedTabs.length, 1);
        assert.equal(selectedTabs[0].props.testID, 'tab-index');
      } finally {
        await act(async () => renderer.unmount());
      }
    }
  }
});

test('the luxury navigation treatment is limited to the home route', async () => {
  viewport.width = 390;
  viewport.fontScale = 1;
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(BottomNavigation)); });
  try {
    const homeRoot = styleObjects(renderer.root.findByProps({ testID: 'bottom-navigation' }).props.style);
    const homeBar = styleObjects(renderer.root.findByProps({ testID: 'bottom-navigation-bar' }).props.style);
    assert.ok(homeRoot.some((style) => style.backgroundColor === '#210009'));
    assert.ok(homeBar.some((style) => style.backgroundColor === 'rgba(42, 0, 12, 0.97)'));
    assert.ok(homeBar.some((style) => style.borderColor === '#D9A64E'));
  } finally {
    await act(async () => renderer.unmount());
  }

  pathname = '/library';
  await act(async () => { renderer = TestRenderer.create(React.createElement(BottomNavigation)); });
  try {
    const libraryRoot = styleObjects(renderer.root.findByProps({ testID: 'bottom-navigation' }).props.style);
    const libraryBar = styleObjects(renderer.root.findByProps({ testID: 'bottom-navigation-bar' }).props.style);
    assert.ok(libraryRoot.some((style) => style.backgroundColor === '#fff'));
    assert.ok(libraryBar.some((style) => style.backgroundColor === '#f0e0d0'));
    assert.ok(libraryBar.some((style) => style.borderColor === '#fff'));
  } finally {
    pathname = '/';
    await act(async () => renderer.unmount());
  }
});

test('the notification dot follows the canonical unread count', async () => {
  viewport.width = 390;
  viewport.fontScale = 1;
  let renderer;
  notificationUnreadCount = 2;
  await act(async () => { renderer = TestRenderer.create(React.createElement(BottomNavigation)); });
  try {
    assert.ok(renderer.root.findAllByProps({ testID: 'notification-unread-dot' }).length > 0);
    assert.match(renderer.root.findByProps({ testID: 'tab-saved' }).props.accessibilityLabel, /2 okunmamış bildirim/);
    notificationUnreadCount = 0;
    await act(async () => { renderer.update(React.createElement(BottomNavigation)); });
    assert.equal(renderer.root.findAllByProps({ testID: 'notification-unread-dot' }).length, 0);
  } finally {
    notificationUnreadCount = 0;
    await act(async () => renderer.unmount());
  }
});
