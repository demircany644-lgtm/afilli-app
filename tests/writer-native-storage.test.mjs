import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = readFileSync(new URL('../lib/writer-storage.ts', import.meta.url), 'utf8');
const storeSource = readFileSync(new URL('../lib/writer-store.ts', import.meta.url), 'utf8');
const syncSource = readFileSync(new URL('../lib/writer-sync.ts', import.meta.url), 'utf8');
const mediaSource = readFileSync(new URL('../lib/writer-media.ts', import.meta.url), 'utf8');
const hookSource = readFileSync(new URL('../components/writer/useWriterBook.ts', import.meta.url), 'utf8');
const coverCardSource = readFileSync(new URL('../components/writer/CoverCard.tsx', import.meta.url), 'utf8');
const cropSheetSource = readFileSync(new URL('../components/writer/CropSheet.tsx', import.meta.url), 'utf8');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const crypto = {
  randomUUID,
  CryptoDigestAlgorithm: { SHA256: 'sha256' },
  digestStringAsync: async (_, value) => createHash('sha256').update(value).digest('hex'),
};

function evaluate(sourceText, mocks, globals = {}) {
  const module = { exports: {} };
  vm.runInNewContext(
    ts.transpileModule(sourceText, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { module, exports: module.exports, require: name => {
      if (!(name in mocks)) throw new Error('Unexpected import: ' + name);
      return mocks[name];
    }, setTimeout, clearTimeout, setInterval, clearInterval, ...globals },
  );
  return module.exports;
}
function evaluateComponent(sourceText, mocks) {
  const module = { exports: {} };
  vm.runInNewContext(
    ts.transpileModule(sourceText, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText,
    { module, exports: module.exports, require: name => {
      if (!(name in mocks)) throw new Error('Unexpected import: ' + name);
      return mocks[name];
    }, console },
  );
  return module.exports;
}

// Model SDK 58's asynchronous native write, including File.move changing uri.
// No device files, production data or native modules are touched.
function fixture() {
  const files = new Map(), dirs = new Set(), legacy = new Map();
  const control = { failWrite: false, partialWrite: false, failMove: false, failCopy: false };
  const join = parts => parts.map(p => typeof p === 'string' ? p : p.uri).join('/');
  class Directory {
    constructor(...parts) { this.uri = join(parts); }
    get name() { return this.uri.split('/').at(-1); }
    get exists() { return dirs.has(this.uri); }
    create() {
      const parts = this.uri.split('/');
      for (let i = 1; i <= parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
    }
    list() {
      const parent = this.uri + '/';
      return [...dirs].filter(p => p.startsWith(parent) && !p.slice(parent.length).includes('/')).map(p => new Directory(p))
        .concat([...files.keys()].filter(p => p.startsWith(parent) && !p.slice(parent.length).includes('/')).map(p => new File(p)));
    }
  }
  class File {
    constructor(...parts) { this.uri = join(parts); }
    get name() { return this.uri.split('/').at(-1); }
    get exists() { return files.has(this.uri); }
    get size() { return files.get(this.uri)?.length ?? 0; }
    async write(bytes) {
      await new Promise(resolve => setImmediate(resolve));
      if (control.failWrite) throw new Error('disk full');
      files.set(this.uri, control.partialWrite ? bytes.slice(0, 10) : bytes);
    }
    async text() {
      if (!files.has(this.uri)) throw new Error('ENOENT');
      return files.get(this.uri);
    }
    async move(target) {
      await new Promise(resolve => setImmediate(resolve));
      if (control.failMove) throw new Error('rename failed');
      files.set(target.uri, files.get(this.uri)); files.delete(this.uri); this.uri = target.uri;
    }
    async copy(target) {
      await new Promise(resolve => setImmediate(resolve));
      if (control.failCopy) throw new Error('disk full while copying image');
      if (!files.has(this.uri)) throw new Error('ENOENT');
      files.set(target.uri, files.get(this.uri));
    }
    delete() { files.delete(this.uri); }
  }
  const asyncStorage = {
    getItem: async key => legacy.get(key) ?? null,
    removeItem: async key => { legacy.delete(key); },
    getAllKeys: async () => [...legacy.keys()],
  };
  const fileSystem = { Directory, File, Paths: { document: 'document' } };
  const mocks = {
    '@react-native-async-storage/async-storage': { default: asyncStorage, __esModule: true },
    'expo-file-system': fileSystem,
    'expo-crypto': crypto,
  };
  const loadStorage = () => evaluate(source, mocks).default;
  return { storage: loadStorage(), loadStorage, asyncStorage, fileSystem, files, legacy, control };
}
const key = 'afilli:writer:v1:book:reader_1:book-1';

function loadWriterMedia(filesystem, files, behavior = {}) {
  const uploaded = { body: null, requests: 0, puts: 0, completions: 0 };
  const mocks = {
    'react-native': { Platform: { OS: 'android' } },
    'expo-image-picker': {},
    'expo-image-manipulator': { manipulateAsync: async () => ({ uri: 'cache/processed-cover.jpg', width: 600, height: 900 }), SaveFormat: { JPEG: 'jpeg' } },
    'expo-file-system': filesystem,
    'expo-crypto': { randomUUID },
    'expo/fetch': { fetch: async (_url, options) => { uploaded.puts++; uploaded.body = options.body; return { ok: behavior.putOk !== false }; } },
    '@workspace/api-client-react': {
      requestWriterUpload: async () => { uploaded.requests++; if (behavior.failRequest) throw new Error('upload request temporarily failed'); if (behavior.requestImpl) return behavior.requestImpl(); return { uploadUrl: 'https://upload.invalid/signed', id: 'upload-id' }; },
      completeWriterUpload: async () => { uploaded.completions++; if (behavior.failComplete) throw new Error('upload completion temporarily failed'); return { url: '/api/writer-media/12345678-1234-1234-1234-123456789012' }; },
    },
  };
  return { media: evaluate(mediaSource, mocks), uploaded, files, behavior };
}

function loadWriterHook(store, media, owner, id, options = {}) {
  const hook = evaluate(hookSource, {
    react: React,
    'react-native': { AppState: options.appState ?? { addEventListener: () => ({ remove() {} }) } },
    'expo-crypto': crypto,
    '@workspace/api-client-react': {
      useSaveWriterBook: () => ({ mutateAsync: async () => ({}) }),
      usePatchWriterBook: () => ({ mutateAsync: async () => ({}) }),
      useChangeWriterPublication: () => ({ mutateAsync: async () => ({}) }),
    },
    '@/context/CommunityContext': { useCommunity: () => ({ userId: owner }) },
    '@/lib/writer-store': store,
    '@/lib/writer-sync': {
      adoptRemote: async () => null,
      deleteBook: async () => {},
      fetchRemote: async () => null,
      publicationAction: async () => {},
      pushBook: async () => 'clean',
      resolveConflict: async () => null,
    },
    '@/lib/writer-media': media,
    '@/components/bulletins/common': { apiError: (_error, fallback) => fallback, OFFLINE: 'Çevrimdışı.' },
    '@/lib/writer-text': { clockTR: () => 'şimdi', hasMeaningfulWriterContent: () => true },
  }, options.globals);
  let api;
  function Harness() {
    api = hook.useWriterBook(owner, id, options.offline ?? true);
    return null;
  }
  return { Harness, get api() { return api; } };
}

test('offline local cover survives process restart and uploads from its durable file', async () => {
  const { storage, loadStorage, fileSystem, files } = fixture();
  files.set('cache/processed-cover.jpg', 'processed cover bytes');
  const beforeRestart = loadWriterMedia(fileSystem, files);
  const cover = await beforeRestart.media.renderCover('cache/source-cover.jpg', 1200, 1800, { rotation: 0, zoom: 1, dx: 0, dy: 0 });
  assert.ok(files.has(cover.uri), 'processed cover is copied to persistent device storage');
  await storage.setItem(key, JSON.stringify({ coverLocal: cover, offline: true }));

  const afterRestart = loadWriterMedia(fileSystem, files);
  const reloadedRecord = JSON.parse(await loadStorage().getItem(key));
  const restoredCover = await afterRestart.media.restoreImage(reloadedRecord.coverLocal);
  assert.equal(restoredCover.uri, cover.uri, 'the saved cover reference still points to the same image');
  assert.equal(await afterRestart.media.uploadImage(restoredCover, 'reader_1'), '/api/writer-media/12345678-1234-1234-1234-123456789012');
  assert.equal(afterRestart.uploaded.body.uri, cover.uri, 'upload reads bytes from the restored device file');
});

test('native save waits for asynchronous bytes before verification and commit', async () => {
  const { storage, files } = fixture();
  await storage.setItem(key, 'Türkçe bölüm metni');
  assert.equal(await storage.getItem(key), 'Türkçe bölüm metni');
  assert.equal(files.size, 1, 'moving the temporary File must not delete the committed file');
  assert.ok([...files.keys()][0].endsWith('.json'));
});
for (const mode of ['failWrite', 'partialWrite', 'failMove']) {
  test(`${mode} preserves the last acknowledged manuscript`, async () => {
    const { storage, control, files } = fixture();
    await storage.setItem(key, 'önceki tam kitap');
    control[mode] = true;
    await assert.rejects(storage.setItem(key, 'yeni kitap'));
    assert.equal(await storage.getItem(key), 'önceki tam kitap');
    assert.equal([...files.keys()].some(p => p.endsWith('.tmp')), false);
  });
}
test('deletion marker prevents resurrection from old AsyncStorage bytes', async () => {
  const { storage, legacy } = fixture();
  await storage.setItem(key, 'metin');
  await storage.removeItem(key);
  legacy.set(key, 'eski metin');
  assert.equal(await storage.getItem(key), null);
});
test('interrupted temporary generation is ignored, not treated as a committed book', async () => {
  const { storage, files } = fixture();
  await storage.setItem(key, 'korunan kitap');
  const folder = [...files.keys()][0].split('/').slice(0, -1).join('/');
  files.set(folder + '/9999999999999999-interrupted.tmp', 'partial');
  assert.equal(await storage.getItem(key), 'korunan kitap');
});
test('corrupt committed bytes fail explicitly without erasing data or falling back', async () => {
  const { storage, files, legacy } = fixture();
  await storage.setItem(key, 'korunan kitap');
  files.set([...files.keys()][0], '{broken');
  legacy.set(key, 'older snapshot');
  await assert.rejects(storage.getItem(key), /silinmedi/);
  assert.equal(files.size, 1);
  assert.equal(legacy.get(key), 'older snapshot');
});

async function verifyPendingWriterUpgrade({ seedAsyncStorage = false } = {}) {
  const { storage, loadStorage, legacy } = fixture();
  const owner = 'upgrade-owner';
  const id = 'upgrade-book';
  const localId = 'upgrade-local-book';
  const saveId = '4eaad9cc-a304-43a4-a488-842f47f5b833';
  const chapterId = 'a1cc87a7-7b46-4b30-a3aa-c07cf66a7ed4';
  const doc = {
    title: 'Sürüm güncellemesinden önceki taslak',
    description: 'Bekleyen çevrimdışı değişiklik.',
    genres: ['Roman'],
    ageRating: 'all',
    language: 'Türkçe',
    completion: 'ongoing',
    cover: null,
    chapters: [{
      id: chapterId,
      title: 'Bölüm 1',
      html: '<p>Eski sürümden taşınan metin.</p>',
      image: null,
      music: null,
      status: 'draft',
    }],
  };
  const storageKey = `afilli:writer:v1:book:${owner}:${id}`;
  const oldAppRecord = {
    v: 1,
    id,
    localId,
    owner,
    doc,
    version: 3,
    ackedVersion: 1,
    baseRevision: 1,
    cloud: true,
    publication: 'draft',
    publishedAt: null,
    localSavedAt: 1,
    cloudSavedAt: '2026-12-29T00:00:00.000Z',
    pending: {
      saveId,
      baseRevision: 1,
      snapshot: doc,
      version: 3,
      createdAt: 2,
    },
    conflict: null,
    coverLocal: null,
    lastError: 'Bağlantı yok.',
  };

  // This fixture represents a persisted v1 record from an earlier app build:
  // optional fields added later (editStamp, syncBase, source) are intentionally absent.
  const oldRecordBytes = JSON.stringify(oldAppRecord);
  if (seedAsyncStorage) legacy.set(storageKey, oldRecordBytes);
  else await storage.setItem(storageKey, oldRecordBytes);

  // A new module instance models the app process after an update. It sees the
  // same device storage but has no previous in-memory state.
  const updatedStorage = loadStorage();
  assert.equal(await updatedStorage.getItem(storageKey), oldRecordBytes);
  const updatedStore = evaluate(storeSource, {
    '@/lib/writer-storage': { default: updatedStorage, __esModule: true },
    'expo-crypto': crypto,
  });
  const restored = await updatedStore.readRecord(owner, id);
  assert.equal(JSON.stringify(restored.doc), JSON.stringify(doc), 'the full manuscript must survive storage migration');
  assert.equal(restored.doc.title, doc.title);
  assert.equal(restored.doc.chapters[0].html, doc.chapters[0].html);
  assert.equal(restored.pending.saveId, saveId);
  assert.equal(restored.pending.version, 3);
  assert.equal(restored.editStamp, '', 'older record fields should receive the current decoder defaults');
  if (seedAsyncStorage) assert.equal(legacy.get(storageKey), oldRecordBytes, 'reading does not discard the older copy before a safe replacement is committed');

  const saveRequests = [];
  const api = {
    async saveWriterBook(bookId, input) {
      saveRequests.push({ bookId, input });
      return {
        id: bookId,
        localId: input.localId,
        document: input.document,
        revision: 2,
        publication: 'draft',
        publishedAt: null,
        updatedAt: '2026-12-30T00:00:00.000Z',
      };
    },
  };
  const sync = evaluate(syncSource, {
    'expo-crypto': crypto,
    '@workspace/api-client-react': api,
    '@/lib/writer-store': updatedStore,
    '@/components/bulletins/common': { apiError: (_, fallback) => fallback, OFFLINE: 'Çevrimdışı.' },
    '@/lib/writer-text': { hasMeaningfulWriterContent: () => true },
  });

  assert.equal(await sync.pushBook(owner, id, () => true), 'saved');
  assert.equal(saveRequests.length, 1);
  assert.equal(saveRequests[0].bookId, id);
  assert.equal(saveRequests[0].input.saveId, saveId, 'the updated app must retry the already-persisted idempotency key');
  assert.equal(saveRequests[0].input.expectedRevision, 1);
  const acknowledged = await updatedStore.readRecord(owner, id);
  assert.equal(acknowledged.doc.title, doc.title);
  assert.equal(acknowledged.pending, null);
  assert.equal(acknowledged.ackedVersion, 3);
  assert.equal(acknowledged.baseRevision, 2);
  if (seedAsyncStorage) {
    assert.equal(legacy.has(storageKey), false, 'the successful file-backed write removes the old AsyncStorage copy');
    assert.equal(JSON.parse(await updatedStorage.getItem(storageKey)).pending, null, 'the acknowledged record is now served from file storage');
  }
  assert.equal(await sync.pushBook(owner, id, () => true), 'clean');
  assert.equal(saveRequests.length, 1, 'a completed retry must not submit the old pending save again');
}

test('previous app writer record survives a storage-module restart and reuses its pending save id', async () => {
  await verifyPendingWriterUpgrade();
});

test('older AsyncStorage writer record migrates with its full manuscript and pending save', async () => {
  await verifyPendingWriterUpgrade({ seedAsyncStorage: true });
});

test('writer library lists every old AsyncStorage draft under the correct owner after upgrade', async () => {
  const { legacy, loadStorage } = fixture();
  const oldDrafts = [
    { owner: 'upgrade-author-a', id: 'old-book-a1', title: 'A yazarı — ilk kitap', chapter: 'A yazarı — ilk bölüm', localSavedAt: 10 },
    { owner: 'upgrade-author-a', id: 'old-book-a2', title: 'A yazarı — ikinci kitap', chapter: 'A yazarı — ikinci bölüm', localSavedAt: 30 },
    { owner: 'upgrade-author-a', id: 'old-book-a3', title: 'A yazarı — üçüncü kitap', chapter: 'A yazarı — üçüncü bölüm', localSavedAt: 20 },
    { owner: 'upgrade-author-b', id: 'old-book-b1', title: 'B yazarı — ilk kitap', chapter: 'B yazarı — ilk bölüm', localSavedAt: 40 },
    { owner: 'upgrade-author-b', id: 'old-book-b2', title: 'B yazarı — ikinci kitap', chapter: 'B yazarı — ikinci bölüm', localSavedAt: 50 },
  ];
  for (const draft of oldDrafts) {
    const document = {
      title: draft.title,
      description: `Eski taslak ${draft.id}`,
      genres: ['Roman'],
      ageRating: 'all',
      language: 'Türkçe',
      completion: 'ongoing',
      cover: null,
      chapters: [{
        id: randomUUID(),
        title: 'Bölüm 1',
        html: `<p>${draft.chapter}</p>`,
        image: null,
        music: null,
        status: 'draft',
      }],
    };
    const record = {
      v: 1,
      id: draft.id,
      localId: `local-${draft.id}`,
      owner: draft.owner,
      doc: document,
      version: 1,
      ackedVersion: 0,
      baseRevision: 0,
      cloud: false,
      publication: 'draft',
      publishedAt: null,
      localSavedAt: draft.localSavedAt,
      cloudSavedAt: null,
      pending: null,
      conflict: null,
      coverLocal: null,
      lastError: null,
    };
    const key = `afilli:writer:v1:book:${draft.owner}:${draft.id}`;
    legacy.set(key, JSON.stringify(record));
  }

  // The updated storage/store instances must discover legacy AsyncStorage
  // keys even though no new file-backed generations exist yet.
  const updatedStorage = loadStorage();
  const updatedStore = evaluate(storeSource, {
    '@/lib/writer-storage': { default: updatedStorage, __esModule: true },
    'expo-crypto': crypto,
  });

  const authorA = await updatedStore.listRecords('upgrade-author-a');
  const authorB = await updatedStore.listRecords('upgrade-author-b');
  assert.equal(authorA.broken.length, 0);
  assert.equal(authorB.broken.length, 0);

  for (const [owner, listing] of [['upgrade-author-a', authorA], ['upgrade-author-b', authorB]]) {
    const expected = oldDrafts.filter(draft => draft.owner === owner);
    assert.equal(listing.records.length, expected.length, `${owner} must see every legacy draft`);
    const actualById = new Map(listing.records.map(record => [record.id, record]));
    assert.deepEqual([...actualById.keys()].sort(), expected.map(draft => draft.id).sort());
    for (const draft of expected) {
      const record = actualById.get(draft.id);
      assert.ok(record, `missing legacy draft ${draft.id}`);
      assert.equal(record.owner, owner);
      assert.equal(record.doc.title, draft.title);
      assert.equal(record.doc.chapters[0].html, `<p>${draft.chapter}</p>`);
    }
  }
  assert.ok(authorA.records.every(record => record.owner === 'upgrade-author-a'));
  assert.ok(authorB.records.every(record => record.owner === 'upgrade-author-b'));
});

test('failed cover copy and draft write never report success, preserve text, and allow retry', async () => {
  const { storage, fileSystem, files, control } = fixture();
  const owner = 'cover-owner';
  const id = 'cover-book';
  const store = evaluate(storeSource, {
    '@/lib/writer-storage': { default: storage, __esModule: true },
    'expo-crypto': crypto,
  });
  const doc = {
    title: 'Kitabım korunmalı',
    description: 'Kaydedilmiş açıklama',
    genres: ['Roman'],
    ageRating: 'all',
    language: 'Türkçe',
    completion: 'ongoing',
    cover: '/api/writer-media/old-cover',
    chapters: [{
      id: 'a1cc87a7-7b46-4b30-a3aa-c07cf66a7ed4',
      title: 'Bölüm 1',
      html: '<p>Depolama hatasında kaybolmaması gereken bölüm.</p>',
      image: null,
      music: null,
      status: 'draft',
    }],
  };
  await store.updateRecord(owner, id, () => store.newRecord(owner, id, 'cover-local-book', doc));
  files.set('cache/processed-cover.jpg', 'new processed cover bytes');

  const media = loadWriterMedia(fileSystem, files).media;
  const toasts = [];
  const host = name => function Host({ children, ...props }) { return React.createElement(name, props, children); };
  const Image = host('Image');
  Image.getSize = (_uri, success) => success(1200, 1800);
  const palette = { ink: '#111', paper: '#fff', gold: '#ba8b36', muted: '#777', line: '#ddd', cream: '#f8f0e0', deep: '#222', danger: '#b00', input: '#eee' };
  const Btn = ({ label, onPress, disabled, testID }) => React.createElement('Pressable', { onPress, disabled, testID }, label);
  const sharedMocks = {
    react: React,
    'react-native': {
      ActivityIndicator: host('ActivityIndicator'),
      AppState: { addEventListener: () => ({ remove() {} }) },
      Image,
      Modal: host('Modal'),
      Pressable: host('Pressable'),
      StyleSheet: { create: value => value },
      View: host('View'),
      Platform: { OS: 'android' },
    },
    '@/components/locale/LocalizedText': { LocalizedText: host('Text') },
    '@/hooks/useTheme': { makeStyles: () => () => ({}) },
    '@expo/vector-icons': { Feather: host('Feather') },
    '@/components/ui': { F: { body: 'body', med: 'med', semi: 'semi', serifBold: 'serif-bold' }, tap() {} },
    '@/components/writer/parts': {
      useWriterPalette: () => palette,
      writerPalette: () => palette,
      WriterCover: host('WriterCover'),
      useCoverUri: (_cover, localUri) => localUri ?? 'cache/current-cover.jpg',
      Banner: host('Banner'),
    },
    '@/components/bulletins/common': {
      Btn,
      Sheet: host('Sheet'),
      SheetRow: Btn,
      mediaUrl: value => value,
      apiError: (_error, fallback) => fallback,
      OFFLINE: 'Çevrimdışı.',
    },
    '@/components/profile/hooks': { scoped: key => key },
    '@/context/CommunityContext': { useCommunity: () => ({ ready: true, userId: owner }) },
    'expo-crypto': crypto,
    '@workspace/api-client-react': {
      useGetWriterPresets: () => ({ data: [], isLoading: false, isError: false, refetch: async () => {} }),
      getGetWriterPresetsQueryKey: () => ['writer-presets'],
      useSaveWriterBook: () => ({ mutateAsync: async () => ({}) }),
      usePatchWriterBook: () => ({ mutateAsync: async () => ({}) }),
      useChangeWriterPublication: () => ({ mutateAsync: async () => ({}) }),
    },
    '@/lib/writer-store': store,
    '@/lib/writer-sync': {
      adoptRemote: async () => null,
      deleteBook: async () => {},
      fetchRemote: async () => null,
      publicationAction: async () => {},
      pushBook: async () => 'clean',
      resolveConflict: async () => null,
    },
    '@/lib/writer-media': media,
    '@/lib/writer-text': {
      clockTR: () => 'şimdi',
      hasMeaningfulWriterContent: () => true,
    },
  };
  const cropSheet = evaluateComponent(cropSheetSource, sharedMocks);
  const components = evaluateComponent(coverCardSource, {
    ...sharedMocks,
    '@/components/writer/CropSheet': cropSheet,
  });
  const hook = evaluate(hookSource, sharedMocks);
  let api;
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(function CoverHarness() {
      api = hook.useWriterBook(owner, id, true);
      return api.rec ? React.createElement(components.CoverCard, { api, author: 'Yazar', offline: true, toast: message => toasts.push(message) }) : null;
    }));
    await new Promise(resolve => setImmediate(resolve));
  });
  const press = async testID => {
    const button = tree.root.findAll(node => node.props.testID === testID)[0];
    assert.ok(button, `missing button ${testID}`);
    await act(async () => { await button.props.onPress?.(); });
  };
  await press('cover-crop-open');
  assert.ok(tree.root.findByProps({ testID: 'cover-crop' }));

  control.failCopy = true;
  await press('crop-apply');
  assert.equal(toasts.length, 0, 'an image-copy error must not show the success toast');
  assert.match(JSON.stringify(tree.toJSON()), /disk full while copying image/);
  let saved = await store.readRecord(owner, id);
  assert.equal(saved.doc.title, doc.title);
  assert.equal(saved.doc.chapters[0].html, doc.chapters[0].html);
  assert.equal(saved.doc.cover, doc.cover);
  assert.equal(saved.coverLocal, null);

  control.failCopy = false;
  control.failWrite = true;
  await press('crop-apply');
  assert.equal(toasts.length, 0, 'a manuscript write error must not show the success toast');
  assert.match(api.storageError, /Cihaza kaydedilemedi/);
  assert.match(JSON.stringify(tree.toJSON()), /disk full/);
  assert.ok(tree.root.findByProps({ testID: 'cover-crop' }), 'the crop flow stays open so the user can retry');
  saved = await store.readRecord(owner, id);
  assert.equal(saved.doc.title, doc.title);
  assert.equal(saved.doc.chapters[0].html, doc.chapters[0].html);
  assert.equal(saved.doc.cover, doc.cover);
  assert.equal(saved.coverLocal, null, 'a cover is not recorded as saved if its manuscript write failed');

  control.failWrite = false;
  await press('crop-apply');
  assert.equal(toasts.length, 1, 'success is reported only after both cover and manuscript are saved');
  assert.equal(api.storageError, null, 'a successful retry clears the storage warning');
  assert.equal(tree.root.findAll(node => node.props.testID === 'cover-crop').length, 0, 'successful save closes the crop flow');
  saved = await store.readRecord(owner, id);
  assert.equal(saved.doc.title, doc.title);
  assert.equal(saved.doc.chapters[0].html, doc.chapters[0].html);
  assert.equal(saved.doc.cover, doc.cover);
  assert.ok(saved.coverLocal?.key, 'the retried cover reference is persisted');

  await act(async () => tree.unmount());
});

