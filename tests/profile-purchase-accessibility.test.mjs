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

const host = (name) => function Host({ children, ...props }) {
  return React.createElement(name, props, children);
};
const Icon = host('Icon');
Icon.glyphMap = {};
const routerCalls = [];
const theme = {
  magazine: {
    background: '#fff', card: '#eee', text: '#111', gold: '#a70',
    muted: '#777', border: '#ccc', input: '#ddd',
  },
  social: { foilDeep: '#754', foilMid: '#986' },
};
const mocks = {
  react: React,
  'react-native': {
    Image: host('Image'),
    Pressable: host('Pressable'),
    StyleSheet: { create: (styles) => styles, absoluteFill: {}, hairlineWidth: 1 },
    Text: host('Text'),
    View: host('View'),
  },
  '@/components/locale/LocalizedText': { LocalizedText: host('Text') },
  '@expo/vector-icons': { Feather: Icon, MaterialCommunityIcons: Icon },
  '@/hooks/useTheme': { makeStyles: (factory) => () => factory(theme), useTheme: () => theme },
  'expo-linear-gradient': { LinearGradient: host('LinearGradient') },
  'expo-router': { router: { push(route) { routerCalls.push(route); } } },
  '@/components/ui': { F: { semi: 'semi', serifBold: 'serifBold', med: 'medium', body: 'body' } },
  '@/components/bulletins/common': { mediaUrl: (value) => value },
  './kit': { GoldAvatar: host('GoldAvatar'), StatusLine: host('StatusLine') },
  './SocialRow': { OfficialInstagramIcon: host('OfficialInstagramIcon') },
  './ConnectionsSheet': { ConnectionsSheet: host('ConnectionsSheet') },
  './hooks': { compactCount: String },
  './StyledNickname': { StyledNickname: host('StyledNickname') },
  '@/components/ui/FullScreenImageViewer': { useImageViewer: () => ({ openImage() {} }) },
};

const source = readFileSync(new URL('../components/profile/ProfileHeader.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.React,
    esModuleInterop: true,
  },
}).outputText;
const componentModule = { exports: {} };
vm.runInNewContext(compiled, {
  module: componentModule,
  exports: componentModule.exports,
  require(name) {
    assert.ok(Object.hasOwn(mocks, name), `Unexpected ProfileHeader import: ${name}`);
    return mocks[name];
  },
}, { filename: 'components/profile/ProfileHeader.tsx' });

const ProfileHeader = componentModule.exports.ProfileHeader;
const ownProfile = (overrides = {}) => ({
  id: 'reader-1',
  nickname: 'Okur',
  handle: 'okur',
  avatar: null,
  cover: null,
  online: false,
  typing: false,
  lastSeen: null,
  bio: '',
  quote: null,
  writerBadges: [],
  purchasedWriterBadges: [],
  premium: false,
  popular: false,
  isAdmin: false,
  isMe: true,
  bookCount: 0,
  followersCount: 0,
  followingCount: 0,
  ...overrides,
});
const purchaseInfo = {
  plans: [{ id: 'vip-30', planKey: 'vip-30', tier: 'vip', name: 'VIP', priceTry: 245, durationDays: 30, features: [], enabled: true, sortOrder: 0 }],
  membership: null,
  scheduledMembership: null,
  payments: [],
  preferences: {},
  features: [],
  profilePrices: { afilliPremiumTry: 299, writerBadgeTry: 100, masterWriterBadgeTry: 150 },
  roomFeeTry: 1,
  roomDurationDays: 1,
};

async function renderProfile(profile, props = {}) {
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(ProfileHeader, {
      profile,
      actions: null,
      onBooks() {},
      purchaseInfo,
      ...props,
    }));
  });
  return renderer;
}

test('mobile profile hides product prices and displays a compact Web subscriptions action', async () => {
  const renderer = await renderProfile(ownProfile({
    premium: true,
    purchasedWriterBadges: ['writer', 'master'],
  }), {
    purchaseInfo: { ...purchaseInfo, membership: { tier: 'vip' } },
  });
  try {
    for (const testID of [
      'profile-purchase-afilli-premium',
      'profile-purchase-vip-membership',
      'profile-purchase-writer-badge',
      'profile-purchase-master-writer-badge',
    ]) {
      assert.equal(renderer.root.findAllByProps({ testID }).length, 0);
    }
    assert.match(JSON.stringify(renderer.toJSON()), /Afilli Premium hesabında etkin/);
    const action = renderer.root.findByProps({ testID: 'profile-open-web-subscriptions' });
    assert.equal(action.props.accessibilityRole, 'link');
    assert.match(action.props.accessibilityLabel, /Web sitesinde görüntüle/);
    assert.doesNotMatch(JSON.stringify(renderer.toJSON()), /₺299|₺245|Satın Al/);
  } finally {
    await act(async () => renderer.unmount());
  }
});

test('profile subscription action opens the authenticated Web purchase flow', async () => {
  routerCalls.length = 0;
  const renderer = await renderProfile(ownProfile());
  try {
    const action = renderer.root.findByProps({ testID: 'profile-open-web-subscriptions' });
    await act(async () => action.props.onPress());
    assert.equal(routerCalls.length, 1);
    assert.equal(routerCalls[0].pathname, '/web-purchase');
    assert.equal(routerCalls[0].params.kind, 'premium');
    const checkoutSource = readFileSync(new URL('../app/web-purchase.tsx', import.meta.url), 'utf8');
    assert.match(checkoutSource, /destination: 'premium'/);
    assert.match(checkoutSource, /<NativeWebView/);
  } finally {
    await act(async () => renderer.unmount());
  }
});

test('other readers do not see the owner-only subscription action', async () => {
  const renderer = await renderProfile(ownProfile({ isMe: false }));
  try {
    assert.equal(renderer.root.findAllByProps({ testID: 'profile-open-web-subscriptions' }).length, 0);
    assert.equal(renderer.root.findAllByProps({ testID: 'profile-purchase-options' }).length, 0);
  } finally {
    await act(async () => renderer.unmount());
  }
});

test('the main mobile Abonelikler shortcut opens the Web subscription page', () => {
  const home = readFileSync(new URL('../app/(tabs)/index.tsx', import.meta.url), 'utf8');
  const premium = readFileSync(new URL('../app/premium.tsx', import.meta.url), 'utf8');
  assert.match(home, /key: 'premium', label: 'Abonelikler', href: '\/web-purchase\?kind=premium'/);
  assert.match(premium, /testID="premium-web-purchase"[\s\S]*params: \{ kind: 'premium' \}/);
  assert.doesNotMatch(premium, /premium-web-chat-plans/);
});
