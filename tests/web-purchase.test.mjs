import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const require = createRequire(import.meta.url);
const ts = require('typescript');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const host = name => function Host({ children, ...props }) {
  return React.createElement(name, props, children);
};
const source = readFileSync(new URL('../app/web-purchase.tsx', import.meta.url), 'utf8');
const bookPromotion = readFileSync(new URL('../components/writer/BookPromotionPayment.tsx', import.meta.url), 'utf8');
const palette = {
  background: '#101010', cream: '#fff', creamMuted: '#aaa',
  gold: '#c90', goldDark: '#760', goldLight: '#edb',
};

function fixture(replies, routeParams = { kind: 'book_promotion', bookId: 'book-42' }) {
  const state = {
    handoffCalls: 0,
    replies: [...replies],
    routerBacks: 0,
    replacements: [],
    hardwareBack: null,
  };
  const router = {
    canGoBack: () => true,
    back: () => { state.routerBacks += 1; },
    replace: route => { state.replacements.push(route); },
  };
  const mutateAsync = async () => {
    state.handoffCalls += 1;
    const reply = state.replies.shift();
    if (reply instanceof Error) throw reply;
    return { code: reply };
  };
  const mocks = {
    react: React,
    'react-native': {
      ActivityIndicator: host('ActivityIndicator'),
      BackHandler: {
        addEventListener: (_name, callback) => {
          state.hardwareBack = callback;
          return { remove: () => { state.hardwareBack = null; } };
        },
      },
      Platform: { OS: 'android' },
      Pressable: host('Pressable'),
      StyleSheet: { create: value => value, hairlineWidth: 1 },
      View: host('View'),
    },
    '@/components/locale/LocalizedText': { LocalizedText: host('Text') },
    '@expo/vector-icons': { Feather: host('Feather') },
    'expo-router': {
      Redirect: host('Redirect'),
      router,
      useFocusEffect: callback => React.useEffect(callback, [callback]),
      useLocalSearchParams: () => routeParams,
    },
    'react-native-webview': { WebView: host('WebView') },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, bottom: 18 }) },
    '@workspace/api-client-react': {
      useCreateAccountWebHandoff: () => ({ mutateAsync }),
    },
    '@/context/AuthContext': { useAuth: () => ({ isLoaded: true, userId: 'reader-1' }) },
    '@/hooks/useTheme': { useTheme: () => ({}) },
    '@/lib/homeLuxuryPalette': { getHomePalette: () => palette },
  };
  const componentModule = { exports: {} };
  const compiled = ts.transpileModule(source, {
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
      assert.ok(Object.hasOwn(mocks, name), `Unexpected web-purchase import: ${name}`);
      return mocks[name];
    },
    URL,
    process: { env: {} },
  }, { filename: 'app/web-purchase.tsx' });
  return { Screen: componentModule.exports.default, state };
}

const nodeByTestId = (tree, testID) => tree.root.findAll(node => node.props.testID === testID)[0];
const settle = () => new Promise(resolve => setImmediate(resolve));
async function mount(f) {
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(f.Screen));
    await settle();
  });
  return tree;
}
async function press(tree, testID) {
  const button = nodeByTestId(tree, testID);
  assert.ok(button, `Expected visible control ${testID}`);
  await act(async () => {
    button.props.onPress();
    await settle();
  });
}

