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
const viewport = { width: 320, fontScale: 1 };

const host = (name) => function Host({ children, ...props }) {
  return React.createElement(name, props, children);
};
const Icon = host('Icon');
Icon.glyphMap = {};
const routerCalls = [];
const alertCalls = [];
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
    Alert: { alert(...args) { alertCalls.push(args); } },
    Image: host('Image'),
    Pressable: host('Pressable'),
    StyleSheet: { create: (styles) => styles, absoluteFill: {}, hairlineWidth: 1 },
    Text: host('Text'),
    View: host('View'),
    useWindowDimensions: () => viewport,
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

test('Switch Access reaches all four owner purchase cards in product order with complete details', async () => {
  const renderer = await renderProfile(ownProfile());
  try {
    const cards = purchaseCards(renderer);
    const expectedCards = [
      { id: 'profile-purchase-afilli-premium', title: 'Afilli Premium Üyelik', status: '30 günlük üyelik', amount: 299 },
      { id: 'profile-purchase-vip-membership', title: 'VIP Üyelik', status: '30 günlük sohbet üyeliği', amount: 245 },
      { id: 'profile-purchase-writer-badge', title: 'Yazar Rozeti', status: 'Kalıcı profil rozeti', amount: 100 },
      { id: 'profile-purchase-master-writer-badge', title: 'Usta Yazar Rozeti', status: 'Kalıcı profil rozeti', amount: 150 },
    ];
    assert.deepEqual(cards.map((card) => card.props.testID), [
      ...expectedCards.map((card) => card.id),
    ]);
    assert.deepEqual(cards.map((card) => card.props.accessible), [true, true, true, true]);
    assert.deepEqual(cards.map((card) => card.props.accessibilityRole), ['button', 'button', 'button', 'button']);
    assert.deepEqual(cards.map((card) => card.props.accessibilityLanguage), ['tr-TR', 'tr-TR', 'tr-TR', 'tr-TR']);
    for (const [index, expected] of expectedCards.entries()) {
      const label = cards[index].props.accessibilityLabel;
      assert.ok(label.startsWith(`${expected.title}.`), `Card ${index + 1} announces its product`);
      assert.ok(label.includes(expected.status), `${expected.title} announces its status`);
      assert.ok(label.includes(`Fiyat: ${expectedMoney(expected.amount)}`), `${expected.title} announces its price`);
      assert.ok(label.includes('IBAN ve dekontla Web ödeme sayfasından satın al'), `${expected.title} announces its action`);
    }
  } finally {
    await act(async () => renderer.unmount());
  }
});

test('each unowned purchase card opens its matching Web IBAN checkout without starting a payment', async () => {
  routerCalls.length = 0;
  const renderer = await renderProfile(ownProfile());
  const expectedProducts = [
    'afilli_premium',
    'vip_membership',
    'writer_badge_writer',
    'writer_badge_master',
  ];

  try {
    const cards = purchaseCards(renderer);
    assert.equal(cards.length, expectedProducts.length);

    for (const [index, card] of cards.entries()) {
      await act(async () => card.props.onPress());
      assert.equal(routerCalls[index]?.pathname, '/web-purchase');
      assert.equal(routerCalls[index]?.params?.kind, 'profile_product');
      assert.equal(routerCalls[index]?.params?.product, expectedProducts[index]);
    }

    assert.equal(routerCalls.length, expectedProducts.length, 'each card should only navigate; no payment request is made here');
    const checkoutSource = readFileSync(new URL('../app/web-purchase.tsx', import.meta.url), 'utf8');
    for (const product of expectedProducts) {
      assert.ok(checkoutSource.includes(`'${product}'`), `${product} must be accepted by the Web purchase route`);
    }
  } finally {
    await act(async () => renderer.unmount());
  }
});