test('failed cover upload survives an app restart and retries the same durable image', async () => {
  const { storage, loadStorage, fileSystem, files } = fixture();
  const owner = 'upload-owner';
  const id = 'upload-book';
  files.set('cache/processed-cover.jpg', 'durable cover bytes');
  const firstMedia = loadWriterMedia(fileSystem, files);
  const cover = await firstMedia.media.renderCover('cache/source-cover.jpg', 1200, 1800, { rotation: 0, zoom: 1, dx: 0, dy: 0 });
  assert.equal(files.get(cover.uri), 'durable cover bytes');

  const firstStore = evaluate(storeSource, {
    '@/lib/writer-storage': { default: storage, __esModule: true },
    'expo-crypto': crypto,
  });
  const doc = {
    title: 'Yükleme bekleyen kitap',
    description: 'Yükleme tekrar denenirken de korunmalı.',
    genres: ['Roman'],
    ageRating: 'all',
    language: 'Türkçe',
    completion: 'ongoing',
    cover: null,
    chapters: [{
      id: 'b1cc87a7-7b46-4b30-a3aa-c07cf66a7ed4',
      title: 'Bölüm 1',
      html: '<p>Yükleme hatasında korunması gereken metin.</p>',
      image: null,
      music: null,
      status: 'draft',
    }],
  };
  await firstStore.updateRecord(owner, id, () => ({ ...firstStore.newRecord(owner, id, 'upload-local-book', doc), coverLocal: cover }));

  // First the signed upload fails; then the PUT succeeds but completion fails.
  // The app must keep the local reference in both cases and retry after restart.
  const failingMedia = loadWriterMedia(fileSystem, files, { putOk: false });
  const firstApp = loadWriterHook(firstStore, failingMedia.media, owner, id);
  let firstTree;
  await act(async () => {
    firstTree = TestRenderer.create(React.createElement(firstApp.Harness));
    await new Promise(resolve => setImmediate(resolve));
  });
  assert.equal(firstApp.api.rec.coverLocal.key, cover.key);
  assert.equal(firstApp.api.rec.coverLocal.uri, cover.uri);
  let result;
  await act(async () => { result = await firstApp.api.uploadCover(); });
  assert.equal(result, false);
  assert.match(firstApp.api.coverError, /Fotoğraf yüklenemedi/);
  assert.equal(failingMedia.uploaded.requests, 1);
  assert.equal(failingMedia.uploaded.puts, 1);
  assert.equal(failingMedia.uploaded.completions, 0, 'completion is not requested after a failed image PUT');
  assert.equal(failingMedia.uploaded.body.uri, cover.uri);
  assert.equal(files.get(cover.uri), 'durable cover bytes');
  let saved = await firstStore.readRecord(owner, id);
  assert.equal(saved.coverLocal.key, cover.key);
  assert.equal(saved.doc.cover, null, 'the local reference is not cleared before upload completion');
  assert.equal(saved.doc.title, doc.title);
  assert.equal(saved.doc.chapters[0].html, doc.chapters[0].html);

  failingMedia.behavior.putOk = true;
  failingMedia.behavior.failComplete = true;
  await act(async () => { result = await firstApp.api.uploadCover(); });
  assert.equal(result, false);
  assert.match(firstApp.api.coverError, /upload completion temporarily failed/);
  assert.equal(failingMedia.uploaded.requests, 2);
  assert.equal(failingMedia.uploaded.puts, 2);
  assert.equal(failingMedia.uploaded.completions, 1);
  saved = await firstStore.readRecord(owner, id);
  assert.equal(saved.coverLocal.key, cover.key);
  assert.equal(saved.doc.cover, null);
  assert.equal(saved.doc.title, doc.title);
  assert.equal(saved.doc.chapters[0].html, doc.chapters[0].html);
  await act(async () => firstTree.unmount());

  const updatedStorage = loadStorage();
  const updatedStore = evaluate(storeSource, {
    '@/lib/writer-storage': { default: updatedStorage, __esModule: true },
    'expo-crypto': crypto,
  });
  const retryMedia = loadWriterMedia(fileSystem, files);
  const updatedApp = loadWriterHook(updatedStore, retryMedia.media, owner, id);
  let updatedTree;
  await act(async () => {
    updatedTree = TestRenderer.create(React.createElement(updatedApp.Harness));
    await new Promise(resolve => setImmediate(resolve));
  });
  assert.equal(updatedApp.api.rec.coverLocal.key, cover.key);
  assert.equal(updatedApp.api.rec.coverLocal.uri, cover.uri, 'the same local file is restored after recreating the app modules');
  assert.equal(files.get(updatedApp.api.rec.coverLocal.uri), 'durable cover bytes');

  await act(async () => { result = await updatedApp.api.uploadCover(); });
  assert.equal(result, true);
  assert.equal(retryMedia.uploaded.requests, 1);
  assert.equal(retryMedia.uploaded.puts, 1);
  assert.equal(retryMedia.uploaded.completions, 1);
  assert.equal(retryMedia.uploaded.body.uri, cover.uri);
  saved = await updatedStore.readRecord(owner, id);
  assert.equal(saved.coverLocal, null, 'the local reference clears after successful completion and draft save');
  assert.equal(saved.doc.cover, '/api/writer-media/12345678-1234-1234-1234-123456789012');
  assert.equal(saved.doc.title, doc.title);
  assert.equal(saved.doc.chapters[0].html, doc.chapters[0].html);
  await act(async () => updatedTree.unmount());
});