test('handoff network failure keeps retry visible and retry creates only a fresh handoff', async () => {
  const f = fixture([new TypeError('offline'), 'fresh-code']);
  const tree = await mount(f);
  try {
    assert.match(JSON.stringify(tree.toJSON()), /Web ödeme sayfası açılamadı/);
    assert.match(JSON.stringify(tree.toJSON()), /Bağlantını kontrol edip yeniden dene/);
    assert.ok(nodeByTestId(tree, 'web-purchase-retry'));
    assert.equal(f.state.handoffCalls, 1);

    await press(tree, 'web-purchase-retry');

    const webView = nodeByTestId(tree, 'web-purchase-webview');
    assert.equal(f.state.handoffCalls, 2);
    assert.match(webView.props.source.uri, /#handoff=fresh-code$/);
    assert.equal(webView.props.request, undefined);
    assert.doesNotMatch(source, /useCreateCommunityChatPaymentRequest|Purchases\.purchase|react-native-iap|RevenueCat/);
  } finally {
    await act(async () => tree.unmount());
  }
});

test('profile product routes preserve each card product key through the Web checkout handoff without payment', async () => {
  const products = [
    'afilli_premium',
    'vip_membership',
    'writer_badge_writer',
    'writer_badge_master',
  ];

  for (const product of products) {
    const f = fixture(['profile-checkout-code'], { kind: 'profile_product', product });
    const tree = await mount(f);
    try {
      const webView = nodeByTestId(tree, 'web-purchase-webview');
      assert.ok(webView, `${product} should open the Web checkout page`);
      assert.equal(f.state.handoffCalls, 1, 'only the account handoff is created; no payment is performed');
      const url = new URL(webView.props.source.uri);
      assert.equal(url.pathname, '/auth/web-handoff');
      assert.equal(url.searchParams.get('destination'), 'profile_product');
      assert.equal(url.searchParams.get('product'), product);
      assert.equal(url.hash, '#handoff=profile-checkout-code');
    } finally {
      await act(async () => tree.unmount());
    }
  }

  assert.doesNotMatch(source, /Purchases\.purchase|react-native-iap|RevenueCat/);
});

test('WebView server errors retain retry and return to the app instead of WebView history', async () => {
  const f = fixture(['first-code', 'second-code']);
  const tree = await mount(f);
  try {
    const initialWebView = nodeByTestId(tree, 'web-purchase-webview');
    await act(async () => {
      initialWebView.props.onHttpError({ nativeEvent: { statusCode: 503 } });
    });
    assert.match(JSON.stringify(tree.toJSON()), /Web sayfasına şu anda ulaşılamıyor/);
    assert.ok(nodeByTestId(tree, 'web-purchase-retry'));

    await press(tree, 'web-purchase-retry');
    assert.equal(f.state.handoffCalls, 2);
    const retriedUrl = new URL(nodeByTestId(tree, 'web-purchase-webview').props.source.uri);
    assert.equal(retriedUrl.searchParams.get('destination'), 'book_promotion');
    assert.equal(retriedUrl.searchParams.get('bookId'), 'book-42');
    assert.equal(retriedUrl.hash, '#handoff=second-code');

    await press(tree, 'web-purchase-back');
    assert.equal(f.state.routerBacks, 1);
    assert.deepEqual(f.state.replacements, []);
  } finally {
    await act(async () => tree.unmount());
  }
});

test('WebView connection loss shows a retry control and recreates only the account handoff', async () => {
  const f = fixture(['first-code', 'retry-code']);
  const tree = await mount(f);
  try {
    await act(async () => {
      nodeByTestId(tree, 'web-purchase-webview').props.onError();
      await settle();
    });
    assert.match(JSON.stringify(tree.toJSON()), /Web sayfası yüklenemedi/);
    assert.ok(nodeByTestId(tree, 'web-purchase-retry'));

    await press(tree, 'web-purchase-retry');
    assert.equal(f.state.handoffCalls, 2);
    assert.match(nodeByTestId(tree, 'web-purchase-webview').props.source.uri, /#handoff=retry-code$/);
    assert.doesNotMatch(source, /useCreateCommunityChatPaymentRequest|Purchases\.purchase|react-native-iap|RevenueCat/);
  } finally {
    await act(async () => tree.unmount());
  }
});

test('web handoff retry requests a fresh code for the same promotion book', async () => {
  const f = fixture(['first-code', 'fresh-code']);
  const tree = await mount(f);
  try {
    const webView = nodeByTestId(tree, 'web-purchase-webview');
    const handoffPageUrl = 'https://afilli.site/auth/web-handoff?destination=book_promotion&bookId=book-42#handoff=first-code';

    await act(async () => {
      webView.props.onMessage({
        nativeEvent: {
          data: 'afilli:retry-web-handoff',
          url: 'https://untrusted.example/auth/web-handoff?destination=book_promotion&bookId=other-book',
        },
      });
      await settle();
    });
    assert.equal(f.state.handoffCalls, 1);

    await act(async () => {
      webView.props.onMessage({
        nativeEvent: {
          data: 'afilli:retry-web-handoff',
          url: handoffPageUrl,
        },
      });
      await settle();
    });

    assert.equal(f.state.handoffCalls, 2);
    const retriedUrl = new URL(nodeByTestId(tree, 'web-purchase-webview').props.source.uri);
    assert.equal(retriedUrl.searchParams.get('destination'), 'book_promotion');
    assert.equal(retriedUrl.searchParams.get('bookId'), 'book-42');
    assert.equal(retriedUrl.hash, '#handoff=fresh-code');
  } finally {
    await act(async () => tree.unmount());
  }
});

test('Android hardware back exits to the previous app screen even with an open WebView', async () => {
  const f = fixture(['first-code']);
  const tree = await mount(f);
  try {
    assert.equal(typeof f.state.hardwareBack, 'function');
    await act(async () => {
      assert.equal(f.state.hardwareBack(), true);
    });
    assert.equal(f.state.routerBacks, 1);
    assert.deepEqual(f.state.replacements, []);
    assert.doesNotMatch(source, /onNavigationStateChange|webView\.current\?\.goBack/);
    assert.match(bookPromotion, /router\.push\(\{ pathname: '\/web-purchase', params: \{ kind: 'book_promotion', bookId \} \}\)/);
  } finally {
    await act(async () => tree.unmount());
  }
});
