import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const screen = await readFile(new URL('../components/video/VideoScreens.tsx', import.meta.url), 'utf8');
const admin = await readFile(new URL('../app/admin.tsx', import.meta.url), 'utf8');

test('Özel offers a free access request when the account cannot upload videos', () => {
  assert.match(screen, /testID="video-subscribe"/);
  assert.match(screen, /publishAccess\.status === 'rejected' \|\| publishAccess\.status === 'expired' \? 'Yeniden başvur' : 'Abone ol'/);
  assert.match(screen, /Başvurun yönetici incelemesinde/);
});

test('Approved video access shows sharing guidance and keeps the upload action available', () => {
  assert.match(screen, /testID="video-publish-access-approved"/);
  assert.match(screen, /Videonu paylaşabilirsin/);
  assert.match(screen, /testID="video-upload-open"/);
});

test('Video playback records a unique-view total and displays it on the video', () => {
  assert.match(screen, /event\.currentTime > 0 && player\.playing\) trackView\(\)/);
  assert.match(screen, /recordVideoView\(item\.id, actorRequest\(userId\)\)/);
  assert.match(screen, /testID=\{`video-view-count-\$\{item\.id\}`\}/);
  assert.match(screen, /compactCount\(item\.viewCount\)\} izlenme/);
});

test('Video playback waits for media readiness before autoplay or a tap can start it', () => {
  assert.match(screen, /status === 'readyToPlay'\) \{\s+player\.play\(\)/);
  assert.match(screen, /if \(status === 'loading' \|\| status === 'idle'\) return;/);
});

test('Video surface sizes to the feed viewport while preserving the source aspect ratio', () => {
  assert.match(screen, /width: '100%', height: '100%'/);
  assert.match(screen, /contentFit="contain"/);
});

test('Expired access shows the 30-day limit and allows another request', () => {
  assert.match(screen, /testID="video-access-expired"/);
  assert.match(screen, /30 günlük video paylaşım süren doldu/);
  assert.match(screen, /publishAccess\.status === 'expired'/);
});

test('Administrators can review video access requests with approve and reject actions', () => {
  assert.match(admin, /useGetAdminVideoPublishAccessRequests/);
  assert.match(admin, /admin-video-publish-access-approve-/);
  assert.match(admin, /admin-video-publish-access-reject-/);
  assert.match(admin, /label=\{busyId === request\.id \? 'Kaydediliyor…' : 'Onayla'\}/);
  assert.match(admin, /label="Reddet"/);
});
