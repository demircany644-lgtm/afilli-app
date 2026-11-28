import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import checker from '../scripts/check-native-auth-env.cjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// Execute the real layout, boundary, fallback and colour hook. Replace only the
// native hosts, side-effectful services and account providers. No env/secrets,
// network, SecureStore, AsyncStorage, user accounts or device APIs are read.
// This proves React's error recovery, not a signed Android/Play runtime.
function fixture({ domain, legacyFailure = false, development = false } = {}) {
  const counters = { auth: 0, account: 0, safeArea: 0, optionalTheme: 0, reload: 0 };
  const state = { domain, legacyFailure };
  const safeContext = React.createContext(null);
  const appearanceContext = React.createContext(null);
  const pass = ({ children }) => children;
  const host = (name) => ({ children, ...props }) => React.createElement(name, props, children);
  const forbidden = (name) => () => { throw new Error(`Forbidden external access: ${name}`); };
  const AccountContext = React.createContext(null);
  function SyntheticAuthProvider({ children }) {
    // Simulate the old provider's missing-key throw, without reinstalling Clerk.
    if (state.legacyFailure) throw new Error('Clerk keys are missing (synthetic)');
    const problems = checker.validateNativeAuthEnvironment({ EXPO_PUBLIC_DOMAIN: state.domain });
    if (problems.length) throw new Error('Missing synthetic startup configuration');
    return React.createElement(AccountContext.Provider, { value: { accessMode: 'normal' } }, children);
  }
  function useAuth() {
    counters.auth++;
    const auth = React.useContext(AccountContext);
    assert.ok(auth, 'auth hook must never run outside the successful provider');
    return auth;
  }
  function AppProvider({ children }) {
    counters.account++;
    return children;
  }
  const safeArea = {
    SafeAreaProvider: ({ children }) => React.createElement(safeContext.Provider, {
      value: { top: 24, bottom: 16, left: 0, right: 0 },
    }, children),
    useSafeAreaInsets() {
      counters.safeArea++;
      const insets = React.useContext(safeContext);
      assert.ok(insets, 'fallback must supply its own safe-area context');
      return insets;
    },
  };
  const appearance = {
    AppearanceProvider: ({ children }) => React.createElement(appearanceContext.Provider, {
      value: { isLava: false, theme: 'classic' },
    }, children),
    useAppearance() {
      const value = React.useContext(appearanceContext);
      assert.ok(value, 'normal content requires the appearance provider');
      return value;
    },
    useOptionalAppearance() {
      counters.optionalTheme++;
      return React.useContext(appearanceContext);
    },
  };
  const Stack = host('AppContent');
  Stack.Screen = () => null;
  const mocks = {
    react: React,
    'react-native': {
      View: host('View'), Text: host('Text'), Pressable: host('Pressable'),
      ScrollView: host('ScrollView'), Modal: host('Modal'),
      StyleSheet: { create: (styles) => styles },
      Platform: { OS: 'android', select: (values) => values.android ?? values.default },
    },
    'react-native-safe-area-context': safeArea,
    '@expo/vector-icons': { Feather: host('Icon') },
    expo: { reloadAppAsync: async () => { counters.reload++; } },
    '@tanstack/react-query': { QueryClient: class {}, QueryClientProvider: pass },
    'react-native-gesture-handler': { GestureHandlerRootView: pass },
    'react-native-keyboard-controller': { KeyboardProvider: pass },
    '@expo-google-fonts/inter': { useFonts: () => [true, null] },
    '@expo-google-fonts/great-vibes': {},
    '@expo-google-fonts/playfair-display': {},
    'expo-router': { Stack, usePathname: () => '/', Redirect: host('Redirect') },
    'expo-splash-screen': { preventAutoHideAsync() {}, hideAsync() {} },
    'expo-status-bar': { StatusBar: () => null },
    '@workspace/api-client-react': { setBaseUrl: forbidden('setBaseUrl'), getAccountSession: forbidden('session') },
    '@/context/AuthContext': { AuthProvider: SyntheticAuthProvider, useAuth },
    '@/context/AppContext': { AppProvider },
    '@/context/AppearanceContext': appearance,
    '@/context/MagazineContext': { MagazineProvider: pass },
    '@/context/CommunityContext': { CommunityProvider: pass },
    '@/context/DirectMessagesContext': { DirectMessagesProvider: pass },
    '@/components/SavedBookSync': { SavedBookSync: () => null },
    '@/components/BottomNavigation': { BottomNavigation: host('BottomNavigation') },
    '@/hooks/useTheme': { useTheme: () => ({ light: { background: 'white' }, isDark: false }) },
    '@/lib/fullscreen-chat': { isFullscreenChatPath: () => false },
  };
  const modules = new Map();
  function load(name) {
    if (Object.hasOwn(mocks, name)) return mocks[name];
    assert.ok(name.startsWith('@/'), `Unexpected import: ${name}`);
    if (modules.has(name)) return modules.get(name).exports;
    const path = name.slice(2);
    const extension = /^(components|app)\//.test(path) ? '.tsx' : '.ts';
    const source = readFileSync(new URL(`../${path}${extension}`, import.meta.url), 'utf8');
    const module = { exports: {} };
    modules.set(name, module);
    const code = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React, esModuleInterop: true,
    } }).outputText;
    vm.runInNewContext(code, {
      module, exports: module.exports, require: load, __DEV__: development,
      // Deliberately empty: never inherit process.env from the machine.
      process: { env: {} }, console, fetch: forbidden('fetch'),
      localStorage: new Proxy({}, { get: forbidden('localStorage') }),
    }, { filename: `${path}${extension}` });
    return module.exports;
  }
  return { Layout: load('@/app/_layout').default, counters, state };
}

