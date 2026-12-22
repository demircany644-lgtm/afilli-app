import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');

async function sources(dir) {
  const entries = await readdir(new URL(dir, root), { withFileTypes: true });
  return (await Promise.all(entries.map(async (entry) => {
    const path = `${dir}/${entry.name}`;
    return entry.isDirectory() ? sources(path) : /\.tsx?$/.test(path) ? [[path, await read(path)]] : [];
  }))).flat();
}

test('no page, menu, profile, or component exposes wallet entry points or transaction controls', async () => {
  for (const [path, source] of [...await sources('app'), ...await sources('components')]) {
    assert.doesNotMatch(source, /cüzdan|bakiye|para yükle|para talep|Afilli gönder/i, path);
    assert.doesNotMatch(source, /['"`]\/wallet(?:-transfer)?(?:[/?#][^'"`]*)?['"`]/, path);
    assert.doesNotMatch(source, /use(?:CreateWallet|ClaimWallet|PurchaseWallet|PurchaseCoinPremiumPass|AdjustAdminWallet|CorrectAdminWalletTransfer|TransferAdminTreasury)/, path);
    assert.doesNotMatch(source, /premium-coin-pass|profile-wallet|admin-go-wallet|admin-go-treasury/, path);
  }
});

test('both historical wallet URLs are redirect-only and cannot request or mutate data', async () => {
  for (const path of ['app/wallet.tsx', 'app/wallet-transfer.tsx']) {
    const source = await read(path);
    assert.match(source, /<Redirect href="\/profile" \/>/);
    assert.doesNotMatch(source, /@workspace|useEffect|fetch|onPress|Text|View/);
  }
});

test('retired administrative components and transfer helpers are removed', async () => {
  for (const path of [
    'components/profile/AdminWalletManagement.tsx', 'components/profile/AdminTreasury.tsx',
    'lib/wallet-transfer-allowance.mjs', 'lib/wallet-transfer-allowance.d.mts',
  ]) {
    await assert.rejects(read(path), { code: 'ENOENT' });
  }
});

test('profile hides device-local shortcuts and retains profile content and actions', async () => {
  const profile = await read('app/(tabs)/profile.tsx');
  assert.doesNotMatch(profile, /wallet|balance/i);
  assert.doesNotMatch(profile, /LocalShelf|Bu cihazda|profile-local-/);
  for (const marker of ['profile-edit', 'profile-messages', '<ProfileTabs', '<OnlineVisibility']) {
    assert.ok(profile.includes(marker), marker);
  }
});

test('Premium leaves appearance choices free and displays previously acquired writer badges', async () => {
  const [premium, profileHeader, packageJson] = await Promise.all([
    read('app/premium.tsx'),
    read('components/profile/ProfileHeader.tsx'),
    read('package.json'),
  ]);
  assert.match(premium, /option\.choices\.map/);
  assert.match(premium, /purchasedWriterBadges\.includes\(badge\.key\)/);
  assert.match(premium, /görünüm seçenekleri herkese ücretsizdir/);
  assert.doesNotMatch(premium, /useGetWallet|walletCatalog|\.balance\b|coinPass|priceLabel|Cüzdanda|usePurchase/i);
  assert.doesNotMatch(premium, /useVerifyPremiumPurchase|useRestorePremiumPurchase|RevenueCat/i);
  assert.match(premium, /Google Play|App Store/i);
  assert.match(profileHeader, /pathname: '\/web-purchase'/);
  assert.doesNotMatch(packageJson, /react-native-purchases/);
  assert.match(premium, /<SectionLabel>Yazar başarıları<\/SectionLabel>/);
});

test('compiled legacy route components return Redirect to profile without device providers', () => {
  // Evaluate the actual route component, not a regex imitation of its result.
  // React/Router stubs isolate routing from device-only provider requirements.
  return Promise.all(['app/wallet.tsx', 'app/wallet-transfer.tsx'].map(async (path) => {
    const source = await read(path);
    const { outputText, diagnostics } = ts.transpileModule(source, {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
      reportDiagnostics: true,
    });
    assert.equal(diagnostics.length, 0);
    const Redirect = Symbol('Redirect');
    const exports = {};
    const require = (id) => {
      if (id === 'expo-router') return { Redirect };
      if (id === 'react/jsx-runtime') return { jsx: (type, props) => ({ type, props }) };
      throw new Error(`Unexpected dependency ${id}`);
    };
    new Function('require', 'exports', outputText)(require, exports);
    assert.deepEqual(exports.default(), { type: Redirect, props: { href: '/profile' } });
  }));
});