test('large multi-chapter legacy manuscript and pending save survive file migration and retry', async () => {
  const { loadStorage, legacy, files } = fixture();
  const owner = 'large-upgrade-owner';
  const id = 'large-upgrade-book';
  const saveId = '4eaad9cc-a304-43a4-a488-842f47f5b833';
  const chapters = ['Büyük bölüm Alpha', 'Büyük bölüm Beta', 'Büyük bölüm Gamma'].map((marker, index) => ({
    id: randomUUID(),
    title: marker,
    html: `<h2>${marker}</h2><p>` + (marker + ' — uzun eski taslak içeriği korunmalı. ').repeat(30_000) + '</p>',
    image: null,
    music: null,
    status: 'draft',
  }));
  const doc = {
    title: 'Büyük eski kitap',
    description: 'Birden fazla uzun bölümü olan eski uygulama taslağı.',
    genres: ['Roman'],
    ageRating: 'all',
    language: 'Türkçe',
    completion: 'ongoing',
    cover: null,
    chapters,
  };
  const oldRecord = {
    v: 1,
    id,
    localId: 'large-local-book',
    owner,
    doc,
    version: 12,
    ackedVersion: 11,
    baseRevision: 8,
    cloud: true,
    publication: 'draft',
    publishedAt: null,
    localSavedAt: 100,
    cloudSavedAt: '2026-12-29T00:00:00.000Z',
    pending: { saveId, baseRevision: 8, snapshot: doc, version: 12, createdAt: 101 },
    conflict: null,
    coverLocal: null,
    lastError: 'Bağlantı yok.',
  };
  const storageKey = `afilli:writer:v1:book:${owner}:${id}`;
  const oldBytes = JSON.stringify(oldRecord);
  assert.ok(oldBytes.length > 4_000_000, 'the legacy record should be large enough to exercise the file-backed path');
  legacy.set(storageKey, oldBytes);

  const updatedStorage = loadStorage();
  const updatedStore = evaluate(storeSource, {
    '@/lib/writer-storage': { default: updatedStorage, __esModule: true },
    'expo-crypto': crypto,
  });
  const restored = await updatedStore.readRecord(owner, id);
  assert.equal(JSON.stringify(restored.doc), JSON.stringify(doc), 'every large chapter must survive the initial legacy read exactly');
  assert.equal(restored.pending.saveId, saveId);
  assert.equal(JSON.stringify(restored.pending.snapshot), JSON.stringify(doc));
  assert.equal(legacy.get(storageKey), oldBytes, 'the old copy stays available until file-backed commit succeeds');

  const saveRequests = [];
  const api = {
    async saveWriterBook(bookId, input) {
      saveRequests.push({ bookId, input });
      return {
        id: bookId,
        localId: input.localId,
        document: input.document,
        revision: 9,
        publication: 'draft',
        publishedAt: null,
        updatedAt: '2026-12-30T00:00:00.000Z',
      };
    },
  };
  const sync = evaluate(syncSource, {
    'expo-crypto': crypto,
    '@workspace/api-client-react': api,
    '@/lib/writer-store': updatedStore,
    '@/components/bulletins/common': { apiError: (_error, fallback) => fallback, OFFLINE: 'Çevrimdışı.' },
    '@/lib/writer-text': { hasMeaningfulWriterContent: () => true },
  });

  assert.equal(await sync.pushBook(owner, id, () => true), 'saved');
  assert.equal(saveRequests.length, 1);
  assert.equal(saveRequests[0].bookId, id);
  assert.equal(saveRequests[0].input.saveId, saveId, 'retry reuses the already-persisted save id');
  assert.equal(saveRequests[0].input.expectedRevision, 8);
  assert.equal(JSON.stringify(saveRequests[0].input.document), JSON.stringify(doc), 'the API receives every chapter byte-for-byte');
  assert.equal(saveRequests[0].input.document.chapters.length, 3);
  assert.equal(legacy.has(storageKey), false, 'successful file-backed commit removes the old AsyncStorage copy');
  assert.ok(files.size > 0, 'the migrated record is held by the file-backed storage');

  const acknowledged = await updatedStore.readRecord(owner, id);
  assert.equal(JSON.stringify(acknowledged.doc), JSON.stringify(doc));
  assert.equal(acknowledged.pending, null);
  assert.equal(acknowledged.ackedVersion, 12);
  assert.equal(acknowledged.baseRevision, 9);
  assert.equal(await sync.pushBook(owner, id, () => true), 'clean');
  assert.equal(saveRequests.length, 1, 'a completed retry does not resubmit the large pending save');
});

