import assert from 'node:assert/strict';
import test from 'node:test';
import { createQuoteCardArtwork } from '../src/quote-card-image.ts';

test('quote card artwork preserves the quote, chapter, book, author and cover URL safely', () => {
  const artwork = createQuoteCardArtwork({
    quote: 'A & B <C> "D"',
    bookTitle: 'Kitap & Öykü',
    author: "Yazar'ın adı",
    chapterTitle: 'Bölüm <Bir>',
    coverUrl: 'https://example.test/cover.png?size=2&fit=cover',
  });

  assert.equal(artwork.width, 1080);
  assert.ok(artwork.height > 0);
  assert.match(artwork.svg, /A &amp; B &lt;C&gt; &quot;D&quot;/);
  assert.match(artwork.svg, /Kitap &amp; Öykü/);
  assert.match(artwork.svg, /Yazar&apos;ın adı/);
  assert.match(artwork.svg, /Bölüm &lt;Bir&gt;/);
  assert.match(artwork.svg, /https:\/\/example\.test\/cover\.png\?size=2&amp;fit=cover/);
  assert.doesNotMatch(artwork.svg, /<script|onload=/i);
});

test('quote card artwork includes the branded cover fallback and fits long selected quotes', () => {
  const quote = Array.from({ length: 520 }, (_, index) => `kelime${index}`).join(' ');
  const artwork = createQuoteCardArtwork({
    quote,
    bookTitle: 'Kapağı olmayan kitap',
    author: 'Afilli yazarı',
    chapterTitle: 'Uzun bölüm başlığı',
  });

  assert.ok(artwork.height > 1050, 'the image grows to retain a long quote');
  assert.match(artwork.svg, /id="cover-fallback"/);
  assert.match(artwork.svg, /Kapağı olmayan kitap/);
  assert.match(artwork.svg, /kelime0/);
  assert.match(artwork.svg, /kelime519/);
});
