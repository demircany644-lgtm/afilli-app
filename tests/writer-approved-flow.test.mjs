import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('writer route keeps home, shelf, and book editing states on the existing route', () => {
  const route = read('../app/(tabs)/write.tsx');
  assert.match(route, /shelf === '1'/);
  assert.match(route, /params: \{ shelf: '1' \}/);
  assert.match(route, /params: \{ book: id \}/);
  assert.match(route, /<WriterShelf/);
  assert.match(route, /<WriterScreen/);
});

test('writer additions use generated service hooks and keep review revision-scoped', () => {
  const source = read('../components/writer/WriterExtras.tsx');
  for (const hook of [
    'useGetWriterBook', 'useGetWriterSeries', 'useGetWriterShareRanking',
    'useCreateWriterSeries', 'useSetWriterBookSeries', 'useRequestWriterBookReview',
    'useRecordWriterShareIntent', 'useImportWriterDocument', 'useRequestWriterUpload',
    'useCompleteWriterUpload', 'useGetWriterAudioAccess',
  ]) assert.ok(source.includes(hook), `${hook} must be wired in the writer UI`);
  assert.match(source, /copyrightAccepted: true/);
  assert.match(source, /yalnızca bu revizyon/);
  assert.match(source, /İnceleme isteği isteğe bağlıdır/);
  assert.match(source, /yönetici onayı beklemen gerekmez/);
  assert.match(source, /WriterShareIntent/);
});

test('book and chapter publishing remain API-backed and chapter first release opens public access', () => {
  const screen = read('../components/writer/WriterScreen.tsx');
  const chapterList = read('../components/writer/ChapterList.tsx');
  assert.match(screen, /await api\.act\('publish'\)/);
  assert.match(screen, /await api\.act\(action, ch\.id\)/);
  assert.match(screen, /Bölümün yayınlandı!/);
  assert.match(screen, /result\.firstPublication && result\.document\.cover/);
  assert.match(chapterList, /Kitabı ve bölümü yayımla/);
});

test('supporter chapters and monthly share ranking explain real access and reward rules', () => {
  const source = read('../components/writer/WriterExtras.tsx');
  assert.match(source, /aktif, doğrulanmış Web IBAN Premium/);
  assert.match(source, /yalnızca sen getirirsin/);
  assert.match(source, /UTC ayının/);
  assert.match(source, /7 günlük Premium/);
  assert.match(source, /gönderi doğrulanmaz/);
  assert.match(source, /writer-supporter-chapter-/);
});
