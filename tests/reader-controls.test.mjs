import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const host = name => function Host({ children, ...props }) { return React.createElement(name, props, children); };
const palette = { ink: '#111', paper: '#fff', gold: '#ba8b36', muted: '#777', line: '#ddd' };
const mocks = {
  react: React,
  'react-native': {
    FlatList: host('FlatList'), Modal: host('Modal'), Platform: { OS: 'android' }, Pressable: host('Pressable'), View: host('View'),
    StyleSheet: { create: value => value, absoluteFill: {} }, useWindowDimensions: () => ({ width: 390, height: 844 }),
  },
  'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, bottom: 16 }) },
  '@/components/locale/LocalizedText': { LocalizedText: host('Text') },
  '@/hooks/useTheme': { makeStyles: () => () => ({}) },
  '@expo/vector-icons': { Feather: host('Feather') },
  '@/components/ui': { F: { body: 'body', semi: 'semi', serif: 'serif', serifBold: 'serif-bold' }, tap() {} },
  '@/components/writer/parts': { useWriterPalette: () => palette, writerPalette: () => palette },
};
const module = { exports: {} };
vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../components/writer/ReaderControls.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
}).outputText, { module, exports: module.exports, require: name => {
  assert.ok(Object.hasOwn(mocks, name), `Unexpected import ${name}`);
  return mocks[name];
}, console });

test('native reader exposes matching themes, typefaces, and spacing choices', async () => {
  const changes = [];
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(module.exports.ReaderControls, {
      chapters: [], currentId: null, disabled: false, fontSize: 17, surface: 'day', typeface: 'sans', lineSpacing: 1.65,
      reading: false, bookTitle: 'Test', onSelect: () => true, onFontChange() {}, onDetails() {},
      onSurfaceChange: value => changes.push(['surface', value]), onTypefaceChange: value => changes.push(['typeface', value]),
      onLineSpacingChange: value => changes.push(['spacing', value]),
    }));
  });
  const button = id => tree.root.findAll(node => node.props.testID === id)[0];
  assert.ok(button('reader-appearance'));
  await act(async () => button('reader-appearance').props.onPress());
  await act(async () => button('reader-surface-gold').props.onPress());
  await act(async () => button('reader-typeface-serif').props.onPress());
  await act(async () => button('reader-spacing-1.5').props.onPress());
  assert.deepEqual(changes, [['surface', 'gold'], ['typeface', 'serif'], ['spacing', 1.5]]);
  await act(async () => tree.unmount());
});

test('native published reader wires private highlights, chapter applause, and account ratings', () => {
  const screen = readFileSync(new URL('../app/authored-book/[id].tsx', import.meta.url), 'utf8');
  const interactions = readFileSync(new URL('../components/writer/ReaderDiscussion.tsx', import.meta.url), 'utf8');
  assert.match(screen, /useGetReaderBookRating/);
  assert.match(screen, /book-rating-\$\{value\}/);
  assert.match(screen, /useReaderHighlight/);
  assert.match(screen, /useChapterApplause/);
  assert.match(interactions, /para-highlight-/);
  assert.match(interactions, /chapter-applause/);
  assert.match(interactions, /archived-unhighlight-/);
});
