import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const page = readFileSync(new URL('../app/bultenler.tsx', import.meta.url), 'utf8');
const composer = readFileSync(new URL('../components/bulletins/Composer.tsx', import.meta.url), 'utf8');
const card = readFileSync(new URL('../components/bulletins/BulletinCard.tsx', import.meta.url), 'utf8');
const quoteCard = readFileSync(new URL('../components/bulletins/QuoteCard.tsx', import.meta.url), 'utf8');
const reader = readFileSync(new URL('../app/authored-book/[id].tsx', import.meta.url), 'utf8');
const bookPicker = readFileSync(new URL('../components/bulletins/BookPicker.tsx', import.meta.url), 'utf8');

test('Android bulletin origin is persisted and the shared feed filters without changing pagination', () => {
  assert.match(composer, /sourcePlatform: Platform\.OS === 'web' \? 'web' as const : 'app' as const/);
  assert.match(page, /item\.sourcePlatform === sourceFilter/);
  assert.match(page, /sourceFilter === 'unknown'/);
  assert.match(page, /item\.sourcePlatform === null \|\| item\.sourcePlatform === undefined/);
  assert.match(page, /key: 'unknown', label: 'Kaynağı bilinmiyor'/);
  assert.match(page, /bulletin-filter-\$\{filter\.key\}/);
  assert.match(page, /const nextCursor = cursor \? pageCursor \?\? null : head\.data\?\.nextCursor \?\? null/);
  assert.match(card, /post\.sourcePlatform === 'web' \? 'Web' : 'Uygulama'/);
});

test('Android quote cards use own published chapters, show the real cover and open the selected chapter', () => {
  assert.match(composer, /key: 'quote', label: 'Alıntı Kartı'/);
  assert.match(bookPicker, /older\.map[\s\S]*?void pick\(x\.id\)/);
  assert.match(composer, /chapter\.status === 'published'/);
  assert.match(composer, /getReaderParagraphs\(selectedQuoteChapter\.html\)/);
  assert.match(composer, /quoteCard: d\.mode === 'quote'/);
  assert.match(card, /post\.book && post\.quoteCard/);
  assert.match(quoteCard, /useCoverUri\(book\.coverUrl \?\? book\.cover/);
  assert.match(quoteCard, /quoteChapter: quoteCard\.chapterId/);
  assert.match(reader, /quoteRequest/);
  assert.match(reader, /navigateChapter\(target\.id\)/);
  assert.match(quoteCard, /accessibilityRole="link"/);
});

test('Android quote cards export the selected content as a PNG through the native share sheet', () => {
  assert.match(quoteCard, /createQuoteCardArtwork/);
  assert.match(quoteCard, /toDataURL/);
  assert.match(quoteCard, /Sharing\.shareAsync/);
  assert.match(quoteCard, /mimeType: 'image\/png'/);
  assert.match(quoteCard, /coverUrl: shareCover/);
  assert.match(quoteCard, /Kapak alınamadı; kart yedek kapakla paylaşılacak/);
  assert.match(quoteCard, /allowImageExport = true/);
  assert.match(composer, /testID="quote-card-preview" allowImageExport=\{false\}/);
});
