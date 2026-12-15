import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('Android writer keeps the optional horizontal photo separate from chapter HTML', () => {
  const editor = read('components/writer/EditorPanel.tsx');
  const reader = read('app/authored-book/[id].tsx');
  const model = read('lib/writer-text.ts');
  assert.match(editor, /testID="writer-add-chapter-photo"/);
  assert.match(editor, /testID="writer-remove-chapter-photo"/);
  assert.match(editor, /chapters: document\.chapters\.map\(\(item\) => item\.id === chapter\.id \? \{ \.\.\.item, image: canonical \}/);
  assert.match(editor, /prepareInlineImage\(picked\.uri, picked\.width, picked\.height\)/);
  assert.match(reader, /cur\?\.image \? <ChapterPhoto/);
  assert.match(reader, /privatePreview \? 'private' : 'published'/);
  assert.match(reader, /recordReaderChapterRead\(bookId, cur\.id/);
  assert.match(model, /image: null/);
});

test('Web reader records chapter reads and exposes chapter-specific likes, comments, and image', () => {
  const reader = read('../afilli-web/src/pages/reader.tsx');
  assert.match(reader, /recordReaderChapterRead\(bookId, chapterId/);
  assert.match(reader, /setReaderLike\(bookId, chapterId/);
  assert.match(reader, /useGetBookCommentThreads/);
  assert.match(reader, /addAuthoredBookComment\(bookId/);
  assert.match(reader, /chap\.data\?\.chapterCommentCount/);
  assert.match(reader, /chap\.data\?\.readCount/);
  assert.match(reader, /data-testid="reader-chapter-photo"/);
  assert.match(reader, /meta\?\.image \? <img/);
});

test('Web writer uploads, previews, replaces, and removes an optional chapter image', () => {
  const writer = read('../afilli-web/src/pages/writer.tsx');
  const styles = read('../afilli-web/src/index.css');
  assert.match(writer, /const uploadChapterImage = async/);
  assert.match(writer, /updateChapter\(chapterId, current => \(\{ \.\.\.current, image: image\.url \}\)\)/);
  assert.match(writer, /data-testid="writer-chapter-photo"/);
  assert.match(writer, /accept="image\/jpeg,image\/png,image\/webp"/);
  assert.match(writer, /image: null/);
  assert.match(styles, /\.chapter-photo-preview \{[^}]*aspect-ratio:16\/9/s);
});