test('failed migration of a multi-megabyte legacy draft retains bytes and retries the same save id', async () => {
  const { loadStorage, legacy, files, control } = fixture();
  const owner = 'large-failure-owner';
  const id = 'large-failure-book';
  const saveId = 'a7ead9cc-a304-43a4-a488-842f47f5b831';
  const html = '<p>Uzun eski metin — kayıp olmadan dosyaya taşınmalı. ' +
    ('Türkçe büyük taslak içeriği; bölüm metni her denemede birebir aynı kalmalı. ').repeat(50_000) +
    '</p>';
  const doc = {
    title: 'Kesinti sırasında korunacak kitap',
    description: 'Dosya yazımı başarısız olsa bile eski kayıt korunmalı.',
    genres: ['Roman'],
    ageRating: 'all',
    language: 'Türkçe',
    completion: 'ongoing',
    cover: null,
    chapters: [{
      id: randomUUID(),
      title: 'Uzun bölüm',
      html,
      image: null,
      music: null,
      status: 'draft',
    }],
  };
  const oldRecord = {
    v: 1,
    id,
    localId: 'large-failure-local-book',
    owner,
    doc,
    version: 6,
    ackedVersion: 5,
    baseRevision: 4,
    cloud: true,
    publication: 'draft',
    publishedAt: null,
    localSavedAt: 200,
    cloudSavedAt: '2026-12-28T00:00:00.000Z',
    pending: { saveId, baseRevision: 4, snapshot: doc, version: 6, createdAt: 201 },
    conflict: null,
    coverLocal: null,
    lastError: 'Bağlantı yok.',
  };
  const storageKey = `afilli:writer:v1:book:${owner}:${id}`;
  const oldBytes = JSON.stringify(oldRecord);
  assert.ok(oldBytes.length > 4_000_000, 'this record must exercise a multi-megabyte migration');
  legacy.set(storageKey, oldBytes);

  const updatedStorage = loadStorage();
  const updatedStore = evaluate(storeSource, {
    '@/lib/writer-storage': { default: updatedStorage, __esModule: true },
    'expo-crypto': crypto,
  });
  const saveRequests = [];
  const api = {
    async saveWriterBook(bookId, input) {
      saveRequests.push({ bookId, input });
      return {
        id: bookId,
        localId: input.localId,
        document: input.document,
        revision: 5,
        publication: 'draft',
        publishedAt: null,
        updatedAt: '2026-12-30T00:00:00.000Z',
      };
    },
  };
  const sync = evaluate(syncSource, {
    'expo-crypto': crypto,
    '@workspace/api-client-react': api,
    '@/lib/writer-store': updatedStore,
    '@/components/bulletins/common': { apiError: (_error, fallback) => fallback, OFFLINE: 'Çevrimdışı.' },
    '@/lib/writer-text': { hasMeaningfulWriterContent: () => true },
  });

  control.failWrite = true;
  await assert.rejects(sync.pushBook(owner, id, () => true), /disk full/);
  assert.equal(saveRequests.length, 1);
  assert.equal(saveRequests[0].input.saveId, saveId);
  assert.equal(JSON.stringify(saveRequests[0].input.document), JSON.stringify(doc));
  assert.equal(legacy.get(storageKey), oldBytes, 'a failed file write does not delete or rewrite the old large value');
  assert.equal(files.size, 0, 'no partial file generation becomes the current record');
  let restored = await updatedStore.readRecord(owner, id);
  assert.equal(restored.pending.saveId, saveId, 'the pending id remains available for idempotent retry');
  assert.equal(JSON.stringify(restored.doc), JSON.stringify(doc));
  assert.equal(JSON.stringify(restored.pending.snapshot), JSON.stringify(doc));

  control.failWrite = false;
  assert.equal(await sync.pushBook(owner, id, () => true), 'saved');
  assert.equal(saveRequests.length, 2);
  assert.deepEqual(saveRequests.map(request => request.input.saveId), [saveId, saveId], 'the migration retry reuses the same save id');
  assert.ok(saveRequests.every(request => JSON.stringify(request.input.document) === JSON.stringify(doc)));
  assert.equal(legacy.has(storageKey), false, 'the old copy is removed only after the complete file-backed save succeeds');
  assert.ok(files.size > 0);
  restored = await updatedStore.readRecord(owner, id);
  assert.equal(JSON.stringify(restored.doc), JSON.stringify(doc));
  assert.equal(restored.pending, null);
  assert.equal(restored.ackedVersion, 6);
  assert.equal(restored.baseRevision, 5);
});

