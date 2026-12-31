import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { getBottomNavigationLayout } from '../lib/bottom-navigation.ts';
import { isShellTabActive } from '../afilli-web/src/lib/navigation.ts';

const require = createRequire(import.meta.url);
const ts = require('typescript');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const webShellSource = readFileSync(
  new URL('../afilli-web/src/components/shell.tsx', import.meta.url),
  'utf8',
);
const nativeNavigationSource = readFileSync(
  new URL('../components/BottomNavigation.tsx', import.meta.url),
  'utf8',
);
const webStyles = readFileSync(
  new URL('../afilli-web/src/index.css', import.meta.url),
  'utf8',
);

const host = (name) => function Host({ children, ...props }) {
  return React.createElement(name, props, children);
};

function compileTsx(source, filename) {
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
}

const nativeIcon = host('Icon');
nativeIcon.glyphMap = {};
let nativeWidth = 390;
let nativePath = '/messages';
let webPath = '/mesajlar';
let navigatedNativePath = null;
const keyboardCallbacks = new Map();
const keyboard = {
  addListener(event, callback) {
    const callbacks = keyboardCallbacks.get(event) ?? new Set();
    callbacks.add(callback);
    keyboardCallbacks.set(event, callbacks);
    return { remove: () => callbacks.delete(callback) };
  },
};

const nativeMocks = {
  react: React,
  '@/components/locale/LocalizedText': { LocalizedText: host('Text') },
  '@/hooks/useTheme': { useTheme: () => ({ mode: 'dark' }) },
  'react-native': {
    View: host('View'),
    Pressable: host('Pressable'),
    StyleSheet: { create: (styles) => styles, absoluteFill: { position: 'absolute' } },
    Platform: { OS: 'android' },
    Keyboard: keyboard,
    useWindowDimensions: () => ({ width: nativeWidth, fontScale: 1 }),
  },
  'expo-blur': { BlurView: host('BlurView') },
  '@expo/vector-icons': { Feather: nativeIcon },
  'expo-router': { router: { navigate(path) { navigatedNativePath = path; } }, usePathname: () => nativePath },
  'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 24 }) },
  '@/components/ui': { tap() {} },
  '@/context/DirectMessagesContext': {
    useDirectMessages: () => ({ conversations: [{ unreadCount: 2 }, { unreadCount: 1 }] }),
  },
  '@/lib/bottom-navigation': await import('../lib/bottom-navigation.ts'),
};

const nativeModule = { exports: {} };
vm.runInNewContext(compileTsx(nativeNavigationSource, 'BottomNavigation.tsx'), {
  React,
  module: nativeModule,
  exports: nativeModule.exports,
  require(name) {
    assert.ok(Object.hasOwn(nativeMocks, name), `Unexpected native menu import: ${name}`);
    return nativeMocks[name];
  },
}, { filename: 'BottomNavigation.tsx' });
const NativeBottomNavigation = nativeModule.exports.BottomNavigation;

const webIcons = Object.fromEntries(
  [
    ['BookOpen', 'book-open'],
    ['Feather', 'feather'],
    ['Home', 'home'],
    ['MessageCircle', 'message-circle'],
    ['UserRound', 'user-round'],
  ].map(([exportName, iconName]) => [
    exportName,
    function MockLucideIcon(props) {
      return React.createElement('svg', { ...props, 'data-icon': iconName });
    },
  ]),
);

function MockLink({ href, children, ...props }) {
  return React.createElement('a', { ...props, href }, children);
}

const webMocks = {
  react: React,
  wouter: { Link: MockLink, useLocation: () => [webPath, () => {}] },
  'lucide-react': webIcons,
  '@workspace/api-client-react': {
    useGetConversations: () => ({ data: [{ unreadCount: 2 }, { unreadCount: 1 }] }),
    getGetConversationsQueryKey: () => ['fixture-conversations'],
  },
  '@/lib/afilli': { useSession: () => ({ user: { id: 'synthetic-signed-in-user' }, isLoading: false }) },
  '@/components/install-prompt': { InstallBanner: () => null },
  '@/components/language-picker': { LanguagePicker: () => null },
  '@/pages/auth': { RegisterPage: () => null },
  '@/lib/utils': { cn: (...values) => values.filter(Boolean).join(' ') },
  '@/lib/navigation': { isShellTabActive },
};

