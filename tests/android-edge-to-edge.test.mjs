import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const read = (relativePath) => readFileSync(path.join(appRoot, relativePath), 'utf8');
const appConfig = JSON.parse(read('app.json'));
const appPackage = JSON.parse(read('package.json'));
const androidEdgeToEdgePlugin = require('../plugins/with-android-edge-to-edge.js');

function dependencyRange(name) {
  return appPackage.dependencies?.[name] ?? appPackage.devDependencies?.[name];
}

function satisfiesExpoRange(version, range) {
  const match = /^([~^]?)(\d+)\.(\d+)\.(\d+)$/.exec(range);
  if (!match) return version === range;
  const [, operator, major, minor, patch] = match;
  const [actualMajor, actualMinor, actualPatch] = version.split('.').map(Number);
  const expected = [Number(major), Number(minor), Number(patch)];
  const actual = [actualMajor, actualMinor, actualPatch];
  const sameMajor = actual[0] === expected[0];
  const sameMinor = sameMajor && actual[1] === expected[1];
  const isAtLeastExpected = actual[2] >= expected[2];

  if (operator === '~') return sameMinor && isAtLeastExpected;
  if (operator === '^' && expected[0] === 0) {
    return expected[1] === 0
      ? actual[0] === 0 && actual[1] === 0 && actual[2] >= expected[2]
      : sameMinor && isAtLeastExpected;
  }
  if (operator === '^') {
    return sameMajor && (actual[1] > expected[1] || (actual[1] === expected[1] && isAtLeastExpected));
  }
  return version === range;
}

function sourceFiles(directory) {
  return readdirSync(path.join(appRoot, directory), { withFileTypes: true }).flatMap((entry) => {
    const relativePath = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(relativePath);
    return /\.(?:[cm]?[jt]sx?)$/.test(entry.name) ? [relativePath] : [];
  });
}

test('Android config keeps platform identity and does not disable edge-to-edge', () => {
  assert.equal(appConfig.expo.android.package, 'com.afilli.app');
  assert.notEqual(appConfig.expo.android.edgeToEdgeEnabled, false);
  assert.ok(appConfig.expo.plugins.includes('./plugins/with-android-edge-to-edge'));
  assert.equal(
    appConfig.expo.plugins.filter(
      (plugin) => (Array.isArray(plugin) ? plugin[0] : plugin) === 'expo-build-properties',
    ).length,
    1,
  );
});

test('the Android edge-to-edge Gradle flag is explicitly enabled without duplicates', () => {
  const properties = [
    { type: 'property', key: 'edgeToEdgeEnabled', value: 'false' },
    { type: 'property', key: 'unrelatedProperty', value: 'kept' },
  ];
  const result = androidEdgeToEdgePlugin.ensureEdgeToEdgeEnabled(properties);

  assert.deepEqual(result, [
    { type: 'property', key: 'edgeToEdgeEnabled', value: 'true' },
    { type: 'property', key: 'unrelatedProperty', value: 'kept' },
  ]);

  androidEdgeToEdgePlugin.ensureEdgeToEdgeEnabled(result);
  assert.equal(result.filter((property) => property.key === 'edgeToEdgeEnabled').length, 1);
});

test('Android release enables R8 and unused-resource shrinking', () => {
  const buildProperties = appConfig.expo.plugins.find(
    (plugin) => Array.isArray(plugin) && plugin[0] === 'expo-build-properties',
  )?.[1]?.android;

  assert.equal(buildProperties?.enableMinifyInReleaseBuilds, true);
  assert.equal(buildProperties?.enableShrinkResourcesInReleaseBuilds, true);
});

test('the root provides safe-area measurements and configures status-bar icons only', () => {
  const layout = read('app/_layout.tsx');
  assert.match(layout, /<SafeAreaProvider>/);
  const statusBar = layout.match(/<StatusBar\b[^>]*\/>/s)?.[0];
  assert.ok(statusBar, 'the root status bar component must remain present');
  assert.match(statusBar, /\bstyle=/);
  assert.doesNotMatch(statusBar, /\bbackgroundColor=/);
});

test('native bottom navigation stays above the Android navigation area', () => {
  const navigation = read('components/BottomNavigation.tsx');
  assert.match(navigation, /const bottom = Platform\.OS === 'web' \? 34 : insets\.bottom/);
  assert.match(navigation, /paddingBottom: bottom \+ BOTTOM_NAV_DIMENSIONS\.bottomOffset/);
});

test('shared native headers apply the top safe-area inset', () => {
  for (const file of [
    'components/ui.tsx',
    'components/profile/kit.tsx',
    'components/bulletins/TopBar.tsx',
    'components/TabTitle.tsx',
  ]) {
    const source = read(file);
    assert.match(source, /useSafeAreaInsets/);
    assert.match(source, /paddingTop/);
    assert.match(source, /\b(?:insets|ins)\.top\b|paddingTop:\s*top\b/);
  }
});

test('Afilli-owned Android-facing source does not call deprecated Window APIs', () => {
  const deprecatedWindowApi =
    /\b(?:setStatusBarColor|setNavigationBarColor)\s*\(|\bLAYOUT_IN_DISPLAY_CUTOUT_MODE_(?:DEFAULT|SHORT_EDGES)\b/;
  const files = ['app', 'components', 'plugins'].flatMap(sourceFiles);
  const violations = files.filter((file) => deprecatedWindowApi.test(read(file)));
  assert.deepEqual(violations, []);
});

test('native build and inset packages match the installed Expo SDK matrix', () => {
  const expoPackagePath = require.resolve('expo/package.json', { paths: [appRoot] });
  const bundledModules = JSON.parse(readFileSync(
    path.join(path.dirname(expoPackagePath), 'bundledNativeModules.json'),
    'utf8',
  ));

  for (const name of [
    'expo-build-properties',
    'expo-image-picker',
    'expo-status-bar',
    'react-native-safe-area-context',
    'react-native',
  ]) {
    const packagePath = require.resolve(`${name}/package.json`, { paths: [appRoot] });
    const installedVersion = JSON.parse(readFileSync(packagePath, 'utf8')).version;
    assert.ok(
      satisfiesExpoRange(installedVersion, bundledModules[name]),
      `${name}@${installedVersion} must satisfy this app's Expo SDK range ${bundledModules[name]}`,
    );
    assert.ok(dependencyRange(name), `${name} must be declared directly`);
  }
});

test('the installed Android crop activity uses edge-to-edge window insets', () => {
  const pickerPackagePath = require.resolve('expo-image-picker/package.json', { paths: [appRoot] });
  const cropActivityPath = path.join(
    path.dirname(pickerPackagePath),
    'android/src/main/java/expo/modules/imagepicker/ExpoCropImageActivity.kt',
  );
  const cropActivity = readFileSync(cropActivityPath, 'utf8');
  assert.match(cropActivity, /WindowCompat\.enableEdgeToEdge\(this\)/);
  assert.match(cropActivity, /WindowInsetsCompat\.Type\.systemBars\(\)/);
  assert.match(cropActivity, /setOnApplyWindowInsetsListener/);
});