test('editing, reordering, adding, and removing chapters after large migration preserves long text', async () => {
  const { loadStorage, legacy } = fixture();
  const owner = 'large-edit-owner';
  const id = 'large-edit-book';
  const chapters = ['Uzun Bölüm Bir', 'Uzun Bölüm İki', 'Uzun Bölüm Üç'].map((title, index) => ({
    id: randomUUID(),
    title,
    html: `<h2>${title}</h2><p>` + (`Bölüm ${index + 1}: taşınan uzun metin korunmalı. `).repeat(28_000) + '</p>',
    image: null,
    music: null,
    status: 'draft',
  }));
  const originalDoc = {
    title: 'Büyük kitap düzenlemesi',
    description: 'Tek bölüm değişirken diğer uzun bölümler aynı kalmalı.',
    genres: ['Roman'],
    ageRating: 'all',
    language: 'Türkçe',
    completion: 'ongoing',
    cover: null,
    chapters,
  };
  const storageKey = `afilli:writer:v1:book:${owner}:${id}`;
  legacy.set(storageKey, JSON.stringify({
    v: 1,
    id,
    localId: 'large-edit-local-book',
    owner,
    doc: originalDoc,
    version: 1,
    ackedVersion: 0,
    baseRevision: 0,
    cloud: false,
    publication: 'draft',
    publishedAt: null,
    localSavedAt: 300,
    cloudSavedAt: null,
    pending: null,
    conflict: null,
    coverLocal: null,
    lastError: null,
  }));

  const updatedStorage = loadStorage();
  const updatedStore = evaluate(storeSource, {
    '@/lib/writer-storage': { default: updatedStorage, __esModule: true },
    'expo-crypto': crypto,
  });
  const fullSaves = [];
  const patches = [];
  const acknowledgedPatchCounts = new Map();
  let failNextPatch = false;
  const api = {
    async saveWriterBook(bookId, input) {
      fullSaves.push({ bookId, input });
      return {
        id: bookId,
        localId: input.localId,
        document: input.document,
        revision: 1,
        publication: 'draft',
        publishedAt: null,
        updatedAt: '2026-12-30T00:00:00.000Z',
      };
    },
    async patchWriterBook(bookId, input) {
      patches.push({ bookId, input });
      if (!acknowledgedPatchCounts.has(input.saveId)) acknowledgedPatchCounts.set(input.saveId, 1);
      if (failNextPatch) {
        failNextPatch = false;
        // Model the server committing the request before the response is lost.
        throw Object.assign(new Error('network unavailable'), { status: 0 });
      }
      return {
        id: bookId,
        revision: 1 + acknowledgedPatchCounts.size,
        updatedAt: `2026-12-30T00:0${acknowledgedPatchCounts.size}:00.000Z`,
      };
    },
  };
  const sync = evaluate(syncSource, {
    'expo-crypto': crypto,
    '@workspace/api-client-react': api,
    '@/lib/writer-store': updatedStore,
    '@/components/bulletins/common': { apiError: (_error, fallback) => fallback, OFFLINE: 'Çevrimdışı.' },
    '@/lib/writer-text': { hasMeaningfulWriterContent: () => true },
  });

  assert.equal(await sync.pushBook(owner, id, () => true), 'saved');
  assert.equal(legacy.has(storageKey), false, 'the first full save migrates the draft into file storage');
  assert.equal(fullSaves.length, 1);
  assert.equal(JSON.stringify(fullSaves[0].input.document), JSON.stringify(originalDoc));
  let saved = await updatedStore.readRecord(owner, id);
  assert.equal(JSON.stringify(saved.doc), JSON.stringify(originalDoc));
  assert.ok(saved.syncBase, 'the migrated book keeps a baseline for chapter-only saves');

  const changedChapterId = chapters[1].id;
  const changedHtml = chapters[1].html + '<p>Eklenen yeni paragraf.</p>';
  await updatedStore.updateRecord(owner, id, current => ({
    ...current,
    doc: {
      ...current.doc,
      chapters: current.doc.chapters.map(chapter => chapter.id === changedChapterId
        ? { ...chapter, html: changedHtml }
        : chapter),
    },
    version: current.version + 1,
    editStamp: updatedStore.newStamp(),
    localSavedAt: Date.now(),
  }));

  assert.equal(await sync.pushBook(owner, id, () => true), 'saved');
  assert.equal(fullSaves.length, 1, 'a single chapter edit uses the chapter patch path');
  assert.equal(patches.length, 1);
  assert.equal(patches[0].bookId, id);
  assert.equal(patches[0].input.expectedRevision, 1);
  assert.equal(patches[0].input.upserts.length, 1, 'only the edited chapter is sent');
  assert.equal(patches[0].input.upserts[0].id, changedChapterId);
  assert.equal(patches[0].input.upserts[0].html, changedHtml);
  assert.equal(patches[0].input.deletedChapterIds.length, 0);

  saved = await updatedStore.readRecord(owner, id);
  assert.equal(saved.doc.chapters.length, originalDoc.chapters.length);
  for (let index = 0; index < originalDoc.chapters.length; index++) {
    const expectedHtml = index === 1 ? changedHtml : originalDoc.chapters[index].html;
    assert.equal(saved.doc.chapters[index].id, originalDoc.chapters[index].id);
    assert.equal(saved.doc.chapters[index].html, expectedHtml, `chapter ${index + 1} must retain its complete text`);
  }
  assert.equal(saved.pending, null);
  assert.equal(saved.baseRevision, 2);

  const orderedIds = [chapters[2].id, chapters[0].id, chapters[1].id];
  const htmlById = new Map(chapters.map(chapter => [chapter.id, chapter.id === changedChapterId ? changedHtml : chapter.html]));
  await updatedStore.updateRecord(owner, id, current => ({
    ...current,
    doc: {
      ...current.doc,
      chapters: orderedIds.map(chapterId => current.doc.chapters.find(chapter => chapter.id === chapterId)),
    },
    version: current.version + 1,
    editStamp: updatedStore.newStamp(),
    localSavedAt: Date.now(),
  }));

  failNextPatch = true;
  assert.equal(await sync.pushBook(owner, id, () => true), 'offline');
  assert.equal(patches.length, 2);
  assert.equal(patches[1].input.expectedRevision, 2);
  assert.equal(patches[1].input.upserts.length, 0, 'reordering does not resend or truncate chapter bodies');
  assert.equal(patches[1].input.deletedChapterIds.length, 0);
  assert.deepEqual(Array.from(patches[1].input.chapterOrder), orderedIds, 'the API receives the exact requested chapter order');

  saved = await updatedStore.readRecord(owner, id);
  assert.deepEqual(Array.from(saved.doc.chapters, chapter => chapter.id), orderedIds);
  assert.ok(saved.pending, 'the failed reorder stays pending for retry');
  const reorderSaveId = saved.pending.saveId;
  assert.equal(saved.pending.delta.saveId, reorderSaveId);
  assert.deepEqual(Array.from(saved.pending.delta.chapterOrder), orderedIds);
  assert.deepEqual(Array.from(saved.pending.snapshot.chapters, chapter => chapter.id), orderedIds);
  assert.equal(saved.lastError, 'Çevrimdışı.');
  for (let index = 0; index < orderedIds.length; index++) {
    assert.equal(saved.doc.chapters[index].html, htmlById.get(orderedIds[index]), `reordered chapter ${index + 1} retains its complete text`);
  }

  assert.equal(await sync.pushBook(owner, id, () => true), 'saved');
  assert.equal(patches.length, 3);
  assert.equal(patches[2].input.saveId, reorderSaveId, 'retry reuses the persisted reorder save id');
  assert.equal(JSON.stringify(patches[2].input), JSON.stringify(patches[1].input), 'retry sends the exact persisted delta');
  assert.deepEqual(Array.from(patches[2].input.chapterOrder), orderedIds, 'retry sends the same chapter order');
  assert.equal(acknowledgedPatchCounts.get(reorderSaveId), 1, 'the server acknowledges the reorder save only once after retry');
  saved = await updatedStore.readRecord(owner, id);
  assert.equal(saved.pending, null);
  assert.equal(saved.baseRevision, 3);

  const removedChapterId = chapters[0].id;
  const addedChapter = {
    id: randomUUID(),
    title: 'Yeni eklenen bölüm',
    html: '<h2>Yeni eklenen bölüm</h2><p>Yeni metin, diğer uzun bölümlerle aynı kayıtta taşınmalı.</p>',
    image: null,
    music: null,
    status: 'draft',
  };
  const finalOrder = [addedChapter.id, chapters[1].id, chapters[2].id];
  const finalHtmlById = new Map([
    [addedChapter.id, addedChapter.html],
    [chapters[1].id, changedHtml],
    [chapters[2].id, chapters[2].html],
  ]);
  await updatedStore.updateRecord(owner, id, current => {
    const nextById = new Map(current.doc.chapters
      .filter(chapter => chapter.id !== removedChapterId)
      .map(chapter => [chapter.id, chapter]));
    nextById.set(addedChapter.id, addedChapter);
    return {
      ...current,
      doc: { ...current.doc, chapters: finalOrder.map(chapterId => nextById.get(chapterId)) },
      version: current.version + 1,
      editStamp: updatedStore.newStamp(),
      localSavedAt: Date.now(),
    };
  });

  assert.equal(await sync.pushBook(owner, id, () => true), 'saved');
  assert.equal(patches.length, 4);
  assert.equal(patches[3].input.expectedRevision, 3);
  assert.equal(patches[3].input.upserts.length, 1, 'the new chapter is the only chapter body sent');
  assert.equal(patches[3].input.upserts[0].id, addedChapter.id);
  assert.equal(patches[3].input.upserts[0].html, addedChapter.html);
  assert.deepEqual(Array.from(patches[3].input.deletedChapterIds), [removedChapterId]);
  assert.deepEqual(Array.from(patches[3].input.chapterOrder), finalOrder);

  saved = await updatedStore.readRecord(owner, id);
  assert.deepEqual(Array.from(saved.doc.chapters, chapter => chapter.id), finalOrder);
  assert.equal(saved.doc.chapters.length, finalOrder.length);
  for (let index = 0; index < finalOrder.length; index++) {
    assert.equal(saved.doc.chapters[index].html, finalHtmlById.get(finalOrder[index]), `final chapter ${index + 1} has exact content`);
  }
  assert.equal(saved.pending, null);
  assert.equal(saved.baseRevision, 4);
  assert.equal(await sync.pushBook(owner, id, () => true), 'clean');
  assert.equal(patches.length, 4, 'completed structural changes are not submitted twice');
});

