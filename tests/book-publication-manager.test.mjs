import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const require = createRequire(import.meta.url), ts = require('typescript');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const host = name => function Host({ children, ...props }) { return React.createElement(name, props, children); };
let state, calls, options, failure;
const emptyState = () => ({ id: 'book', firstPublishedAt: '2026-01-01T12:00:00.000Z',
  publishedAt: '2026-01-01T12:00:00.000Z', removedAt: null, scheduledAt: null,
  totalPublishedSeconds: 90061, canRemove: true, canRepublish: false, moderationHidden: false, history: [] });
const mocks = {
  react: React,
  'react-native': Object.fromEntries(['ActivityIndicator', 'Modal', 'Pressable', 'Text', 'TextInput', 'View'].map(name => [name, host(name)])),
  '@/components/locale/LocalizedText': { LocalizedText: host('Text') },
  '@/components/locale/LocalizedTextInput': { LocalizedTextInput: host('TextInput') },
  'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, bottom: 24 }) },
  '@tanstack/react-query': { useQueryClient: () => ({ setQueryData: (_, value) => { state = value; }, invalidateQueries: async () => {} }) },
  '@workspace/api-client-react': {
    useGetAdminBookPublication: (_, opts) => { options = opts; return { data: state, isLoading: false, isError: false }; },
    getGetAdminBookPublicationQueryKey: id => ['/admin/books/' + id + '/publication'],
    useChangeAdminBookPublication: () => ({ isPending: false, mutateAsync: async input => {
      if (failure) throw failure;
      calls.push(input);
      return input.data.action === 'republish' ? { ...state, canRemove: true, canRepublish: false, removedAt: null }
        : input.data.action === 'schedule' ? { ...state, scheduledAt: input.data.scheduledFor }
          : input.data.action === 'cancel' ? { ...state, scheduledAt: null }
            : { ...state, canRemove: false, canRepublish: true, removedAt: '2026-12-01T12:00:00Z' };
    } }),
  },
  '@/hooks/useTheme': { useTheme: () => ({ magazine: { text: '#111', input: '#eee', card: '#fff', border: '#aaa', danger: '#b00', muted: '#777', background: '#fff' } }) },
  '@/components/profile/hooks': { actorRequest: id => ({ headers: { actor: id } }), scoped: (key, id) => [...key, id] },
  '@/components/KeyboardAwareScrollViewCompat': { KeyboardAwareScrollViewCompat: host('KeyboardScroll') },
  '@/components/ui': { F: { body: 'body', semi: 'semi', serifBold: 'serif' } },
};
const component = { exports: {} };
vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../components/BookPublicationManager.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
}).outputText, { module: component, exports: component.exports, require: name => {
  assert.ok(Object.hasOwn(mocks, name), `Unexpected import ${name}`); return mocks[name];
}, Date, console });
const { BookPublicationManager, parseBookRemovalLocalDate, BOOK_REMOVAL_REASONS } = component.exports;
const node = (tree, type, id) => tree.root.findAllByType(type).find(n => n.props.testID === id);
const press = async (tree, id) => { await act(async () => { node(tree, 'Pressable', id).props.onPress(); }); };
async function mount(overrides = {}) {
  state = { ...emptyState(), ...overrides }; calls = []; failure = null;
  let tree;
  await act(async () => { tree = TestRenderer.create(React.createElement(BookPublicationManager,
    { bookId: 'book', title: 'Örnek Kitap', userId: 'admin', live: true })); });
  return tree;
}
const close = async tree => { await act(async () => tree.unmount()); };

test('publication details are account-scoped and fetched only after opening', async () => {
  const tree = await mount();
  assert.equal(options.query.enabled, false);
  await press(tree, 'book-publication-open-book');
  assert.equal(options.query.enabled, true);
  assert.equal(options.query.queryKey.at(-1), 'admin');
  assert.equal(tree.root.findByType('Modal').props.visible, true);
  await close(tree);
});
test('all six removal reasons are selectable and a reason is mandatory', async () => {
  const tree = await mount(); await press(tree, 'book-publication-open-book');
  assert.equal(Object.keys(BOOK_REMOVAL_REASONS).length, 6);
  await press(tree, 'book-remove-now');
  assert.equal(calls.length, 0);
  assert.match(JSON.stringify(tree.toJSON()), /Önce bir kaldırma nedeni seçin/);
  for (const key of Object.keys(BOOK_REMOVAL_REASONS)) {
    await press(tree, 'book-removal-reason-' + key);
    assert.equal(node(tree, 'Pressable', 'book-removal-reason-' + key).props.accessibilityState.checked, true);
  }
  await close(tree);
});
test('immediate removal submits selected reason and optional explanation', async () => {
  const tree = await mount(); await press(tree, 'book-publication-open-book');
  await press(tree, 'book-removal-reason-copyright');
  await act(async () => node(tree, 'TextInput', 'book-removal-explanation').props.onChangeText('İzin açıklaması'));
  await press(tree, 'book-remove-now');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].data.action, 'remove'); assert.equal(calls[0].data.reason, 'copyright');
  assert.equal(calls[0].data.explanation, 'İzin açıklaması');
  assert.match(JSON.stringify(tree.toJSON()), /Kitap yayından kaldırıldı/);
  await close(tree);
});
test('scheduled removal converts a local date to an explicit UTC instant', async () => {
  const tree = await mount(); await press(tree, 'book-publication-open-book');
  await press(tree, 'book-removal-reason-other');
  await act(async () => node(tree, 'TextInput', 'book-removal-scheduled-for').props.onChangeText('2099-06-15 18:30'));
  await press(tree, 'book-schedule-removal');
  assert.equal(calls[0].data.action, 'schedule');
  assert.equal(calls[0].data.scheduledFor, new Date(2099, 5, 15, 18, 30).toISOString());
  await close(tree);
});
test('invalid calendar values, past dates and missing time cannot be scheduled', () => {
  for (const input of ['2099-02-30 12:00', '2099-13-01 12:00', '2099-01-01 24:00', '2020-01-01 12:00', '2099-01-01'])
    assert.throws(() => parseBookRemovalLocalDate(input));
});
test('removal plans can be cancelled without selecting a new removal reason', async () => {
  const tree = await mount({ scheduledAt: '2099-01-01T12:00:00Z' }); await press(tree, 'book-publication-open-book');
  await press(tree, 'book-cancel-removal');
  assert.equal(calls[0].data.action, 'cancel'); assert.equal(state.scheduledAt, null);
  await close(tree);
});
test('republish is available for removed books but respects separate moderation', async () => {
  const tree = await mount({ canRemove: false, canRepublish: true, removedAt: '2026-12-01T12:00:00Z' });
  await press(tree, 'book-publication-open-book'); await press(tree, 'book-republish');
  assert.equal(calls[0].data.action, 'republish'); assert.equal(state.removedAt, null);
  await close(tree);
  const blocked = await mount({ canRemove: false, canRepublish: true, moderationHidden: true });
  await press(blocked, 'book-publication-open-book');
  assert.equal(node(blocked, 'Pressable', 'book-republish').props.disabled, true);
  await close(blocked);
});
test('server rejection is shown instead of reporting a successful write', async () => {
  const tree = await mount(); await press(tree, 'book-publication-open-book');
  failure = { data: { error: 'Yetkiniz kaldırıldı.' } };
  await press(tree, 'book-removal-reason-other'); await press(tree, 'book-remove-now');
  assert.match(JSON.stringify(tree.toJSON()), /Yetkiniz kaldırıldı/);
  assert.equal(calls.length, 0);
  await close(tree);
});
