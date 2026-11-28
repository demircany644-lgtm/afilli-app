import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import * as privacy from '../lib/writer-chat-privacy.ts';
import { isFullscreenChatPath } from '../lib/fullscreen-chat.ts';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

test('official links and disclosures distinguish Minnit from Afilli private messages', () => {
  assert.equal(privacy.MINNIT_PRIVACY_URL, 'https://minnit.chat/privacy.html');
  assert.equal(privacy.MINNIT_COOKIE_INFO_URL, 'https://docs.minnit.chat/third-party-cookies');
  const copy = [privacy.WRITER_CHAT_PRIVACY_SUMMARY,
    ...privacy.WRITER_CHAT_PRIVACY_SECTIONS.map(s => s.text)].join(' ');
  assert.match(copy, /Minnit oturumu Afilli hesabından ayrıdır/);
  assert.match(copy, /mesajlar Minnit hizmetinde işlenir/);
  assert.match(copy, /çerezler veya yerel depolama/);
  assert.match(copy, /otomatik aktarmaz/);
  assert.match(copy, /silmek Minnit hesabını otomatik silmez/);
  assert.doesNotMatch(copy, /\b\d+\s*(gün|ay|yıl|saat)\b/);
});

test('both existing entry points expose information without altering full-screen chat', () => {
  assert.match(read('app/messages.tsx'), /testID="messages-writer-chat-info"[\s\S]*?go\('\/writer-chat-info'\)/);
  assert.match(read('app/profile-settings.tsx'), /testID="settings-writer-chat-info"[\s\S]*?go\('\/writer-chat-info'\)/);
  const chat = read('app/writer-chat.tsx');
  assert.equal((chat.match(/<Pressable\b/g) ?? []).length, 1, 'writer chat still has only its back action');
  assert.doesNotMatch(chat, /writer-chat-privacy|WRITER_CHAT_PRIVACY|writer-chat-info/);
  assert.equal(isFullscreenChatPath('/writer-chat'), true);
  assert.equal(isFullscreenChatPath('/writer-chat-info'), false);
  assert.equal(isFullscreenChatPath('/messages'), false);
});

test('embedded room remains static and does not accept Afilli account credentials', () => {
  const config = read('lib/writer-chat.ts');
  assert.doesNotMatch(config, /useAuth|useCommunity|getToken|process\.env|ssoToken|jwt|Bearer|encodeURIComponent/);
  for (const filename of ['components/WriterChatFrame.tsx', 'components/WriterChatFrame.web.tsx']) {
    const frame = read(filename);
    assert.doesNotMatch(frame, /useAuth|useCommunity|getToken|injectedJavaScript|Authorization|sharedCookiesEnabled/);
    assert.match(frame, /WRITER_CHAT_(HTML|URL)/);
  }
});

test('real info screen renders without loading Minnit and opens only explicit official links', async () => {
  const opened = [];
  let failOpen = false;
  const host = name => ({ children, ...props }) => React.createElement(name, props, children);
  const palette = { text: 'black', background: 'white', muted: 'gray', border: 'gray', card: 'white' };
  const mocks = {
    react: React,
    'react-native': {
      View: host('View'), Text: host('Text'), ScrollView: host('ScrollView'),
      StyleSheet: { create: styles => styles },
      Linking: { openURL: async url => { opened.push(url); if (failOpen) throw new Error('synthetic failure'); } },
    },
    '@/hooks/useTheme': {
      useTheme: () => ({ magazine: palette }),
      makeStyles: factory => () => factory({ magazine: palette }),
    },
    '@/components/ui': { F: { body: 'body', semi: 'semi' } },
    '@/components/profile/kit': {
      FoilButton: host('Button'), MarbleBackground: () => null,
      Notice: host('Notice'), TopBar: host('Header'),
    },
    '@/lib/writer-chat-privacy': privacy,
  };
  const module = { exports: {} };
  const code = ts.transpileModule(read('app/writer-chat-info.tsx'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.React, esModuleInterop: true,
  } }).outputText;
  vm.runInNewContext(code, { module, exports: module.exports, require: name => {
    assert.ok(Object.hasOwn(mocks, name), `Unexpected service import: ${name}`);
    return mocks[name];
  } });
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(module.exports.default)); });
  try {
    assert.deepEqual(opened, [], 'no provider request before user opens a link');
    assert.match(JSON.stringify(renderer.toJSON()), /Minnit oturumu Afilli hesabından ayrıdır/);
    const policy = renderer.root.findByProps({ testID: 'writer-chat-policy' });
    await act(async () => { policy.props.onPress(); });
    assert.deepEqual(opened, [privacy.MINNIT_PRIVACY_URL]);
    await act(async () => {
      renderer.root.findByProps({ testID: 'writer-chat-cookies' }).props.onPress();
    });
    assert.deepEqual(opened, [privacy.MINNIT_PRIVACY_URL, privacy.MINNIT_COOKIE_INFO_URL]);
    failOpen = true;
    await act(async () => { policy.props.onPress(); });
    assert.match(renderer.root.findByType('Notice').props.text, /Bağlantı açılamadı/);
  } finally { await act(async () => renderer.unmount()); }
});