const webModule = { exports: {} };
vm.runInNewContext(compileTsx(webShellSource, 'WebShell.tsx'), {
  React,
  window: {
    sessionStorage: { getItem: () => '1' },
    scrollTo() {},
  },
  module: webModule,
  exports: webModule.exports,
  require(name) {
    assert.ok(Object.hasOwn(webMocks, name), `Unexpected web shell import: ${name}`);
    return webMocks[name];
  },
}, { filename: 'WebShell.tsx' });
const WebShell = webModule.exports.Shell;

function renderWebNavigation() {
  return TestRenderer.create(
    React.createElement(WebShell, { children: React.createElement('main', null, 'fixture content') }),
  );
}

function getNativeTabs(renderer) {
  return renderer.root.findAllByType('Pressable')
    .filter((node) => node.props.accessibilityRole === 'tab');
}

function getWebTabs(renderer) {
  return renderer.root.findAllByType('a')
    .filter((node) => node.props.className?.split(/\s+/).includes('bottom-dock-item'));
}

function labelFromWebTab(tab) {
  return tab.findAllByType('span')
    .find((node) => node.props.className === 'bottom-dock-label')?.props.children;
}

function labelFromNativeTab(tab) {
  const label = tab.findAll((node) => typeof node.props.testID === 'string'
    && node.props.testID.startsWith('tab-label-'))[0];
  return label?.props.children;
}

