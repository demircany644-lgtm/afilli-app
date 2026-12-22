import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('native book writer can create, edit and confirm deletion of characters and locations', async () => {
  const [writer, manager, store, text] = await Promise.all([
    read('../components/writer/WriterScreen.tsx'),
    read('../components/writer/BookEntities.tsx'),
    read('../lib/writer-store.ts'),
    read('../lib/writer-text.ts'),
  ]);
  assert.match(writer, /<BookEntities api=\{api\} \/>/);
  assert.match(manager, /api\.edit\(\(doc\) =>/);
  assert.match(manager, /current\.map\(\(item\) => item\.id === draft\.id/);
  assert.match(manager, /onConfirm=\{remove\}/);
  assert.match(store, /characters: doc\.characters \?\? \[\], locations: doc\.locations \?\? \[\]/);
  assert.match(store, /validEntities\(x\.characters\) && validEntities\(x\.locations\)/);
  assert.match(text, /cover: null, characters: \[\], locations: \[\], chapters:/);
});

test('native published book page shows the published guide without changing the home screen', async () => {
  const [book, shelf, home] = await Promise.all([
    read('../app/authored-book/[id].tsx'),
    read('../components/writer/BookEntityShelf.tsx'),
    read('../app/(tabs)/library.tsx'),
  ]);
  assert.match(book, /<BookEntityShelf characters=\{book\.characters \?\? \[\]\} locations=\{book\.locations \?\? \[\]\} night=\{night\} \/>/);
  assert.match(shelf, /testID="book-entity-shelf"/);
  assert.match(shelf, /item\.desc/);
  assert.doesNotMatch(home, /BookEntityShelf|Hikâye rehberi/);
});
