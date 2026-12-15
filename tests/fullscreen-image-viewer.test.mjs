import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const viewer = await read('../components/ui/FullScreenImageViewer.tsx');
const covers = await read('../components/writer/parts.tsx');
const catalog = await read('../components/ui.tsx');
const profile = await read('../components/profile/ProfileHeader.tsx');
const chat = await read('../app/community-chat.tsx');
const privatePhoto = await read('../components/profile/PhotoMessage.tsx');

test('Android and Web viewer closes with the system back button or Escape', () => {
  assert.match(viewer, /onRequestClose=\{\(\) => closeImage\(image\?\.key\)\}/);
  assert.match(viewer, /event\.key === 'Escape'/);
  assert.match(viewer, /accessibilityLabel="Görseli kapat"/);
  assert.match(viewer, /contentFit="contain"/);
  assert.match(viewer, /Görsel yükleniyor/);
  assert.match(viewer, /Görsel açılamadı/);
  assert.match(viewer, /testID="fullscreen-image-close"/);
});

test('Book covers and profile images only become openable when an image exists', () => {
  assert.match(covers, /return uri \? \(/);
  assert.match(covers, /openImage\(uri, \(title \|\| 'Adsız kitap'\) \+ ' kapağı'\)/);
  assert.match(catalog, /Image\.resolveAssetSource\(book\.cover\)/);
  assert.match(profile, /disabled=\{!profile\.cover\}/);
  assert.match(profile, /openImage\(mediaUrl\(profile\.cover\)/);
  assert.match(profile, /disabled=\{!profile\.avatar\}/);
  assert.match(profile, /openImage\(mediaUrl\(profile\.avatar\)/);
});

test('Community photos retain the expiry gate and close the viewer when expired', () => {
  assert.match(chat, /if \(expired\) return;/);
  assert.match(chat, /getCommunityChatMedia\(id, \{ \.\.\.actorRequest\(owner\)/);
  assert.match(chat, /if \(expired\) closeImage\(viewerKey\)/);
  assert.match(chat, /openImage\(uri, 'Sohbette paylaşılan fotoğraf', viewerKey\)/);
  assert.match(chat, /Süresi doldu|fotoğrafın süresi doldu/i);
});

test('Existing private direct-photo access still checks expiry and account identity', () => {
  assert.match(privatePhoto, /if \(expired\) \{ setSource\(null\); setOpen\(false\); \}/);
  assert.match(privatePhoto, /getDirectPhoto\(photo\.id/);
  assert.match(privatePhoto, /if \(!on \|\| !alive\(\)\) throw Error\('Account changed'\)/);
});