test('large offline chapter edit survives legacy migration and app restart exactly', async () => {
  const { loadStorage, legacy, files } = fixture();
  const owner = 'large-offline-edit-owner';
  const id = 'large-offline-edit-book';
  const chapters = ['Uzun Çevrimdışı Bölüm Bir', 'Uzun Çevrimdışı Bölüm İki', 'Uzun Çevrimdışı Bölüm Üç'].map((title, index) => ({
    id: randomUUID(),
    title,
    html: `<h2>${title}</h2><p>` + (`Bölüm ${index + 1}: eski kitaptan taşınan uzun içerik birebir korunmalı. `).repeat(30_000) + '</p>',
    image: null,
    music: null,
    status: 'draft',
  }));
  const originalDoc = {
    title: 'Çevrimdışı düzenlenecek büyük kitap',
    description: 'Uzun bölümler uygulama yeniden açılınca da aynı kalmalı.',
    genres: ['Roman'],
    ageRating: 'all',
    language: 'Türkçe',
    completion: 'ongoing',
    cover: null,
    chapters,
  };
  const storageKey = `afilli:writer:v1:book:${owner}:${id}`;
  const oldBytes = JSON.stringify({
    v: 1,
    id,
    localId: 'large-offline-edit-local-book',
    owner,
    doc: originalDoc,
    version: 7,
    ackedVersion: 6,
    baseRevision: 4,
    cloud: true,
    publication: 'draft',
    publishedAt: null,
    localSavedAt: 400,
    cloudSavedAt: '2026-12-29T00:00:00.000Z',
    pending: null,
    conflict: null,
    coverLocal: null,
    lastError: null,
  });
  assert.ok(oldBytes.length > 4_000_000, 'the legacy book must exercise multi-megabyte file-backed storage');
  legacy.set(storageKey, oldBytes);

  const migratedStorage = loadStorage();
  const migratedStore = evaluate(storeSource, {
    '@/lib/writer-storage': { default: migratedStorage, __esModule: true },
    'expo-crypto': crypto,
  });
  const app = loadWriterHook(migratedStore, {}, owner, id);
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(app.Harness));
    await new Promise(resolve => setImmediate(resolve));
  });
  assert.equal(JSON.stringify(app.api.rec.doc), JSON.stringify(originalDoc), 'the hook loads every migrated chapter before editing');

  const changedChapterId = chapters[1].id;
  const changedHtml = chapters[1].html + '<p>Yeni çevrimdışı ekleme: ğüşiöç — uygulama kapansa da tam kalmalı.</p>';
  await act(async () => {
    app.api.edit(document => ({
      ...document,
      chapters: document.chapters.map(chapter => chapter.id === changedChapterId
        ? { ...chapter, html: changedHtml }
        : chapter),
    }));
    assert.equal(await app.api.persistNow(), true, 'the long offline edit is committed to device storage');
  });
  assert.equal(legacy.has(storageKey), false, 'the successful local write replaces the legacy AsyncStorage value');
  assert.ok(files.size > 0, 'the migrated and edited book is stored in file-backed device storage');
  await act(async () => tree.unmount());

  // Fresh storage and store modules model a full app-process restart.
  const restartedStorage = loadStorage();
  const restartedStore = evaluate(storeSource, {
    '@/lib/writer-storage': { default: restartedStorage, __esModule: true },
    'expo-crypto': crypto,
  });
  const restored = await restartedStore.readRecord(owner, id);
  const expectedDoc = {
    ...originalDoc,
    chapters: originalDoc.chapters.map(chapter => chapter.id === changedChapterId
      ? { ...chapter, html: changedHtml }
      : chapter),
  };
  assert.ok(restored, 'the book remains available after recreating storage and store modules');
  assert.equal(JSON.stringify(restored.doc), JSON.stringify(expectedDoc), 'every chapter and the offline edit restore byte-for-byte');
  assert.equal(restored.doc.chapters.length, originalDoc.chapters.length);
  for (let index = 0; index < originalDoc.chapters.length; index++) {
    const expectedHtml = index === 1 ? changedHtml : originalDoc.chapters[index].html;
    assert.equal(restored.doc.chapters[index].id, originalDoc.chapters[index].id);
    assert.equal(restored.doc.chapters[index].html, expectedHtml, `chapter ${index + 1} must restore its exact full text`);
  }
});

test('older cloud record and conflict copy remain independently readable after a storage update', async () => {
  const { storage, loadStorage } = fixture();
  const owner = 'conflict-upgrade-owner';
  const id = 'conflict-upgrade-book';
  const copyId = 'conflict-upgrade-copy';
  const chapterId = 'conflict-upgrade-chapter';
  const copyChapterId = 'conflict-upgrade-copy-chapter';
  const cloudDoc = {
    title: 'Buluttaki güncel kitap',
    description: 'Sunucudaki kayıt.',
    genres: ['Roman'],
    ageRating: 'all',
    language: 'Türkçe',
    completion: 'ongoing',
    cover: null,
    chapters: [{
      id: chapterId,
      title: 'Bölüm 1',
      html: '<p>Buluttaki metin.</p>',
      image: null,
      music: null,
      status: 'draft',
    }],
  };
  const localDoc = {
    ...cloudDoc,
    title: 'Çakışmadan önceki yerel kitap',
    chapters: [{
      ...cloudDoc.chapters[0],
      id: copyChapterId,
      html: '<p>Yalnızca yerel kopyada kalan metin.</p>',
    }],
  };
  const oldRecord = ({ recordId, localId, doc, baseRevision, cloud, source = null }) => ({
    v: 1,
    id: recordId,
    localId,
    owner,
    doc,
    version: 4,
    ackedVersion: cloud ? 4 : 0,
    baseRevision,
    cloud,
    publication: 'draft',
    publishedAt: null,
    localSavedAt: 4,
    cloudSavedAt: cloud ? '2026-12-29T00:00:00.000Z' : null,
    pending: null,
    conflict: null,
    coverLocal: null,
    lastError: null,
    ...(source ? { source } : {}),
  });
  const cloudRecord = oldRecord({
    recordId: id,
    localId: 'conflict-upgrade-cloud-local',
    doc: cloudDoc,
    baseRevision: 2,
    cloud: true,
  });
  const conflictCopy = oldRecord({
    recordId: copyId,
    localId: copyId,
    doc: localDoc,
    baseRevision: 0,
    cloud: false,
    source: { kind: 'conflict-copy', from: id },
  });
  await storage.setItem(`afilli:writer:v1:book:${owner}:${id}`, JSON.stringify(cloudRecord));
  await storage.setItem(`afilli:writer:v1:book:${owner}:${copyId}`, JSON.stringify(conflictCopy));

  // A fresh storage instance models a later Android app version with no
  // process-local state from the build that wrote these older record shapes.
  const updatedStore = evaluate(storeSource, {
    '@/lib/writer-storage': { default: loadStorage(), __esModule: true },
    'expo-crypto': crypto,
  });
  const restoredCloud = await updatedStore.readRecord(owner, id);
  const restoredCopy = await updatedStore.readRecord(owner, copyId);

  assert.ok(restoredCloud, 'the original cloud record remains readable');
  assert.equal(restoredCloud.owner, owner);
  assert.equal(restoredCloud.cloud, true);
  assert.equal(restoredCloud.doc.title, cloudDoc.title);
  assert.equal(restoredCloud.doc.chapters[0].html, cloudDoc.chapters[0].html);

  assert.ok(restoredCopy, 'the separate local conflict backup remains readable');
  assert.equal(restoredCopy.owner, owner);
  assert.equal(restoredCopy.doc.title, localDoc.title);
  assert.equal(restoredCopy.doc.chapters[0].html, localDoc.chapters[0].html);
  assert.equal(restoredCopy.source.kind, 'conflict-copy');
  assert.equal(restoredCopy.source.from, id);
  assert.equal(restoredCopy.cloud, false);
  assert.notEqual(restoredCloud.id, restoredCopy.id, 'the cloud record and local backup retain separate identities');
});

test('long offline chapter edit stays in the writer hook after write failure and persists on retry', async () => {
  const { storage, loadStorage, fileSystem, files, control } = fixture();
  const owner = 'long-edit-owner';
  const id = 'long-edit-book';
  const doc = {
    title: 'Uzun düzenleme kitabı',
    description: 'Yazı depolama tekrar açılınca kaydedilecek.',
    genres: ['Roman'],
    ageRating: 'all',
    language: 'Türkçe',
    completion: 'ongoing',
    cover: null,
    chapters: [{
      id: randomUUID(),
      title: 'Bölüm 1',
      html: '<p>Kaydedilmiş önceki metin.</p>',
      image: null,
      music: null,
      status: 'draft',
    }],
  };
  const store = evaluate(storeSource, {
    '@/lib/writer-storage': { default: storage, __esModule: true },
    'expo-crypto': crypto,
  });
  await store.updateRecord(owner, id, () => store.newRecord(owner, id, 'long-edit-local-book', doc));
  const app = loadWriterHook(store, loadWriterMedia(fileSystem, files).media, owner, id);
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(app.Harness));
    await new Promise(resolve => setImmediate(resolve));
  });
  assert.equal(app.api.rec.doc.chapters[0].html, doc.chapters[0].html);

  const longHtml = '<p>' +
    ('Çok uzun çevrimdışı bölüm metni saklama hatasından sonra da editörde birebir kalmalı. ').repeat(60_000) +
    '</p>';
  assert.ok(longHtml.length > 4_000_000, 'the edit must be large enough to exercise the native file storage path');
  await act(async () => {
    app.api.edit(current => ({
      ...current,
      chapters: current.chapters.map(chapter => chapter.id === doc.chapters[0].id
        ? { ...chapter, html: longHtml }
        : chapter),
    }));
  });
  assert.equal(app.api.rec.doc.chapters[0].html, longHtml, 'the editor keeps the exact long text in memory');
  assert.equal(app.api.unsaved, true);

  control.failWrite = true;
  let failure;
  await act(async () => {
    try { await app.api.persistNow(); } catch (error) { failure = error; }
  });
  assert.match(failure?.message ?? '', /disk full/);
  assert.equal(app.api.rec.doc.chapters[0].html, longHtml, 'a device write failure must not clear editor text');
  assert.equal(app.api.storageError.includes('Cihaza kaydedilemedi'), true);
  assert.equal(app.api.view.kind, 'storage');
  assert.equal(app.api.unsaved, true);
  let saved = await store.readRecord(owner, id);
  assert.equal(saved.doc.chapters[0].html, doc.chapters[0].html, 'the previous complete version remains committed on disk');

  control.failWrite = false;
  let retried;
  await act(async () => { retried = await app.api.persistNow(); });
  assert.equal(retried, true);
  assert.equal(app.api.storageError, null);
  assert.equal(app.api.unsaved, false);
  saved = await store.readRecord(owner, id);
  assert.equal(saved.doc.chapters[0].html, longHtml);
  await act(async () => tree.unmount());

  const restartedStore = evaluate(storeSource, {
    '@/lib/writer-storage': { default: loadStorage(), __esModule: true },
    'expo-crypto': crypto,
  });
  const afterRestart = await restartedStore.readRecord(owner, id);
  assert.equal(afterRestart.doc.chapters[0].html, longHtml, 'a new storage/store instance restores the full retried edit');
});

