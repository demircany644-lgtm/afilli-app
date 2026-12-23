import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { getAdminMenuColumnCount, getResponsiveContentFrame, TABLET_CONTENT_MAX_WIDTH } from '../lib/responsive-layout.ts';
import { getBottomNavigationLayout } from '../lib/bottom-navigation.ts';

const require = createRequire(import.meta.url);
const withAndroidRotatableLayout = require('../plugins/with-android-rotatable-layout.js');
const ts = require('typescript');

test('responsive content stays full-width on phones and readable on tablets', () => {
  for (const width of [320, 360, 390, 430, 600, 767]) {
    const frame = getResponsiveContentFrame(width);
    assert.equal(frame.width, width, `${width}px keeps its available width`);
    assert.equal(frame.centered, false);
  }

  for (const width of [768, 800, 1024, 1280, 1600]) {
    const frame = getResponsiveContentFrame(width);
    assert.equal(frame.width, Math.min(width, TABLET_CONTENT_MAX_WIDTH));
    assert.equal(frame.maxWidth, TABLET_CONTENT_MAX_WIDTH);
    assert.equal(frame.centered, true);
    assert.ok(frame.width <= width);
  }
});

test('native admin menu fits one or two phone columns and expands on tablets', () => {
  for (const [width, expected] of [[320, 1], [359, 1], [360, 2], [430, 2], [599, 2], [600, 3], [768, 3], [899, 3], [900, 4], [1280, 4]]) {
    assert.equal(getAdminMenuColumnCount(width), expected, `${width}px admin menu columns`);
  }

  const admin = readFileSync(new URL('../app/admin.tsx', import.meta.url), 'utf8');
  assert.match(admin, /useWindowDimensions\(\)/);
  assert.match(admin, /getAdminMenuColumnCount\(width\)/);
  assert.match(admin, /accessibilityRole="button" accessibilityLabel=\{\`\$\{label\}\. \$\{sub\}\`\}/);
  const menuActions = [
    'admin-go-tasks', 'admin-go-history', 'admin-go-accounts', 'admin-go-account-appeals',
    'admin-go-staff-appearance', 'admin-go-content', 'admin-go-reports', 'admin-go-video-reports',
    'admin-go-prohibited', 'admin-go-promotions', 'admin-go-visual-stories', 'admin-go-ai-bot',
    'admin-go-chat-rooms', 'admin-go-gifs', 'admin-go-premium', 'admin-go-subscriptions',
    'admin-go-store', 'admin-go-settings',
  ];
  for (const id of menuActions) {
    assert.ok(admin.includes(`testID: '${id}'`), `admin menu exposes ${id}`);
  }
  assert.match(admin, /o\.role === 'admin' \|\| o\.role === 'management' \|\| o\.role === 'superadmin'/);
  assert.match(admin, /o\.role === 'superadmin'/);
  assert.match(admin, /o\.role !== 'operator'/);
});

test('full-screen chat and video remain full bleed on wide tablets', () => {
  for (const width of [768, 1024, 1280, 1600]) {
    const frame = getResponsiveContentFrame(width, true);
    assert.equal(frame.width, width);
    assert.equal(frame.maxWidth, undefined);
    assert.equal(frame.centered, false);
  }
});

test('the Android-only manifest plugin permits rotation without changing iOS orientation', async () => {
  const appConfig = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8')).expo;
  assert.equal(appConfig.orientation, 'portrait', 'iOS keeps the existing global portrait setting');
  assert.ok(appConfig.plugins.includes('./plugins/with-android-rotatable-layout'));

  const config = withAndroidRotatableLayout({ mods: {} });
  const mod = {
    modResults: {
      manifest: {
        application: [{
          activity: [{
            $: {
              'android:name': 'com.afilli.app.MainActivity',
              'android:screenOrientation': 'portrait',
            },
          }],
        }],
      },
    },
  };

  const result = await config.mods.android.manifest(mod);
  assert.equal(
    result.modResults.manifest.application[0].activity[0].$['android:screenOrientation'],
    'unspecified',
  );
});

test('the root navigator applies a tablet frame without constraining immersive routes', () => {
  const source = readFileSync(new URL('../app/_layout.tsx', import.meta.url), 'utf8');
  assert.match(source, /getResponsiveContentFrame\(width,\s*fullscreenChat\s*\|\|\s*immersiveVideo\)/);
  assert.match(source, /width:\s*contentFrame\.width/);
});

test('the navigation bar centers on tablets and keeps its full phone width', () => {
  const source = readFileSync(new URL('../components/BottomNavigation.tsx', import.meta.url), 'utf8');
  assert.match(source, /const barWidth = layout\.barWidth/);
  assert.equal(getBottomNavigationLayout(390, 1, 24).barWidth, 344);
  assert.equal(getBottomNavigationLayout(1280, 1, 24).barWidth, 980);
  assert.match(source, /alignSelf:\s*'center'/);
  assert.match(source, /getBottomNavigationLabel\(item\.tab,\s*fontScale,\s*width\)/);
  assert.match(source, /router\.navigate\(item\.path\)/);
});

test('every native touch control in app routes and shared components declares its action', () => {
  const controlNames = new Set([
    'Pressable',
    'TouchableOpacity',
    'TouchableHighlight',
    'TouchableWithoutFeedback',
    'TouchableNativeFeedback',
    'Button',
  ]);
  const roots = [
    fileURLToPath(new URL('../app/', import.meta.url)),
    fileURLToPath(new URL('../components/', import.meta.url)),
  ];
  const sourceFiles = [];
  const controlsWithoutAction = [];

  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(entry.name)) sourceFiles.push(path);
    }
  };
  roots.forEach(walk);

  for (const path of sourceFiles) {
    const source = readFileSync(path, 'utf8');
    const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

    const visit = (node) => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const name = node.tagName.getText(file).split('.').at(-1);
        if (controlNames.has(name)) {
          const attributes = node.attributes.properties;
          const hasAction = attributes.some((attribute) =>
            ts.isJsxAttribute(attribute) &&
            ['onPress', 'onLongPress', 'onSubmitEditing', 'onRequestClose'].includes(attribute.name.getText(file)),
          );
          const receivesProps = attributes.some(ts.isJsxSpreadAttribute);
          if (!hasAction && !receivesProps) {
            const position = file.getLineAndCharacterOfPosition(node.getStart(file));
            controlsWithoutAction.push(`${path}:${position.line + 1} <${name}>`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }

  assert.ok(sourceFiles.length > 0, 'the app route and shared component inventory is available');
  assert.deepEqual(controlsWithoutAction, [], 'every native touch control has an action or receives its handler through props');
});