async function mount(f) {
  let renderer;
  // Keep React's expected caught-error diagnostics visible. An uncaught failure
  // still rejects act; do not suppress global error output.
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(f.Layout));
  });
  return renderer;
}

for (const development of [false, true]) {
  for (const [label, options] of [
    ['missing API configuration', {}],
    ['invalid API configuration', { domain: 'https://api.example.invalid/path' }],
    ['legacy missing-key provider failure', { legacyFailure: true }],
  ]) {
    test(`${label}: real Turkish fallback recovers (${development ? 'debug' : 'release-like'} UI)`, async () => {
      const f = fixture({ ...options, development });
      const renderer = await mount(f);
      try {
        const output = JSON.stringify(renderer.toJSON());
        assert.match(output, /Afilli bu ekranı açamadı/);
        assert.match(output, /Bu hata ekranı kayıtlarını silmez/);
        assert.match(output, /Tekrar dene/);
        assert.equal(renderer.root.findAllByType('AppContent').length, 0);
        assert.equal(f.counters.auth, 0);
        assert.equal(f.counters.account, 0);
        assert.ok(f.counters.safeArea > 0);
        assert.ok(f.counters.optionalTheme > 0);
        if (!development) assert.doesNotMatch(output, /Clerk keys|Missing synthetic|Stack Trace/);
        const retry = renderer.root.findAllByType('Pressable').find(
          (node) => node.findAllByType('Text').some((text) => text.children.includes('Tekrar dene')));
        assert.ok(retry);
        await act(async () => { await retry.props.onPress(); });
        assert.equal(f.counters.reload, 1);
      } finally {
        await act(async () => renderer.unmount());
      }
    });
  }
}

test('valid synthetic settings show normal content, not the fallback', async () => {
  const f = fixture({ domain: 'api.example.invalid' });
  const renderer = await mount(f);
  try {
    assert.equal(renderer.root.findAllByType('AppContent').length, 1);
    assert.equal(renderer.root.findAllByType('BottomNavigation').length, 1);
    assert.doesNotMatch(JSON.stringify(renderer.toJSON()), /Afilli bu ekranı açamadı/);
    assert.ok(f.counters.auth > 0);
    assert.ok(f.counters.account > 0);
    assert.equal(f.counters.safeArea, 0, 'error fallback did not execute');
  } finally {
    await act(async () => renderer.unmount());
  }
});
