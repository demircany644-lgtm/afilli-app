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
import { getThemeTokens } from '../lib/themePalettes.ts';

const require = createRequire(import.meta.url);
const ts = require('typescript');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const viewport = { width: 320, fontScale: 1 };
let messageConversations = [];
let bookNotificationUnreadCount = 0;
let pathname = '/';
let navigatedPath = null;
const keyboardCallbacks = new Map();
const keyboardMock = {
  addListener(event, callback) {
    const callbacks = keyboardCallbacks.get(event) ?? new Set();
    callbacks.add(callback);
    keyboardCallbacks.set(event, callbacks);
    return {
      remove() {
        callbacks.delete(callback);
      },
    };
  },
};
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
let theme = {
  id: 'classic',
  home: homeTheme,
  social: { onBrand: '#fff' },
  light: { accent: '#633', gold: '#ca0', mutedForeground: '#777' },
};
const Icon = host('Icon');
Icon.glyphMap = {};

const mocks = {
  react: React,
  '@/components/locale/LocalizedText': { LocalizedText: host('Text') },
  'react-native': {
    View: host('View'),
    Text: host('Text'),
    Pressable: host('Pressable'),
    StyleSheet: { create: (styles) => styles },
    Platform: { OS: 'android' },
    Keyboard: keyboardMock,
    useWindowDimensions: () => ({ width: viewport.width, fontScale: viewport.fontScale }),
  },
    'expo-blur': { BlurView: host('BlurView') },
    'expo-linear-gradient': { LinearGradient: host('LinearGradient') },
  '@expo/vector-icons': { Feather: Icon },
  'expo-router': { router: { navigate(path) { navigatedPath = path; } }, usePathname: () => pathname },
  'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 24 }) },
  '@/hooks/useColors': { useColors: () => palette },
  '@/components/ui': { tap() {} },
  '@tanstack/react-query': { useQueryClient: () => ({ invalidateQueries() {} }) },
  '@/context/CommunityContext': { useCommunity: () => ({ ready: true, userId: 'synthetic-user' }) },
  '@/components/profile/hooks': {
    scoped: (queryKey) => queryKey,
    actorRequest: () => undefined,
  },
  '@/components/home/Marks': { WriteDisc: host('WriteDisc') },
  '@/constants/colors': colors,
  '@/lib/homeLuxuryPalette': {
    HOME_LUXURY: {
      background: '#210009', backgroundDeep: '#120006', cream: '#FFF4E2', creamMuted: '#E6CBB5',
      gold: '#D9A64E', goldLight: '#FFE5A0', goldDark: '#8B5521', nav: 'rgba(42, 0, 12, 0.97)',
    },
    getHomePalette: () => ({
      background: '#210009', backgroundDeep: '#120006', cream: '#FFF4E2', creamMuted: '#E6CBB5',
      gold: '#D9A64E', goldLight: '#FFE5A0', goldDark: '#8B5521', nav: 'rgba(42, 0, 12, 0.97)',
    }),
  },
  '@/context/AppearanceContext': { useAppearance: () => ({ isLava: theme.id === 'lava' }) },
  '@/context/DirectMessagesContext': { useDirectMessages: () => ({
    videoNotificationRevision: 0,
    conversations: messageConversations,
    bookNotificationUnreadCount,
  }) },
  '@/hooks/useTheme': { useTheme: () => theme },
  '@/lib/responsive-layout': { TABLET_CONTENT_MAX_WIDTH: 1120 },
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

test('the real bottom bar renders readable, actionable tabs from narrow phones through tablets', async () => {
  for (const width of [320, 350, 360, 375, 390, 430, 600, 768, 1024, 1280]) {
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
        assert.ok(rootStyles.some((style) => style.paddingTop === 7));
        assert.ok(rootStyles.some((style) => style.paddingBottom === 36));

        const bar = renderer.root.findByProps({ testID: 'bottom-navigation-bar' });
        const barStyles = styleObjects(bar.props.style);
        assert.ok(barStyles.some((style) => style.height === layout.barHeight));
        assert.ok(barStyles.some((style) => style.borderTopLeftRadius === 24 && style.borderTopRightRadius === 24));
        assert.ok(barStyles.some((style) => style.width === Math.min(Math.max(0, width - 36), width >= 681 ? 980 : 344)));
        assert.ok(barStyles.some((style) => style.paddingHorizontal === 8));
        assert.equal(bar.props.accessibilityRole, 'tablist');
        const homeItem = renderer.root.findByProps({ testID: 'tab-index' });
        assert.ok(styleObjects(homeItem.props.style({ pressed: false })).some((style) => style.height === layout.itemHeight));

        const circle = renderer.root.findByProps({ testID: 'bottom-navigation-write-circle' });
        const circleStyles = styleObjects(circle.props.style);
        assert.ok(circleStyles.some((style) => style.width === 40 && style.height === 40));
        assert.ok(circleStyles.some((style) => style.borderColor === '#0b0d11'));
        assert.ok(circleStyles.some((style) => style.backgroundColor === '#1A1A1A'));

        const buttonIDs = {
          home: 'tab-index',
          library: 'tab-library',
          write: 'tab-write',
          messages: 'tab-messages',
          profile: 'tab-profile',
        };
        const routeTargets = {
          home: '/',
          library: '/library',
          write: '/write',
          messages: '/messages',
          profile: '/profile',
        };
        const accessibleNames = {
          home: 'Ana Sayfa',
          library: 'Kitaplarım',
          write: 'Kitap Yaz',
          messages: 'Mesajlar',
          profile: 'Profilim',
        };
        for (const tab of ['home', 'library', 'write', 'messages', 'profile']) {
          const label = renderer.root.findByProps({ testID: `tab-label-${tab}` });
          assert.equal(label.props.children, getBottomNavigationLabel(tab, fontScale, width));
          assert.equal(label.props.allowFontScaling, true);
          assert.equal(label.props.numberOfLines, layout.wrapLabels ? 2 : 1);
          assert.equal(label.props.ellipsizeMode, 'clip');
          const button = renderer.root.findByProps({ testID: buttonIDs[tab] });
          assert.equal(button.props.accessibilityLabel, accessibleNames[tab]);
          assert.equal(typeof button.props.onPress, 'function');
          await act(async () => button.props.onPress());
          assert.equal(navigatedPath, routeTargets[tab]);
        }
        const orderedTabs = renderer.root.findAllByType('Pressable')
          .filter((node) => node.props.accessibilityRole === 'tab')
          .map((node) => node.props.testID);
        assert.deepEqual(orderedTabs, ['tab-index', 'tab-library', 'tab-write', 'tab-messages', 'tab-profile']);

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

test('the web-matched white dock and green active state persist across routes', async () => {
  viewport.width = 390;
  viewport.fontScale = 1;
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(BottomNavigation)); });
  try {
    const homeRoot = styleObjects(renderer.root.findByProps({ testID: 'bottom-navigation' }).props.style);
    const homeBar = styleObjects(renderer.root.findByProps({ testID: 'bottom-navigation-bar' }).props.style);
    assert.ok(!homeRoot.some((style) => style.backgroundColor));
    assert.ok(homeBar.some((style) => style.borderColor === 'rgba(255,255,255,0.14)'));
  } finally {
    await act(async () => renderer.unmount());
  }

  pathname = '/library';
  await act(async () => { renderer = TestRenderer.create(React.createElement(BottomNavigation)); });
  try {
    const libraryRoot = styleObjects(renderer.root.findByProps({ testID: 'bottom-navigation' }).props.style);
    const libraryBar = styleObjects(renderer.root.findByProps({ testID: 'bottom-navigation-bar' }).props.style);
    assert.ok(!libraryRoot.some((style) => style.backgroundColor));
    assert.ok(libraryBar.some((style) => style.borderColor === 'rgba(255,255,255,0.14)'));
  } finally {
    pathname = '/';
    await act(async () => renderer.unmount());
  }
});

test('the messages tab shows message unread count, not notification count', async () => {
  viewport.width = 390;
  viewport.fontScale = 1;
  pathname = '/messages';
  let renderer;
  messageConversations = [{ unreadCount: 2 }, { unreadCount: 1 }];
  bookNotificationUnreadCount = 8;
  await act(async () => { renderer = TestRenderer.create(React.createElement(BottomNavigation)); });
  try {
    const findMessageBadges = () => renderer.root.findAllByType('View')
      .filter(node => node.props.testID === 'messages-unread-dot');
    const initialBadges = findMessageBadges();
    assert.equal(initialBadges.length, 1);
    assert.equal(initialBadges[0].findByType('Text').props.children, 3);
    assert.match(renderer.root.findByProps({ testID: 'tab-messages' }).props.accessibilityLabel, /3 okunmamış mesaj/);
    assert.equal(renderer.root.findAllByProps({ testID: 'notifications-unread-dot' }).length, 0);
    assert.equal(renderer.root.findByProps({ testID: 'tab-messages' }).props.accessibilityState.selected, true);
    await act(async () => renderer.root.findByProps({ testID: 'tab-messages' }).props.onPress());
    assert.equal(navigatedPath, '/messages');

    // The provider replaces its conversation snapshot after a message event.
    // One new unread message changes the total once, without adding a second badge.
    messageConversations = [{ unreadCount: 3 }, { unreadCount: 1 }];
    await act(async () => { renderer.update(React.createElement(BottomNavigation)); });
    const updatedBadges = findMessageBadges();
    assert.equal(updatedBadges.length, 1);
    assert.equal(updatedBadges[0].findByType('Text').props.children, 4);
    assert.match(renderer.root.findByProps({ testID: 'tab-messages' }).props.accessibilityLabel, /4 okunmamış mesaj/);

    // Marking the opened conversation read preserves unread messages elsewhere.
    messageConversations = [{ unreadCount: 0 }, { unreadCount: 1 }];
    await act(async () => { renderer.update(React.createElement(BottomNavigation)); });
    assert.equal(findMessageBadges()[0].findByType('Text').props.children, 1);
    messageConversations = [{ unreadCount: 0 }, { unreadCount: 0 }];
    await act(async () => { renderer.update(React.createElement(BottomNavigation)); });
    assert.equal(findMessageBadges().length, 0);
  } finally {
    messageConversations = [];
    bookNotificationUnreadCount = 0;
    pathname = '/';
    await act(async () => renderer.unmount());
  }
});

test('the writer dock hides with the keyboard and returns when it closes', async () => {
  pathname = '/write';
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(BottomNavigation)); });
  try {
    const findDockRoots = () => renderer.root.findAllByType('View')
      .filter((node) => node.props.testID === 'bottom-navigation');
    assert.equal(findDockRoots().length, 1);
    await act(async () => {
      for (const callback of keyboardCallbacks.get('keyboardDidShow') ?? []) callback({});
    });
    assert.equal(findDockRoots().length, 0);
    await act(async () => {
      for (const callback of keyboardCallbacks.get('keyboardDidHide') ?? []) callback({});
    });
    assert.equal(findDockRoots().length, 1);
  } finally {
    pathname = '/';
    await act(async () => renderer.unmount());
  }
});