test('synthetic signed-in web and native menus match on phone and tablet widths', async () => {
  const widths = [390, 430, 768, 1024];
  const selectedRoutePairs = [
    { web: '/mesajlar', native: '/messages', selectedIndex: 3 },
    { web: '/profil', native: '/profile', selectedIndex: 4 },
  ];

  assert.match(webShellSource, /useSession\(\)/);
  assert.equal(webMocks['@/lib/afilli'].useSession().user.id, 'synthetic-signed-in-user');
  assert.match(webStyles, /--bottom-dock-side-inset:36px/);
  assert.match(webStyles, /--bottom-dock-max-width:344px/);
  assert.match(webStyles, /bottom:calc\(var\(--bottom-dock-bottom-offset\) \+ env\(safe-area-inset-bottom,0px\)\)/);
  assert.match(webStyles, /width:calc\(100% - var\(--bottom-dock-side-inset\)\)/);
  assert.match(webStyles, /max-width:var\(--bottom-dock-max-width\)/);
  assert.match(webStyles, /--bottom-dock-wide-max-width:980px/);
  assert.match(webStyles, /@media\(min-width:681px\)\s*\{\s*\.app-bottom-nav,\.writer-bottom-nav \{ max-width:var\(--bottom-dock-wide-max-width\); \}/);

  for (const width of widths) {
    nativeWidth = width;
    const layout = getBottomNavigationLayout(width, 1, 24);
    const expectedWebWidth = Math.min(width - 36, width >= 681 ? 980 : 344);
    assert.equal(layout.barWidth, expectedWebWidth, `web/native dock width at ${width}px`);

    for (const routePair of selectedRoutePairs) {
      nativePath = routePair.native;
      webPath = routePair.web;
      let webRenderer;
      let nativeRenderer;
      await act(async () => {
        webRenderer = renderWebNavigation();
        nativeRenderer = TestRenderer.create(React.createElement(NativeBottomNavigation));
      });

      try {
        const webTabs = getWebTabs(webRenderer);
        const nativeTabs = getNativeTabs(nativeRenderer);
        const expectedDestinations = [
          { web: '/', native: '/' },
          { web: '/kesfet', native: '/library' },
          { web: '/yazar', native: '/write' },
          { web: '/mesajlar', native: '/messages' },
          { web: '/profil', native: '/profile' },
        ];
        assert.equal(webRenderer.root.findByProps({ 'data-testid': 'nav-bottom-bar' }).props['aria-label'], 'Alt menü');
        assert.equal(webTabs.length, 5, `web has five tabs at ${width}px`);
        assert.equal(nativeTabs.length, 5, `native has five tabs at ${width}px`);

        assert.deepEqual(webTabs.map((tab) => tab.props.href), expectedDestinations.map((item) => item.web));
        const webLabels = webTabs.map(labelFromWebTab);
        const nativeLabels = nativeTabs.map(labelFromNativeTab);
        assert.deepEqual(nativeLabels, webLabels, `menu labels match at ${width}px`);
        assert.deepEqual(webLabels, ['Ana Sayfa', 'Kitaplarım', 'Kitap Yaz', 'Mesajlar', 'Profilim']);
        assert.deepEqual(webTabs.map((tab) => tab.props['aria-current'] === 'page'), [false, false, false, false, false].map((_, index) => index === routePair.selectedIndex));
        assert.deepEqual(nativeTabs.map((tab) => tab.props.accessibilityState.selected), [false, false, false, false, false].map((_, index) => index === routePair.selectedIndex));

        const webWriteTab = webTabs[2];
        assert.ok(webWriteTab.findAllByType('span').some((node) => node.props.className?.split(/\s+/).includes('writer-tab-pen-control')));
        const nativeWriteCircle = nativeRenderer.root.findAllByType('View')
          .find((node) => node.props.testID === 'bottom-navigation-write-circle');
        assert.ok(nativeWriteCircle);
        const nativeWriteStyles = Array.isArray(nativeWriteCircle.props.style)
          ? nativeWriteCircle.props.style.flat(Infinity)
          : [nativeWriteCircle.props.style];
        assert.ok(nativeWriteStyles.some((style) => style.width === 40 && style.height === 40));
        assert.ok(nativeWriteStyles.some((style) => style.backgroundColor === '#1A1A1A'));
        assert.match(webStyles, /width:40px;[\s\S]*?height:40px;[\s\S]*?border-radius:50%/);
        assert.match(webTabs[3].props['aria-label'], /3 okunmamış mesaj/);
        assert.match(nativeTabs[3].props.accessibilityLabel, /3 okunmamış mesaj/);

        const nativeBar = nativeRenderer.root.findByProps({ testID: 'bottom-navigation-bar' });
        const nativeBarStyles = Array.isArray(nativeBar.props.style)
          ? nativeBar.props.style.flat(Infinity)
          : [nativeBar.props.style];
        assert.ok(nativeBarStyles.some((style) => style.width === expectedWebWidth));

        for (const [index, tab] of nativeTabs.entries()) {
          await act(async () => tab.props.onPress());
          assert.equal(navigatedNativePath, expectedDestinations[index].native);
        }
      } finally {
        act(() => {
          webRenderer.unmount();
          nativeRenderer.unmount();
        });
      }
    }
  }
});

test('the native writer dock disappears on keyboard show and returns on hide', () => {
  nativePath = '/write';
  let renderer;
  act(() => { renderer = TestRenderer.create(React.createElement(NativeBottomNavigation)); });
  try {
    assert.equal(renderer.root.findAllByType('View').filter((node) => node.props.testID === 'bottom-navigation').length, 1);
    act(() => {
      for (const callback of keyboardCallbacks.get('keyboardDidShow') ?? []) callback({});
    });
    assert.equal(renderer.root.findAllByType('View').filter((node) => node.props.testID === 'bottom-navigation').length, 0);
    act(() => {
      for (const callback of keyboardCallbacks.get('keyboardDidHide') ?? []) callback({});
    });
    assert.equal(renderer.root.findAllByType('View').filter((node) => node.props.testID === 'bottom-navigation').length, 1);
  } finally {
    nativePath = '/messages';
    act(() => renderer.unmount());
  }
});