test('Switch Access purchase labels announce owned status and the correct available action', async () => {
  const renderer = await renderProfile(ownProfile({
    premium: true,
    purchasedWriterBadges: ['writer', 'master'],
  }), {
    purchaseInfo: { ...purchaseInfo, membership: { tier: 'vip' } },
  });
  try {
    const labels = purchaseCards(renderer).map((card) => card.props.accessibilityLabel);
    assert.match(labels[0], /Afilli Premium Üyelik\. Hesabında etkin\. Fiyat: ₺299\. Yönet\./);
    assert.match(labels[1], /VIP Üyelik\. Sohbet VIP etkin\. Fiyat: ₺245\. Yönet\./);
    assert.match(labels[2], /Yazar Rozeti\. Hesabında var\. Fiyat: ₺100\. Etkin\./);
    assert.match(labels[3], /Usta Yazar Rozeti\. Hesabında var\. Fiyat: ₺150\. Etkin\./);
  } finally {
    await act(async () => renderer.unmount());
  }
});

test('owned Premium and VIP cards open management while owned badges only report active access', async () => {
  routerCalls.length = 0;
  alertCalls.length = 0;
  const renderer = await renderProfile(ownProfile({
    premium: true,
    purchasedWriterBadges: ['writer', 'master'],
  }), {
    purchaseInfo: { ...purchaseInfo, membership: { tier: 'vip' } },
  });

  try {
    const cards = purchaseCards(renderer);
    assert.equal(cards.length, 4);

    for (const card of cards) {
      await act(async () => card.props.onPress());
    }

    assert.deepEqual(routerCalls, ['/premium', '/premium']);
    assert.deepEqual(alertCalls, [
      ['Yazar Rozeti', 'Bu hak hesabında etkin.'],
      ['Usta Yazar Rozeti', 'Bu hak hesabında etkin.'],
    ]);
    assert.ok(routerCalls.every((route) => route !== '/web-purchase'));
    assert.equal(routerCalls.length, 2, 'owned cards must not open a purchase checkout');
  } finally {
    await act(async () => renderer.unmount());
  }
});

test('Switch Access announces loading and failed price information instead of stale amounts', async () => {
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

test('Other readers’ profiles do not expose purchase cards to Switch Access', async () => {
  const renderer = await renderProfile(ownProfile({ isMe: false }));
  try {
    assert.equal(purchaseCards(renderer).length, 0);
    assert.equal(renderer.root.findAllByProps({ testID: 'profile-purchase-options' }).length, 0);
  } finally {
    await act(async () => renderer.unmount());
  }
});

test('purchase cards wrap by viewport and keep visible product, status, and price text scalable', async () => {
  const renderer = await renderProfile(ownProfile());
  try {
    for (const [width, fontScale, expectedBasis] of [
      [320, 1, '100%'],
      [390, 1, '48%'],
      [390, 2, '100%'],
      [600, 2, '31%'],
      [768, 2, '23%'],
    ]) {
      viewport.width = width;
      viewport.fontScale = fontScale;
      await act(async () => renderer.update(React.createElement(ProfileHeader, {
        profile: ownProfile(),
        actions: null,
        onBooks() {},
        purchaseInfo,
      })));

      const cards = purchaseCards(renderer);
      assert.equal(cards.length, 4);
      for (const card of cards) {
        const computedStyle = card.props.style({ pressed: false });
        assert.ok(computedStyle.some((style) => style?.flexBasis === expectedBasis));
        const texts = card.findAll((node) => node.type === 'Text');
        assert.ok(texts.length >= 4);
        assert.ok(texts.every((node) => node.props.allowFontScaling === true));
        assert.ok(texts.every((node) => node.props.numberOfLines === undefined));
      }
      const visibleText = cards[0].findAll((node) => node.type === 'Text')
        .map((node) => node.children.join(''))
        .join(' ');
      assert.match(visibleText, /Afilli Premium Üyelik/);
      assert.match(visibleText, /30 günlük üyelik/);
      assert.ok(visibleText.includes(expectedMoney(299)));
    }
  } finally {
    viewport.width = 320;
    viewport.fontScale = 1;
    await act(async () => renderer.unmount());
  }
});
