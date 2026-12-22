import assert from 'node:assert/strict';
import { renderParagraphCardSvg } from '../src/lib/paragraph-card.ts';

const card = renderParagraphCardSvg({
  bookTitle: 'Bir <kitap> & daha',
  chapterTitle: 'İlk "bölüm"',
  paragraphText: 'Sözler güvenle gösterilsin. '.repeat(20),
});

assert.match(card, /^<svg\b/);
assert.match(card, /Bir &lt;kitap&gt; &amp; daha/);
assert.match(card, /İlk &quot;bölüm&quot;/);
assert.match(card, /OKU/);
assert.doesNotMatch(card, /<script\b/i);
assert.match(card, /height="(?!760")\d+"/, 'long paragraphs need an expanded card height');
console.log('PASS: paragraph cards escape user-facing text and expand for long excerpts');