test('private-message events and read receipts refresh the server-backed conversation counts', () => {
  const context = readFileSync(new URL('../context/DirectMessagesContext.tsx', import.meta.url), 'utf8');
  const thread = readFileSync(new URL('../lib/useDirectThread.ts', import.meta.url), 'utf8');
  assert.match(context, /setConversations\(rows\)/);
  assert.match(context, /setRevision\(n => n \+ 1\);\s*void refresh\(\);/);
  assert.match(thread, /readConversation\(id, \{ throughSequence: newest\.sequence \}, run\.request\)\.then\(\(\) => \{[\s\S]*?void refreshList\(\);/);
});

test('the agreed dock colors stay fixed across Android appearance themes', async () => {
  for (const id of ['classic', 'lava', 'matSiyah', 'koyuLila', 'acikBordo', 'natural', 'kirikBeyaz']) {
    theme = getThemeTokens(id);
    pathname = '/library';
    let renderer;
    await act(async () => { renderer = TestRenderer.create(React.createElement(BottomNavigation)); });
    try {
      const barStyles = styleObjects(renderer.root.findByProps({ testID: 'bottom-navigation-bar' }).props.style);
      assert.ok(barStyles.some((style) => style.backgroundColor === '#ffffff'), `${id} keeps the white dock`);
      assert.ok(barStyles.some((style) => style.borderColor === 'rgba(255,255,255,0.14)'), `${id} keeps the white outline`);
      const writeStyles = styleObjects(renderer.root.findByProps({ testID: 'bottom-navigation-write-circle' }).props.style);
      assert.ok(writeStyles.some((style) => style.backgroundColor === '#1A1A1A'), `${id} keeps the black writing control`);
      const selected = renderer.root.findByProps({ testID: 'tab-library' });
      assert.equal(selected.props.accessibilityState.selected, true);
      const labelStyles = styleObjects(renderer.root.findByProps({ testID: 'tab-label-library' }).props.style);
      assert.ok(labelStyles.some((style) => style.color === '#4ade80'), `${id} keeps the active destination green`);
    } finally {
      await act(async () => renderer.unmount());
    }
  }
  theme = getThemeTokens('classic');
  pathname = '/';
});

test('notifications remain reachable from the Android home header with the existing unread query', () => {
  const home = readFileSync(new URL('../app/(tabs)/index.tsx', import.meta.url), 'utf8');
  assert.match(home, /testID="open-notifications"/);
  assert.match(home, /router\.push\('\/saved'\)/);
  assert.match(home, /useGetBookNotifications/);
  assert.match(home, /notifications-unread-dot/);
});
