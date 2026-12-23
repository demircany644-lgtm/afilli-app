import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  createBookSharePreviewHtml,
  isFirstPublicRelease,
  publishedBookUrls,
} from '../src/lib/writer-publication-share.ts';
import {
  createBookShareDetails as createWebShareDetails,
  createTelegramShareUrl as createWebTelegramUrl,
} from '../../afilli-web/src/lib/book-share.ts';
import {
  createBookShareDetails as createMobileShareDetails,
  createTelegramShareUrl as createMobileTelegramUrl,
} from '../../lib/book-share.ts';

const initialRelease = {
  action: 'publish',
  previouslyPublished: false,
  publicationFirstAt: null,
  publishedAt: null,
  hasPublishedSnapshot: false,
  publicVisible: true,
};

test('only an eligible first public release receives the one-time share flag', () => {
  assert.equal(isFirstPublicRelease(initialRelease), true);
  assert.equal(isFirstPublicRelease({ ...initialRelease, action: 'publishChapter' }), true);
  assert.equal(isFirstPublicRelease({
    ...initialRelease, action: 'publishChapter', previouslyPublished: true,
  }), false, 'later chapter releases do not repeat the first-publication share prompt');
  for (const changed of [
    { action: 'unpublish' },
    { action: 'supporterChapter' },
    { action: 'draftChapter' },
    { previouslyPublished: true },
    { publicationFirstAt: new Date() },
    { publishedAt: new Date() },
    { hasPublishedSnapshot: true },
    { publicVisible: false },
  ]) {
    assert.equal(isFirstPublicRelease({ ...initialRelease, ...changed }), false, JSON.stringify(changed));
  }
});

test('book share URLs point at the preview bridge and canonical Afilli book route', () => {
  assert.deepEqual(publishedBookUrls('book-123'), {
    canonicalUrl: 'https://afilli.site/kitap/book-123',
    shareUrl: 'https://afilli.site/api/share/books/book-123',
  });
});

test('share preview safely renders cover metadata and redirects to the public book', () => {
  const html = createBookSharePreviewHtml({
    id: 'book-123',
    title: '<MASLAK & KIZ>',
    description: 'Hikâye <b>özel</b>',
    authorHandle: '@okur',
    coverUrl: '/api/writer-covers/forest.png',
  });
  assert.match(html, /og:title" content="&lt;MASLAK &amp; KIZ&gt; · Afilli"/);
  assert.match(html, /og:image" content="https:\/\/afilli\.site\/api\/writer-covers\/forest\.png"/);
  assert.match(html, /og:url" content="https:\/\/afilli\.site\/kitap\/book-123"/);
  assert.match(html, /http-equiv="refresh" content="0;url=https:\/\/afilli\.site\/kitap\/book-123"/);
  assert.match(html, /window\.location\.replace\("https:\/\/afilli\.site\/kitap\/book-123"\)/);
  assert.doesNotMatch(html, /<MASLAK/);
  assert.throws(() => createBookSharePreviewHtml({
    id: 'book-123', title: 'Kitap', description: '', authorHandle: 'okur', coverUrl: 'javascript:alert(1)',
  }), /HTTP or HTTPS/);
});

test('Web and mobile build identical share content without posting to social networks', () => {
  const book = { id: 'book 123', title: 'Gecenin Defteri', authorHandle: '@okur', cover: 'preset:forest' };
  const web = createWebShareDetails(book);
  const mobile = createMobileShareDetails(book);
  assert.deepEqual(web, mobile);
  assert.equal(web.authorHandle, '@okur');
  assert.equal(web.canonicalUrl, 'https://afilli.site/kitap/book%20123');
  assert.equal(web.shareUrl, 'https://afilli.site/api/share/books/book%20123');
  assert.equal(web.coverUrl, 'https://afilli.site/api/writer-covers/forest.png');
  assert.match(web.text, /Gecenin Defteri[\s\S]*Yazar: @okur[\s\S]*https:\/\/afilli\.site\/api\/share\/books/);
  assert.equal(
    createWebTelegramUrl(web),
    createMobileTelegramUrl(mobile),
  );
  assert.match(createWebTelegramUrl(web), /^https:\/\/t\.me\/share\/url\?/);
});

test('both clients show sharing only after the first publish response and keep all channels optional', async () => {
  const web = await readFile(new URL('../../afilli-web/src/pages/writer.tsx', import.meta.url), 'utf8');
  const mobile = await readFile(new URL('../../components/writer/WriterScreen.tsx', import.meta.url), 'utf8');
  const exactCongrats = 'Tebrikler! Kitabın başarıyla yayınlandı. Şimdi kitabını sosyal medyada paylaşarak daha fazla okuyucuya ulaşabilirsin.';
  assert.ok(web.includes(exactCongrats));
  assert.ok(mobile.includes(exactCongrats));
  assert.match(web, /if \(result\.firstPublication && result\.document\.cover\)/);
  assert.match(mobile, /result\.firstPublication && result\.document\.cover/);
  assert.match(web, /action === 'publishChapter'/);
  assert.match(mobile, /const result = await api\.act\(action, ch\.id\)/);
  for (const destination of ['instagram', 'tiktok', 'telegram']) {
    assert.ok(web.includes(`writer-share-${destination}`), `web ${destination} option`);
    assert.ok(mobile.includes(`writer-share-${destination}`), `mobile ${destination} option`);
  }
  assert.match(web, /navigator\.share/);
  assert.match(web, /navigator\.clipboard\.writeText/);
  assert.match(web, /firstPublicationShare\.coverUrl/);
  assert.match(mobile, /Share\.share/);
  assert.match(mobile, /Linking\.openURL/);
  assert.match(web, /closeFirstPublicationShare/);
  assert.match(mobile, /onClose=\{closeFirstPublicationShare\}/);
});
