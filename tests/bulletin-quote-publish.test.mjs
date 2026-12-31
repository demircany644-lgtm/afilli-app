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

const source = readFileSync(new URL('../components/bulletins/Composer.tsx', import.meta.url), 'utf8');
const host = name => function Host({ children, ...props }) {
  return React.createElement(name, props, children);
};
const palette = {
  background: '#111', card: '#222', text: '#eee', muted: '#aaa', danger: '#f55',
  border: '#555', gold: '#fc0',
};
const fixtureBook = {
  id: 'fixture-book',
  title: 'Fixture Book',
  cover: null,
  coverUrl: null,
  author: { id: 'fixture-author', nickname: 'Fixture Author' },
  chapters: [{ id: 'fixture-chapter', title: 'Fixture Chapter', status: 'published', html: '<p>Fixture excerpt</p>' }],
};

function fixture(replies) {
  const state = { replies: [...replies], createCalls: [], draftSaves: 0 };
  const mocks = {
    react: React,
    'react-native': {
      ActivityIndicator: host('ActivityIndicator'),
      Platform: { OS: 'android' },
      Pressable: host('Pressable'),
      ScrollView: host('ScrollView'),
      StyleSheet: { create: value => value },
      View: host('View'),
    },
    '@/components/locale/LocalizedText': { LocalizedText: host('Text') },
    '@/components/locale/LocalizedTextInput': { LocalizedTextInput: host('TextInput') },
    '@/hooks/useTheme': {
      makeStyles: make => () => make({ magazine: palette }),
      useTheme: () => ({ magazine: palette }),
    },
    '@expo/vector-icons': { Feather: host('Feather') },
    '@react-native-async-storage/async-storage': {
      __esModule: true,
      default: {
        getItem: async () => null,
        setItem: async () => { state.draftSaves += 1; },
        removeItem: async () => {},
      },
    },
    'expo-crypto': { randomUUID: () => 'fixture-client-id' },
    '@tanstack/react-query': { useQueryClient: () => ({ invalidateQueries: () => {} }) },
    '@workspace/api-client-react': {
      getAuthoredBook: async () => fixtureBook,
      useCreateBulletin: () => ({
        mutateAsync: async ({ data }) => {
          state.createCalls.push(data);
          const reply = state.replies.shift();
          if (reply instanceof Error) throw reply;
          return reply;
        },
      }),
      useUpdateBulletin: () => ({ mutateAsync: async () => ({}) }),
      getGetBulletinsQueryKey: () => ['bulletins'],
    },
    '@workspace/reader-core': { getReaderParagraphs: () => [{ path: 'p1', text: 'Fixture excerpt' }] },
    '@/components/ui': { F: { body: 'body', med: 'medium', semi: 'semibold', serifBold: 'serif' }, tap: () => {} },
    '@/context/AppContext': { useApp: () => ({ name: 'Fixture User' }) },
    '@/context/CommunityContext': {
      useCommunity: () => ({ userId: 'fixture-user', person: null, ready: true, error: null }),
    },
    '@/lib/bulletin-photos': {
      restoreBulletinPhotos: async photos => photos,
      uploadBulletinPhoto: async () => 'fixture-upload',
    },
    '@/components/bulletins/common': {
      Avatar: host('Avatar'),
      BookCover: host('BookCover'),
      Sheet: ({ visible, children, ...props }) => visible ? React.createElement('Sheet', props, children) : null,
      Btn: ({ label, ...props }) => React.createElement('Pressable', props, label),
      apiError: (_error, fallback) => fallback,
      goSignIn: () => {},
    },
    '@/components/bulletins/PhotoTools': { PhotoSourceSheet: () => null, PhotoPreview: () => null, MAX_PHOTOS: 4 },
    '@/components/bulletins/BookPicker': {
      BookPicker: ({ visible, onSelect }) => visible
        ? React.createElement('Pressable', { testID: 'fixture-book-select', onPress: () => onSelect(fixtureBook) }, 'Select fixture book')
        : null,
    },
    '@/components/bulletins/QuoteCard': { BulletinQuoteCard: host('BulletinQuoteCard') },
    '@/components/profile/StyledNickname': { StyledNickname: host('StyledNickname') },
    '@/lib/bulletin-publish-tracking': {},
  };
  const module = { exports: {} };
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React, esModuleInterop: true,
    },
  }).outputText;
  vm.runInNewContext(compiled, {
    module, exports: module.exports,
    require(name) {
      assert.ok(Object.hasOwn(mocks, name), `Unexpected Composer import: ${name}`);
      return mocks[name];
    },
  }, { filename: 'components/bulletins/Composer.tsx' });
  return { Composer: module.exports.Composer, state };
}

const nodeByTestId = (tree, testID) => tree.root.findAll(node => node.props.testID === testID)[0];
const settle = () => new Promise(resolve => setImmediate(resolve));
async function mount(f) {
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(f.Composer));
    await settle();
    await settle();
  });
  return tree;
}
async function press(tree, testID) {
  const node = nodeByTestId(tree, testID);
  assert.ok(node, `Expected visible control ${testID}`);
  await act(async () => {
    node.props.onPress();
    await settle();
  });
}
async function composeQuote(tree) {
  await press(tree, 'bulletin-composer-mode-menu');
  await press(tree, 'mode-quote');
  await press(tree, 'fixture-book-select');
  const quoteInput = nodeByTestId(tree, 'quote-card-text');
  assert.ok(quoteInput, 'Android composer displays the quote input');
  await act(async () => {
    quoteInput.props.onChangeText('Synthetic quote for the preview.');
    await settle();
  });
  assert.ok(nodeByTestId(tree, 'quote-card-preview'), 'Android composer displays the quote-card preview');
}

test('Android quote-card publish sends the app source after showing a synthetic preview', async () => {
  const f = fixture([{ id: 'fixture-bulletin', created: true }]);
  const tree = await mount(f);
  try {
    await composeQuote(tree);
    await settle();
    assert.equal(f.state.createCalls.length, 0, 'autosaving the draft does not call the publish API');
    assert.ok(f.state.draftSaves > 0, 'the quote remains saved as a local draft');

    await press(tree, 'composer-publish');

    assert.equal(f.state.createCalls.length, 1);
    assert.equal(f.state.createCalls[0].sourcePlatform, 'app');
    assert.deepEqual(JSON.parse(JSON.stringify(f.state.createCalls[0].quoteCard)), {
      chapterId: 'fixture-chapter',
      quote: 'Synthetic quote for the preview.',
    });
  } finally {
    await act(async () => tree.unmount());
  }
});

test('Android failed publishes retain the quote draft and retry with the same client ID', async () => {
  const f = fixture([new Error('connection lost'), { id: 'fixture-bulletin', created: false }]);
  const tree = await mount(f);
  try {
    await composeQuote(tree);
    await press(tree, 'composer-publish');
    assert.ok(nodeByTestId(tree, 'composer-message'), 'the failed publish remains visible');
    assert.ok(nodeByTestId(tree, 'quote-card-text'), 'the quote remains available for retry');

    await press(tree, 'composer-publish');
    assert.equal(f.state.createCalls.length, 2);
    assert.equal(f.state.createCalls[0].clientId, f.state.createCalls[1].clientId);
  } finally {
    await act(async () => tree.unmount());
  }
});
