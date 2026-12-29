import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('Android writer records origin only on first server creation and can recover soft-deleted books', async () => {
  const [sync, shelf, screen, api] = await Promise.all([
    read('../lib/writer-sync.ts'),
    read('../components/writer/WriterShelf.tsx'),
    read('../components/writer/WriterScreen.tsx'),
    read('../api-spec/openapi.yaml'),
  ]);
  assert.match(sync, /p\.baseRevision === 0 \? \{ sourcePlatform: 'app' as const \}/);
  assert.match(shelf, /sourcePlatform: 'app'/);
  assert.match(shelf, /useGetDeletedWriterLibrary/);
  assert.match(shelf, /restoreMutation\.mutateAsync\(\{ id: book\.id \}\)/);
  assert.match(shelf, /writer-deleted-book-/);
  assert.match(shelf, /writer-restore-book-/);
  assert.match(shelf, /2 gün içinde geri yükle/);
  assert.match(shelf, /await deleted\.refetch\(\)/);
  assert.match(screen, /2 gün içinde Silinen kitaplar bölümünden geri yükleyebilirsin/);
  assert.match(screen, /testID="writer-focus-publish"/);
  assert.match(sync, /r\.baseRevision === 0 && !hasMeaningfulWriterContent\(r\.doc\)/);
  assert.match(api, /\/writer-books\/deleted:/);
  assert.match(api, /\/writer-books\/\{id\}\/restore:/);
});