test('large offline chapter edit flushes on background before its debounce timer', async () => {
  const { loadStorage, legacy, files, fileSystem } = fixture();
  const owner = 'background-large-owner';
  const id = 'background-large-book';
  const chapters = ['İlk uzun bölüm', 'Değiştirilecek uzun bölüm', 'Son uzun bölüm'].map((title, index) => ({
    id: randomUUID(),
    title,
    html: `<h2>${title}</h2><p>` + (`Eski uzun bölüm ${index + 1} metni saklanmalı. `).repeat(18_000) + '</p>',
    image: null,
    music: null,
    status: 'draft',
  }));
  const doc = {
    title: 'Arka plana alınan büyük kitap',
    description: 'Arka plan geçişi büyük çevrimdışı metni yazmalı.',
    genres: ['Roman'],
    ageRating: 'all',
    language: 'Türkçe',
    completion: 'ongoing',
    cover: null,
    chapters,
  };
  const store = evaluate(storeSource, {
    '@/lib/writer-storage': { default: loadStorage(), __esModule: true },
    'expo-crypto': crypto,
  });
  const storageKey = `afilli:writer:v1:book:${owner}:${id}`;
  legacy.set(storageKey, JSON.stringify(store.newRecord(owner, id, 'background-large-local-book', doc)));

  const listeners = new Set();
  const appState = {
    addEventListener(_event, listener) {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
    emit(state) { for (const listener of listeners) listener(state); },
  };
  let nextTimer = 0;
  const scheduled = new Map();
  const app = loadWriterHook(store, loadWriterMedia(fileSystem, files).media, owner, id, {
    appState,
    globals: {
      setTimeout(callback, delay) {
        const handle = ++nextTimer;
        scheduled.set(handle, { callback, delay });
        return handle;
      },
      clearTimeout(handle) { scheduled.delete(handle); },
    },
  });
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(app.Harness));
    await new Promise(resolve => setImmediate(resolve));
  });
  assert.equal(app.api.rec.doc.chapters.length, chapters.length);
  const editedChapterId = chapters[1].id;
  const editedHtml = '<p>' +
    ('Büyük çevrimdışı bölüm, normal bekleme dolmadan arka plan geçişinde kalıcılaşmalı. ').repeat(55_000) +
    '</p>';
  assert.ok(editedHtml.length > 4_000_000);
  await act(async () => {
    app.api.edit(current => ({
      ...current,
      chapters: current.chapters.map(chapter => chapter.id === editedChapterId
        ? { ...chapter, html: editedHtml }
        : chapter),
    }));
  });
  assert.equal(scheduled.size, 1);
  assert.equal([...scheduled.values()][0].delay, 350, 'the regular debounce timer has not fired');
  assert.equal((await store.readRecord(owner, id)).doc.chapters[1].html, chapters[1].html);

  let saved;
  await act(async () => {
    appState.emit('background');
    for (let attempt = 0; attempt < 30; attempt++) {
      saved = await store.readRecord(owner, id);
      if (saved.doc.chapters[1].html === editedHtml) break;
      await new Promise(resolve => setImmediate(resolve));
    }
  });
  assert.equal(scheduled.size, 0, 'the background flush cancels the delayed autosave');
  assert.equal(legacy.has(storageKey), false, 'background flush commits the legacy draft into file storage');
  assert.ok(files.size > 0);
  assert.equal(app.api.unsaved, false);
  assert.equal(saved.doc.chapters.length, chapters.length);
  for (let index = 0; index < chapters.length; index++) {
    assert.equal(saved.doc.chapters[index].id, chapters[index].id);
    assert.equal(saved.doc.chapters[index].html, index === 1 ? editedHtml : chapters[index].html);
  }
  await act(async () => tree.unmount());

  const restartedStore = evaluate(storeSource, {
    '@/lib/writer-storage': { default: loadStorage(), __esModule: true },
    'expo-crypto': crypto,
  });
  const restored = await restartedStore.readRecord(owner, id);
  assert.equal(restored.doc.chapters.length, chapters.length);
  for (let index = 0; index < chapters.length; index++) {
    assert.equal(restored.doc.chapters[index].id, chapters[index].id);
    assert.equal(restored.doc.chapters[index].html, index === 1 ? editedHtml : chapters[index].html);
  }
});

test('failed background flush keeps a local cover and long edit until storage retry succeeds', async () => {
  const { loadStorage, legacy, files, fileSystem, control } = fixture();
  const owner = 'background-failure-owner';
  const id = 'background-failure-book';
  files.set('cache/processed-cover.jpg', 'durable cover bytes during failed save');
  const media = loadWriterMedia(fileSystem, files).media;
  const cover = await media.renderCover('cache/source-cover.jpg', 1200, 1800, { rotation: 0, zoom: 1, dx: 0, dy: 0 });
  assert.equal(files.get(cover.uri), 'durable cover bytes during failed save');
  const chapters = ['Eski uzun bölüm A', 'Eski uzun bölüm B'].map((title, index) => ({
    id: randomUUID(),
    title,
    html: `<h2>${title}</h2><p>` + (`Önceki bölüm ${index + 1} metni korunmalı. `).repeat(12_000) + '</p>',
    image: null,
    music: null,
    status: 'draft',
  }));
  const doc = {
    title: 'Hata veren arka plan kaydı',
    description: 'Disk dolu olduğunda uzun metin editörde kalmalı.',
    genres: ['Roman'],
    ageRating: 'all',
    language: 'Türkçe',
    completion: 'ongoing',
    cover: null,
    chapters,
  };
  const store = evaluate(storeSource, {
    '@/lib/writer-storage': { default: loadStorage(), __esModule: true },
    'expo-crypto': crypto,
  });
  const storageKey = `afilli:writer:v1:book:${owner}:${id}`;
  legacy.set(storageKey, JSON.stringify({
    ...store.newRecord(owner, id, 'background-failure-local-book', doc),
    coverLocal: cover,
  }));

  const listeners = new Set();
  const appState = {
    addEventListener(_event, listener) {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
    emit(state) { for (const listener of listeners) listener(state); },
  };
  let nextTimer = 0;
  const scheduled = new Map();
  const app = loadWriterHook(store, media, owner, id, {
    appState,
    globals: {
      setTimeout(callback, delay) {
        const handle = ++nextTimer;
        scheduled.set(handle, { callback, delay });
        return handle;
      },
      clearTimeout(handle) { scheduled.delete(handle); },
    },
  });
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(app.Harness));
    await new Promise(resolve => setImmediate(resolve));
  });
  assert.equal(app.api.rec.coverLocal.key, cover.key);
  assert.equal(app.api.rec.coverLocal.uri, cover.uri);
  const changedChapterId = chapters[1].id;
  const longHtml = '<p>' +
    ('Disk doluyken arka plan kaydı başarısız olsa da bu uzun metin editörde ve hesapta kalmalı. ').repeat(55_000) +
    '</p>';
  assert.ok(longHtml.length > 4_000_000);
  await act(async () => {
    app.api.edit(current => ({
      ...current,
      chapters: current.chapters.map(chapter => chapter.id === changedChapterId
        ? { ...chapter, html: longHtml }
        : chapter),
    }));
  });
  assert.equal(scheduled.size, 1);
  assert.equal([...scheduled.values()][0].delay, 350);

  control.failWrite = true;
  await act(async () => {
    appState.emit('background');
    for (let attempt = 0; attempt < 30 && !app.api.storageError; attempt++)
      await new Promise(resolve => setImmediate(resolve));
  });
  assert.equal(scheduled.size, 0, 'the failed background flush still cancels the delayed timer');
  assert.equal(app.api.rec.doc.chapters[1].html, longHtml, 'the edit remains in the live writer state');
  assert.equal(app.api.rec.coverLocal.key, cover.key, 'the local cover remains in the live writer state');
  assert.equal(app.api.rec.coverLocal.uri, cover.uri);
  assert.equal(files.get(cover.uri), 'durable cover bytes during failed save', 'the failed record write does not remove the cover file');
  assert.match(app.api.storageError ?? '', /Cihaza kaydedilemedi/);
  assert.equal(app.api.view.kind, 'storage');
  assert.equal(app.api.unsaved, true);
  assert.equal(legacy.has(storageKey), true, 'the old draft remains available after the failed file write');
  let saved = await store.readRecord(owner, id);
  assert.equal(saved.doc.chapters[1].html, chapters[1].html, 'the failed background write never commits partial chapter content');
  assert.equal(saved.coverLocal.key, cover.key, 'the old draft retains its cover reference');
  assert.equal(saved.coverLocal.uri, cover.uri);
  assert.equal(files.get(saved.coverLocal.uri), 'durable cover bytes during failed save');

  await act(async () => appState.emit('active'));
  assert.match(app.api.storageError ?? '', /Cihaza kaydedilemedi/, 'returning to the app does not hide the storage error');
  control.failWrite = false;
  let retried;
  await act(async () => { retried = await app.api.persistNow(); });
  assert.equal(retried, true);
  assert.equal(app.api.storageError, null);
  assert.equal(app.api.unsaved, false);
  assert.equal(legacy.has(storageKey), false, 'retry moves the complete record to file storage');
  saved = await store.readRecord(owner, id);
  assert.equal(saved.coverLocal.key, cover.key, 'retry commits the cover reference with the long edit');
  assert.equal(saved.coverLocal.uri, cover.uri);
  assert.equal(files.get(saved.coverLocal.uri), 'durable cover bytes during failed save');
  assert.equal(saved.doc.chapters.length, chapters.length);
  for (let index = 0; index < chapters.length; index++) {
    assert.equal(saved.doc.chapters[index].id, chapters[index].id);
    assert.equal(saved.doc.chapters[index].html, index === 1 ? longHtml : chapters[index].html);
  }
  await act(async () => tree.unmount());

  const restartedStore = evaluate(storeSource, {
    '@/lib/writer-storage': { default: loadStorage(), __esModule: true },
    'expo-crypto': crypto,
  });
  const restored = await restartedStore.readRecord(owner, id);
  const restartedMedia = loadWriterMedia(fileSystem, files).media;
  const restoredCover = await restartedMedia.restoreImage(restored.coverLocal);
  assert.equal(restoredCover.key, cover.key);
  assert.equal(restoredCover.uri, cover.uri);
  assert.equal(files.get(restoredCover.uri), 'durable cover bytes during failed save');
  assert.equal(restored.doc.chapters.length, chapters.length);
  for (let index = 0; index < chapters.length; index++) {
    assert.equal(restored.doc.chapters[index].id, chapters[index].id);
    assert.equal(restored.doc.chapters[index].html, index === 1 ? longHtml : chapters[index].html);
  }
});

