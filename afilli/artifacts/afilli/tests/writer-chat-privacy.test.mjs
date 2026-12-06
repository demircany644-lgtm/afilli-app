import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import * as privacy from '../lib/writer-chat-privacy.ts';
import { AFILLI_CHAT_URL } from '../lib/writer-chat.ts';
import { isFullscreenChatPath } from '../lib/fullscreen-chat.ts';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

test('AFILLI home URL and disclosures explain guest, registration and existing-account access', () => {
  assert.equal(AFILLI_CHAT_URL, 'https://afili-sohbet.replit.app/');
  const copy = [privacy.WRITER_CHAT_PRIVACY_SUMMARY,
    ...privacy.WRITER_CHAT_PRIVACY_SECTIONS.map(s => s.text)].join(' ');
  assert.match(copy, /misafir girişi/);
  assert.match(copy, /kayıt olma/);
  assert.match(copy, /mevcut AFILLI hesabıyla giriş/);
  assert.match(copy, /Kitabevi oturumu otomatik aktarılmaz/);
  assert.doesNotMatch(copy, /Minnit/i);
});

test('Messages opens the AFILLI home in the existing full-screen route', () => {
  const messages = read('app/messages.tsx');
  assert.match(messages, /testID="messages-writer-chat" accessibilityRole="button" accessibilityLabel="AFILLI sohbeti"/);
  assert.match(messages, /accessibilityHint="AFILLI ana sayfasını tam ekran açar\."/);
  assert.match(messages, /go\('\/writer-chat'\)/);
  assert.match(messages, /testID="messages-writer-chat-info"[\s\S]*?go\('\/writer-chat-info'\)/);
  assert.match(read('app/profile-settings.tsx'), /label="AFILLI sohbeti bilgisi"[\s\S]*?go\('\/writer-chat-info'\)/);
  const chat = read('app/writer-chat.tsx');
  assert.equal((chat.match(/<Pressable\b/g) ?? []).length, 1, 'writer chat still has only its back action');
  assert.doesNotMatch(chat, /writer-chat-privacy|WRITER_CHAT_PRIVACY|writer-chat-info/);
  assert.equal(isFullscreenChatPath('/writer-chat'), true);
  assert.equal(isFullscreenChatPath('/writer-chat-info'), false);
  assert.equal(isFullscreenChatPath('/messages'), false);
});

test('native and web embeds load AFILLI directly without forwarding Kitabevi credentials', () => {
  const native = read('components/WriterChatFrame.tsx');
  const web = read('components/WriterChatFrame.web.tsx');
  assert.match(native, /const source = \{ uri: AFILLI_CHAT_URL \}/);
  assert.match(native, /source=\{source\}/);
  assert.match(web, /src=\{AFILLI_CHAT_URL\}/);
  for (const source of [native, web]) {
    assert.doesNotMatch(source, /useAuth|useCommunity|getToken|injectedJavaScript|Authorization|sharedCookiesEnabled/);
    assert.match(source, /AFILLI_CHAT_URL/);
  }
});

test('real info screen explains the AFILLI entry flow and opens the embedded route', async () => {
  const routes = [];
  const host = name => ({ children, ...props }) => React.createElement(name, props, children);
  const palette = { text: 'black', background: 'white', muted: 'gray', border: 'gray', card: 'white' };
  const mocks = {
    react: React,
    'react-native': {
      View: host('View'), Text: host('Text'), ScrollView: host('ScrollView'),
      StyleSheet: { create: styles => styles },
    },
    '@/hooks/useTheme': {
      useTheme: () => ({ magazine: palette }),
      makeStyles: factory => () => factory({ magazine: palette }),
    },
    '@/components/ui': { F: { body: 'body', semi: 'semi' } },
    '@/components/profile/kit': {
      FoilButton: host('Button'), MarbleBackground: () => null,
      TopBar: host('Header'),
    },
    '@/components/profile/hooks': { go: route => routes.push(route) },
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
    const rendered = JSON.stringify(renderer.toJSON());
    assert.match(rendered, /Misafir girişi, kayıt ve mevcut AFILLI hesabıyla giriş/);
    assert.doesNotMatch(rendered, /Minnit/);
    await act(async () => {
      renderer.root.findByProps({ testID: 'writer-chat-open' }).props.onPress();
    });
    assert.deepEqual(routes, ['/writer-chat']);
  } finally { await act(async () => renderer.unmount()); }
});
