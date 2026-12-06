import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const config = JSON.parse(read('../app.json')).expo;

test('native opening screen uses the branded local asset in light and dark mode', () => {
  const plugin = config.plugins.find(value => Array.isArray(value) && value[0] === 'expo-splash-screen');
  assert.ok(plugin);
  assert.equal(plugin[1].image, './assets/images/splash-wordmark.png');
  assert.equal(plugin[1].imageWidth, 260);
  assert.equal(plugin[1].backgroundColor, '#210009');
  assert.equal(plugin[1].dark.image, plugin[1].image);
  assert.equal(plugin[1].dark.backgroundColor, plugin[1].backgroundColor);
  assert.equal(config.splash.image, plugin[1].image);
  const png = readFileSync(new URL('../assets/images/splash-wordmark.png', import.meta.url));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), 1024);
  assert.equal(png.readUInt32BE(20), 1024);
});

test('opening wordmark has the requested text without replacing the launcher icon or identity', () => {
  const svg = read('../assets/images/splash-wordmark.svg');
  assert.match(svg, />Afilli<\/text>/);
  assert.match(svg, />Kitabevi<\/text>/);
  assert.equal(config.icon, './assets/images/icon.png');
  assert.equal(config.android.package, 'com.afilli.app');
  assert.equal(config.version, '1.2.6');
});

test('font loading displays the same brand while preserving normal and error recovery paths', () => {
  const root = read('../app/_layout.tsx');
  assert.match(root, /SplashScreen\.preventAutoHideAsync\(\)/);
  assert.match(root, /if \(fontsLoaded \|\| fontError\) SplashScreen\.hideAsync\(\)/);
  assert.match(root, /if \(!fontsLoaded && !fontError\) return <StartupSplash \/>/);
  assert.match(root, /<AuthProvider>/);
  assert.match(root, /<RootLayoutNav \/>/);
  const screen = read('../components/StartupSplash.tsx');
  assert.match(screen, /accessibilityLabel="Afilli Kitabevi"/);
  assert.match(screen, /require\('\.\.\/assets\/images\/splash-wordmark\.png'\)/);
  assert.doesNotMatch(screen, /setTimeout|fetch\(/);
});
