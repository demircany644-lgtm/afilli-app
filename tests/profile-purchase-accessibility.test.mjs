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
    Alert: { alert() {} },
    Image: host('Image'),
    Pressable: host('Pressable'),
    StyleSheet: { create: (styles) => styles, absoluteFill: {}, hairlineWidth: 1 },
    Text: host('Text'),
    View: host('View'),
  },
  '@expo/vector-icons': { Feather: Icon, MaterialCommunityIcons: Icon },
  '@/hooks/useTheme': { makeStyles: (factory) => () => factory(theme), useTheme: () => theme },
  'expo-linear-gradient': { LinearGradient: host('LinearGradient') },
  'expo-router': { router: { push() {} } },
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
const expectedMoney = (amount) => new Intl.NumberFormat('tr-TR', {
  style: 'currency', currency: 'TRY', maximumFractionDigits: 0,
}).format(amount);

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

function purchaseCards(renderer) {
  return renderer.root.findAll((node) => typeof node.type === 'string'
    && /^profile-purchase-(afilli-premium|vip-membership|writer-badge|master-writer-badge)$/.test(node.props.testID ?? ''));
}

test('Profile purchase cards expose Turkish VoiceOver labels in the expected order with live prices', async () => {
  const renderer = await renderProfile(ownProfile());
  try {
    const cards = purchaseCards(renderer);
    assert.deepEqual(cards.map((card) => card.props.testID), [
      'profile-purchase-afilli-premium',
      'profile-purchase-vip-membership',
      'profile-purchase-writer-badge',
      'profile-purchase-master-writer-badge',
    ]);
    assert.deepEqual(cards.map((card) => card.props.accessible), [true, true, true, true]);
    assert.deepEqual(cards.map((card) => card.props.accessibilityRole), ['button', 'button', 'button', 'button']);
    assert.deepEqual(cards.map((card) => card.props.accessibilityLanguage), ['tr-TR', 'tr-TR', 'tr-TR', 'tr-TR']);
    assert.ok(cards[0].props.accessibilityLabel.includes('Afilli Premium Üyelik'));
    assert.ok(cards[0].props.accessibilityLabel.includes('30 günlük üyelik'));
    assert.ok(cards[0].props.accessibilityLabel.includes(expectedMoney(299)));
    assert.ok(cards[1].props.accessibilityLabel.includes('30 günlük sohbet üyeliği'));
    assert.ok(cards[1].props.accessibilityLabel.includes(expectedMoney(245)));
    assert.ok(cards[2].props.accessibilityLabel.includes('Kalıcı profil rozeti'));
    assert.ok(cards[2].props.accessibilityLabel.includes(expectedMoney(100)));
    assert.ok(cards[3].props.accessibilityLabel.includes(expectedMoney(150)));
    assert.ok(cards.every((card) => card.props.accessibilityLabel.includes('IBAN ve dekontla Web ödeme sayfasından satın al')));
  } finally {
    await act(async () => renderer.unmount());
  }
});

test('VoiceOver purchase labels announce owned status and the correct available action', async () => {
  const renderer = await renderProfile(ownProfile({
    premium: true,
    purchasedWriterBadges: ['writer', 'master'],
  }), {
    purchaseInfo: { ...purchaseInfo, membership: { tier: 'vip' } },
  });
  try {
    const labels = purchaseCards(renderer).map((card) => card.props.accessibilityLabel);
    assert.match(labels[0], /Afilli Premium Üyelik\. Hesabında etkin\. Yönet\./);
    assert.match(labels[1], /VIP Üyelik\. Sohbet VIP etkin\. Yönet\./);
    assert.match(labels[2], /Yazar Rozeti\. Hesabında var\. Etkin\./);
    assert.match(labels[3], /Usta Yazar Rozeti\. Hesabında var\. Etkin\./);
  } finally {
    await act(async () => renderer.unmount());
  }
});

test('VoiceOver announces loading and failed price information instead of stale amounts', async () => {
  for (const props of [
    { purchaseInfo: null, loading: true },
    { purchaseInfo: null, failed: true },
  ]) {
    const renderer = await renderProfile(ownProfile(), {
      purchaseInfo: props.purchaseInfo,
      purchaseInfoLoading: props.loading,
      purchaseInfoError: props.failed,
    });
    try {
      const label = purchaseCards(renderer)[0].props.accessibilityLabel;
      assert.ok(label.includes(props.loading ? 'Fiyat bilgisi yükleniyor' : 'Fiyat bilgisi alınamadı'));
      assert.ok(!label.includes(expectedMoney(299)));
    } finally {
      await act(async () => renderer.unmount());
    }
  }
});

test('Other readers’ profiles do not expose purchase cards to VoiceOver', async () => {
  const renderer = await renderProfile(ownProfile({ isMe: false }));
  try {
    assert.equal(purchaseCards(renderer).length, 0);
    assert.equal(renderer.root.findAllByProps({ testID: 'profile-purchase-options' }).length, 0);
  } finally {
    await act(async () => renderer.unmount());
  }
});