test('background flush preserves a local cover together with a long chapter edit', async () => {
  const { loadStorage, legacy, files, fileSystem } = fixture();
  const owner = 'background-cover-owner';
  const id = 'background-cover-book';
  files.set('cache/processed-cover.jpg', 'durable local cover bytes');
  const media = loadWriterMedia(fileSystem, files).media;
  const cover = await media.renderCover('cache/source-cover.jpg', 1200, 1800, { rotation: 0, zoom: 1, dx: 0, dy: 0 });
  assert.equal(files.get(cover.uri), 'durable local cover bytes');

  const chapters = ['Kapaklı kitabın ilk bölümü', 'Kapaklı kitabın düzenlenecek bölümü', 'Kapaklı kitabın son bölümü'].map((title, index) => ({
    id: randomUUID(),
    title,
    html: `<h2>${title}</h2><p>` + (`Kapaklı büyük kitaptaki önceki metin ${index + 1} korunmalı. `).repeat(14_000) + '</p>',
    image: null,
    music: null,
    status: 'draft',
  }));
  const doc = {
    title: 'Arka planda kapak ve metin',
    description: 'Tek geçiş kapak ile bölümleri birlikte yazmalı.',
    genres: ['Roman'],
    ageRating: 'all',
    language: 'Türkçe',
    completion: 'ongoing',
    cover: null,
    chapters,
  };
  const store = evaluate(storeSource, {
    '@/lib/writer-storage': { default: loadStorage(), __esModule: true },
    'expo-crypto': crypto,
  });
  const storageKey = `afilli:writer:v1:book:${owner}:${id}`;
  legacy.set(storageKey, JSON.stringify({
    ...store.newRecord(owner, id, 'background-cover-local-book', doc),
    coverLocal: cover,
  }));

  const listeners = new Set();
  const appState = {
    addEventListener(_event, listener) {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
    emit(state) { for (const listener of listeners) listener(state); },
  };
  let nextTimer = 0;
  const scheduled = new Map();
  const app = loadWriterHook(store, media, owner, id, {
    appState,
    globals: {
      setTimeout(callback, delay) {
        const handle = ++nextTimer;
        scheduled.set(handle, { callback, delay });
        return handle;
      },
      clearTimeout(handle) { scheduled.delete(handle); },
    },
  });
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(app.Harness));
    await new Promise(resolve => setImmediate(resolve));
  });
  assert.equal(app.api.rec.coverLocal.key, cover.key);
  assert.equal(app.api.rec.coverLocal.uri, cover.uri, 'the legacy local cover is restored before editing');

  const changedChapterId = chapters[1].id;
  const longHtml = '<p>' +
    ('Bölüm ve yerel kapak aynı arka plan kaydında eksiksiz korunmalı. ').repeat(70_000) +
    '</p>';
  assert.ok(longHtml.length > 4_000_000);
  await act(async () => {
    app.api.edit(current => ({
      ...current,
      chapters: current.chapters.map(chapter => chapter.id === changedChapterId
        ? { ...chapter, html: longHtml }
        : chapter),
    }));
  });
  assert.equal(scheduled.size, 1);
  assert.equal([...scheduled.values()][0].delay, 350);

  let saved;
  await act(async () => {
    appState.emit('background');
    for (let attempt = 0; attempt < 30; attempt++) {
      saved = await store.readRecord(owner, id);
      if (saved.doc.chapters[1].html === longHtml && saved.coverLocal?.key === cover.key) break;
      await new Promise(resolve => setImmediate(resolve));
    }
  });
  assert.equal(scheduled.size, 0, 'background persistence cancels the debounce timer');
  assert.equal(legacy.has(storageKey), false);
  assert.equal(saved.coverLocal.key, cover.key);
  assert.equal(saved.coverLocal.uri, cover.uri);
  assert.equal(files.get(saved.coverLocal.uri), 'durable local cover bytes');
  assert.equal(saved.doc.chapters.length, chapters.length);
  for (let index = 0; index < chapters.length; index++) {
    assert.equal(saved.doc.chapters[index].id, chapters[index].id);
    assert.equal(saved.doc.chapters[index].html, index === 1 ? longHtml : chapters[index].html);
  }
  await act(async () => tree.unmount());

  const restartedStore = evaluate(storeSource, {
    '@/lib/writer-storage': { default: loadStorage(), __esModule: true },
    'expo-crypto': crypto,
  });
  const restartedMedia = loadWriterMedia(fileSystem, files).media;
  const restored = await restartedStore.readRecord(owner, id);
  const restoredCover = await restartedMedia.restoreImage(restored.coverLocal);
  assert.equal(restoredCover.key, cover.key);
  assert.equal(restoredCover.uri, cover.uri);
  assert.equal(files.get(restoredCover.uri), 'durable local cover bytes');
  assert.equal(restored.doc.chapters.length, chapters.length);
  for (let index = 0; index < chapters.length; index++) {
    assert.equal(restored.doc.chapters[index].id, chapters[index].id);
    assert.equal(restored.doc.chapters[index].html, index === 1 ? longHtml : chapters[index].html);
  }
});

test('online upload interrupted by backgrounding keeps the cover and long chapter until the final record is durable', async () => {
  const { loadStorage, legacy, files, fileSystem } = fixture();
  const owner = 'background-online-cover-owner';
  const id = 'background-online-cover-book';
  files.set('cache/processed-cover.jpg', 'durable local cover bytes');
  let releaseUploadRequest;
  const uploadRequest = new Promise(resolve => { releaseUploadRequest = resolve; });
  const mediaFixture = loadWriterMedia(fileSystem, files, { requestImpl: () => uploadRequest });
  const media = mediaFixture.media;
  const cover = await media.renderCover('cache/source-cover.jpg', 1200, 1800, { rotation: 0, zoom: 1, dx: 0, dy: 0 });

  const chapters = ['Online kapaklı kitabın ilk bölümü', 'Düzenlenecek uzun bölüm', 'Son bölüm'].map((title, index) => ({
    id: randomUUID(),
    title,
    html: `<h2>${title}</h2><p>` + (`Önceki çevrimiçi bölüm metni ${index + 1} korunmalı. `).repeat(14_000) + '</p>',
    image: null,
    music: null,
    status: 'draft',
  }));
  const doc = {
    title: 'Yükleme sürerken arka plana alınan kitap',
    description: 'Kapak yüklenirken düzenlenen uzun bölüm eksiksiz kalmalı.',
    genres: ['Roman'],
    ageRating: 'all',
    language: 'Türkçe',
    completion: 'ongoing',
    cover: null,
    chapters,
  };
  const store = evaluate(storeSource, {
    '@/lib/writer-storage': { default: loadStorage(), __esModule: true },
    'expo-crypto': crypto,
  });
  const storageKey = `afilli:writer:v1:book:${owner}:${id}`;
  legacy.set(storageKey, JSON.stringify({
    ...store.newRecord(owner, id, 'background-online-cover-local-book', doc),
    coverLocal: cover,
  }));

  const listeners = new Set();
  const appState = {
    addEventListener(_event, listener) {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
    emit(state) { for (const listener of listeners) listener(state); },
  };
  let nextTimer = 0;
  const scheduled = new Map();
  const app = loadWriterHook(store, media, owner, id, {
    appState,
    offline: false,
    globals: {
      setTimeout(callback, delay) {
        const handle = ++nextTimer;
        scheduled.set(handle, { callback, delay });
        return handle;
      },
      clearTimeout(handle) { scheduled.delete(handle); },
    },
  });
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(app.Harness));
    await new Promise(resolve => setImmediate(resolve));
  });
  for (let attempt = 0; attempt < 30 && mediaFixture.uploaded.requests === 0; attempt++)
    await act(async () => new Promise(resolve => setImmediate(resolve)));
  assert.equal(mediaFixture.uploaded.requests, 1, 'online load starts the pending cover upload');
  assert.equal(mediaFixture.uploaded.puts, 0, 'the signed upload request is still held');
  assert.equal(app.api.rec.coverLocal.key, cover.key);

  const changedChapterId = chapters[1].id;
  const longHtml = '<p>' +
    ('Bölüm metni, kapak isteği beklerken arka plana geçişte ve kayıt tamamlanana kadar korunmalı. ').repeat(65_000) +
    '</p>';
  assert.ok(longHtml.length > 4_000_000);
  await act(async () => {
    app.api.edit(current => ({
      ...current,
      chapters: current.chapters.map(chapter => chapter.id === changedChapterId
        ? { ...chapter, html: longHtml }
        : chapter),
    }));
  });
  assert.equal(scheduled.size, 1, 'the long chapter edit is waiting on the normal debounce');
  assert.equal((await store.readRecord(owner, id)).doc.chapters[1].html, chapters[1].html);

  let saved;
  await act(async () => {
    appState.emit('background');
    for (let attempt = 0; attempt < 60; attempt++) {
      saved = await store.readRecord(owner, id);
      if (saved.doc.chapters[1].html === longHtml) break;
      await new Promise(resolve => setImmediate(resolve));
    }
  });
  assert.equal(scheduled.size, 0, 'background persistence cancels the debounce timer');
  assert.equal(saved.coverLocal.key, cover.key, 'the pending upload does not clear the durable local reference');
  assert.equal(saved.coverLocal.uri, cover.uri);
  assert.equal(files.get(saved.coverLocal.uri), 'durable local cover bytes');
  assert.equal(saved.doc.chapters.length, chapters.length);
  for (let index = 0; index < chapters.length; index++) {
    assert.equal(saved.doc.chapters[index].id, chapters[index].id);
    assert.equal(saved.doc.chapters[index].html, index === 1 ? longHtml : chapters[index].html);
  }

  await act(async () => {
    releaseUploadRequest({ uploadUrl: 'https://upload.invalid/signed', id: 'upload-id' });
    for (let attempt = 0; attempt < 60; attempt++) {
      saved = await store.readRecord(owner, id);
      if (saved.doc.cover && saved.coverLocal === null) break;
      await new Promise(resolve => setImmediate(resolve));
    }
  });
  assert.equal(mediaFixture.uploaded.puts, 1);
  assert.equal(mediaFixture.uploaded.completions, 1);
  assert.equal(mediaFixture.uploaded.body.uri, cover.uri, 'upload reads the same durable local file');
  assert.equal(saved.coverLocal, null, 'the stale local reference clears only after upload and record persistence');
  assert.equal(saved.doc.cover, '/api/writer-media/12345678-1234-1234-1234-123456789012');
  assert.equal(saved.doc.chapters.length, chapters.length);
  for (let index = 0; index < chapters.length; index++) {
    assert.equal(saved.doc.chapters[index].id, chapters[index].id);
    assert.equal(saved.doc.chapters[index].html, index === 1 ? longHtml : chapters[index].html);
  }
  await act(async () => tree.unmount());
});
