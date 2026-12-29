import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');

test('new-book entry is duplicate guarded and opens one unique testable draft', () => {
  const start = read('components/writer/WriterStart.tsx');
  const hook = read('components/writer/useNewWriterBook.ts');
  const creation = read('lib/writer-create.ts');
  assert.match(start, /testID="writer-start-new"/);
  assert.match(start, /disabled=\{busy\}/);
  assert.match(hook, /if \(locked\.current \|\| !focused\.current\) return/);
  assert.match(hook, /createWriterBook\(owner, alive\)/);
  assert.match(creation, /randomUUID/);
});

test('book metadata, category picker, cover presets and chapter controls are bound to editable draft state', () => {
  const info = read('components/writer/BookInfo.tsx');
  const cover = read('components/writer/CoverCard.tsx');
  const chapter = read('components/writer/WriterChapterFields.tsx');
  for (const id of ['writer-title', 'writer-category-open', 'writer-description', 'writer-more-toggle', 'writer-category-sheet'])
    assert.ok(info.includes(`testID="${id}"`), `${id} exists`);
  assert.match(info, /onChangeText=\{\(t\) => api\.edit/);
  assert.match(info, /api\.edit\(\(d\) => \(\{ \.\.\.d, genres:/);
  for (const id of ['cover-upload', 'cover-preset-sheet', 'cover-gallery', 'cover-camera'])
    assert.ok(cover.includes(`testID="${id}"`), `${id} exists`);
  assert.match(cover, /api\.edit\(\(d\) => \(\{ \.\.\.d, cover: p\.cover \}\)\)/);
  for (const id of ['writer-chapter-title', 'writer-form-add-chapter', 'writer-form-save-chapter'])
    assert.ok(chapter.includes(`testID="${id}"`), `${id} exists`);
});

test('keyboard focus leaves an accessible save action above the always-mounted tab bar', () => {
  const writer = read('components/writer/WriterScreen.tsx');
  const root = read('app/_layout.tsx');
  const nav = read('components/BottomNavigation.tsx');
  const status = writer.indexOf('testID="writer-status"');
  const focusSave = writer.indexOf('testID="writer-focus-save"');
  const scroll = writer.indexOf('<KeyboardAwareScrollViewCompat');
  assert.ok(status >= 0 && status < focusSave && focusSave < scroll,
    'save action stays in the editor header rather than behind the keyboard or below the page');
  assert.match(writer, /accessibilityRole="button" accessibilityLabel="Taslağı kaydet"/);
  assert.match(writer, /testID="writer-focus-publish"/);
  assert.match(writer, /accessibilityLabel=\{published \? 'Güncellemeyi yayınla' : 'Yayınla'\}/);
  assert.match(writer, /bottomOffset=\{20\} keyboardShouldPersistTaps="handled"/);
  assert.match(writer, /if \(focus\) scrollRef\.current\?\.scrollTo\(\{ y: 0, animated: false \}\)/);
  assert.match(root, /accessMode === 'normal' && !fullscreenChat \? <BottomNavigation \/> : null/);
  assert.match(nav, /testID="bottom-navigation"/);
});

test('saved book refreshes the author shelf without replacing the main writer screen', () => {
  const writer = read('components/writer/WriterScreen.tsx');
  const routes = read('app/(tabs)/write.tsx');
  assert.match(writer, /const saveDraft = async/);
  assert.match(writer, /await api\.persistNow\(\)/);
  assert.match(writer, /const r = await api\.sync\(\)/);
  assert.match(writer, /refreshServer\(\)/);
  assert.match(routes, /<WriterShelf key=\{owner\} owner=\{owner\} offline=\{offline\} \/>/);
  assert.match(routes, /<WriterScreen key=\{owner \+ ':' \+ wanted\}/);
});

test('native drafts flush to owner storage when the app backgrounds or the writer screen closes', () => {
  const hook = read('components/writer/useWriterBook.ts');
  assert.match(hook, /if \(s !== 'active'\) \{ void flushRef\.current\?\.\(1500\)\.catch\(\(\) => undefined\); void persistNow\(\)\.catch\(\(\) => undefined\); \}/);
  assert.match(hook, /sub\.remove\(\); w\?\.removeEventListener\?\.\('pagehide', onHide\); w\?\.removeEventListener\?\.\('blur', onHide\); void persistNow\(\)\.catch\(\(\) => undefined\);/);
  assert.match(hook, /if \(dirty && offline\) return \{ kind: 'offline', text: 'Çevrimdışı · cihazda saklı '/);
});
