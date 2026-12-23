import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

test('the five uploaded portraits map in order to the first five existing native books', () => {
  const catalog = read('artifacts/afilli/data/catalog.ts');
  const native = read('artifacts/afilli/data/bookArtwork.ts');
  const firstFive = catalog.split('export const BOOKS: Book[] = [')[1].split('\n];')[0]
    .split('\n  { id: ').slice(1, 6);

  assert.deepEqual(
    firstFive.map((entry) => entry.match(/^'([^']+)'/)?.[1]),
    ['golgelerin-mirasi', 'kisin-son-mektubu', 'altin-pusula', 'sisli-konak', 'ruya-kapani'],
  );
  assert.deepEqual(
    firstFive.map((entry) => entry.match(/cover: getBookCoverArtwork\('([^']+)'\), coverFit: 'contain'/)?.[1]),
    ['Gölgelerin Mirası', 'Kışın Son Mektubu', 'Altın Pusula', 'Sisli Konak', 'Rüya Kapanı'],
  );

  for (const [title, image] of [
    ['golgelerin mirasi', 'maslak.png'],
    ['kisin son mektubu', 'babam-nerede.png'],
    ['altin pusula', 'iki-katil-bir-kiz.png'],
    ['sisli konak', 'gizli-bir-sevda.png'],
    ['ruya kapani', 'saatci.png'],
  ]) {
    const safeImage = image.replaceAll('.', '\\.');
    assert.match(native, new RegExp(`'${title}': require\\('@/assets/images/books/${safeImage}'\\)`));
    const nativeImage = readFileSync(new URL(`assets/images/books/${image}`, root));
    assert.ok(nativeImage.length > 0);
    assert.deepEqual(
      nativeImage,
      readFileSync(new URL(`artifacts/afilli-web/src/assets/books/${image}`, root)),
      `${image} must be byte-identical on both platforms`,
    );
  }
});

test('web maps the same files and both readers preserve the MASLAK portrait', () => {
  const webArtwork = read('artifacts/afilli-web/src/lib/book-artwork.ts');
  const webCover = read('artifacts/afilli-web/src/lib/afilli.tsx');
  const webReader = read('artifacts/afilli-web/src/pages/reader.tsx');
  const nativeReader = read('artifacts/afilli/app/read/[id].tsx');
  const nativeCover = read('artifacts/afilli/components/ui.tsx');

  assert.match(webArtwork, /'golgelerin mirasi': maslak/);
  assert.match(webArtwork, /'kisin son mektubu': babamNerede/);
  assert.match(webArtwork, /'altin pusula': ikiKatilBirKiz/);
  assert.match(webArtwork, /'sisli konak': gizliBirSevda/);
  assert.match(webArtwork, /'ruya kapani': saatci/);
  assert.match(webCover, /localArtwork \?\? existingSrc/);
  assert.match(webCover, /localArtwork \? 'object-contain' : 'object-cover'/);
  assert.match(nativeCover, /resizeMode=\{book\.coverFit \?\? 'cover'\}/);
  assert.match(webReader, /fallbackChapterArtwork[\s\S]*?object-contain/);
  assert.match(nativeReader, /chapterArtwork[\s\S]*?resizeMode="contain"/);
});
