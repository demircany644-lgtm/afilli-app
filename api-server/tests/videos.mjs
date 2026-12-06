import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { videoCanonicalObject, videoSourceObject } from '../src/lib/bulletin-storage.ts';
import { sweepVideoMedia } from '../src/lib/video-cleanup.ts';
import { eventParser } from '../../lib/direct-message-state.ts';

if (process.env.NODE_ENV === 'production' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Video integration tests may run only against the development app and database.');
}

const tag = randomUUID().replaceAll('-', '');
const users = ['author', 'reader', 'other', 'admin', 'premium', 'applicant'].map(role => `af_video_${tag}_${role}`);
const emails = users.map((_, index) => `video-${index}-${tag}@example.com`);
const password = `Synthetic ${randomUUID()}`;
const bookId = randomUUID();
const premiumApplicationId = randomUUID();
const tmp = await mkdtemp(join(tmpdir(), 'afilli-video-test-'));
const videoPath = join(tmp, 'fixture.mp4');
const downloadedPath = join(tmp, 'downloaded.mp4');
const videoIds = [];
const streams = [];
const accessRequestIds = [];
let videoId = null;
let premiumVideoId = null;
let revokedUploadId = null;
const reportIds = [];
let checks = 0;
const base = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;

function requireFfmpeg(args) {
  const result = spawnSync('ffmpeg', args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`Synthetic MP4 fixture could not be generated: ${result.stderr.slice(-700)}`);
}
async function api(path, token, method = 'GET', data, expected = 200) {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const expectedStatuses = Array.isArray(expected) ? expected : [expected];
  assert.ok(expectedStatuses.includes(response.status),
    `${method} ${path}: expected ${expectedStatuses.join(' or ')}, received ${response.status}: ${await response.clone().text()}`);
  checks++;
  return expected === 204 ? null : response.json();
}

async function until(fn) {
  const end = Date.now() + 7000;
  while (!fn()) {
    if (Date.now() > end) throw new Error('Video event did not arrive through the preview proxy.');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function openEventStream(token) {
  const control = new AbortController();
  const events = [];
  const response = await fetch(base + '/message-events', { signal: control.signal, headers: { Authorization: `Bearer ${token}` } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const task = (async () => {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
        let end;
        while ((end = text.indexOf('\n\n')) >= 0) {
          const frame = text.slice(0, end);
          text = text.slice(end + 2);
          for (const line of frame.split('\n')) {
            if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)));
          }
        }
      }
    } catch (error) { if (!control.signal.aborted) throw error; }
  })();
  const result = { events, close: async () => { control.abort(); await task; } };
  streams.push(result);
  await until(() => events.some((event) => event.kind === 'ready'));
  return result;
}

async function cleanup() {
  await Promise.all(streams.map((connection) => connection.close().catch(() => {})));
  await Promise.all(videoIds.flatMap((id) => [
    videoSourceObject(id).delete({ ignoreNotFound: true }),
    videoCanonicalObject(id).delete({ ignoreNotFound: true }),
  ]));
  await pool.query('DELETE FROM social_notifications WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM conversations WHERE user_low=ANY($1::text[]) OR user_high=ANY($1::text[])', [users]);
  const auditIds = [...videoIds, ...reportIds, ...accessRequestIds];
  if (auditIds.length) await pool.query('DELETE FROM admin_audit WHERE target_id=ANY($1::text[])', [auditIds]);
  if (videoIds.length) {
    await pool.query('DELETE FROM video_moderation_audit WHERE video_id=ANY($1::uuid[])', [videoIds]);
    await pool.query('DELETE FROM video_reports WHERE video_id=ANY($1::uuid[])', [videoIds]);
    await pool.query('DELETE FROM videos WHERE id=ANY($1::uuid[])', [videoIds]);
  }
  if (accessRequestIds.length) {
    await pool.query('DELETE FROM video_publish_access_requests WHERE id=ANY($1::uuid[])', [accessRequestIds]);
  }
  await pool.query('DELETE FROM profile_follows WHERE follower_id=ANY($1::text[]) OR followed_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM book_reads WHERE book_id=$1 OR reader_id=ANY($2::text[])', [bookId, users]);
  await pool.query('DELETE FROM authored_books WHERE id=$1', [bookId]);
  await pool.query('DELETE FROM premium_memberships WHERE user_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM premium_applications WHERE id=$1', [premiumApplicationId]);
  await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [users]);
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
  const left = await pool.query(`SELECT
    (SELECT count(*)::int FROM community_users WHERE id=ANY($1::text[]))+
    (SELECT count(*)::int FROM afilli_auth_accounts WHERE user_id=ANY($1::text[]))+
    (SELECT count(*)::int FROM authored_books WHERE id=$2)+
    (SELECT count(*)::int FROM book_reads WHERE book_id=$2 OR reader_id=ANY($1::text[]))+
    (SELECT count(*)::int FROM video_publish_access_requests WHERE id=ANY($3::uuid[])) AS count`,
  [users, bookId, accessRequestIds]);
  assert.equal(left.rows[0].count, 0, 'Synthetic user, book, or reading fixtures were not fully removed.');
  if (videoIds.length) {
    const media = await Promise.all(videoIds.flatMap((id) => [videoSourceObject(id).exists(), videoCanonicalObject(id).exists()]));
    assert.equal(media.some(([exists]) => exists), false, 'Synthetic video objects were not fully removed.');
    const leftovers = await pool.query(
      `SELECT (SELECT count(*)::int FROM videos WHERE id=ANY($1::uuid[]))+
        (SELECT count(*)::int FROM video_reports WHERE video_id=ANY($1::uuid[]))+
        (SELECT count(*)::int FROM video_moderation_audit WHERE video_id=ANY($1::uuid[]))+
        (SELECT count(*)::int FROM admin_audit WHERE target_id=ANY($2::text[])) AS count`,
      [videoIds, [...videoIds, ...reportIds]],
    );
    assert.equal(leftovers.rows[0].count, 0, 'Synthetic moderation records were not fully cleaned.');
  }
  await rm(tmp, { recursive: true, force: true });
}

try {
  const parserEvents = [];
  const parseStream = eventParser((event) => parserEvents.push(event));
  const parserVideoId = randomUUID();
  parseStream(`data: {"kind":"video","videoId":"${parserVideoId}","notifi`);
  parseStream('cation":true}\n\n');
  parseStream('data: {"kind":"video","videoId":"not-a-uuid","notification":true}\n\n');
  assert.deepEqual(parserEvents, [{ kind: 'video', videoId: parserVideoId, notification: true }],
    'The mobile SSE parser recognizes chunk-split video hints and rejects malformed IDs.');
  checks++;

  requireFfmpeg([
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x4b315f:s=540x960:r=15',
    '-t', '1', '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', '-y', videoPath,
  ]);
  const bytes = await readFile(videoPath);
  assert.ok(bytes.length >= 16 && bytes.toString('ascii', 4, 8) === 'ftyp');

  const passwordHash = await hashPassword(password);
  for (const [index, id] of users.entries()) {
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, `VideoTest${index}-${tag}`]);
    await pool.query('INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified) VALUES($1,$2,$3,true)', [id, emails[index], passwordHash]);
  }
  await pool.query("UPDATE afilli_auth_accounts SET role='admin' WHERE user_id=$1", [users[3]]);
  await pool.query(`INSERT INTO authored_books(id,author_id,local_id,title,body,publication)
    VALUES($1,$2,$3,'Synthetic video badge fixture','test-only','published')`, [bookId, users[0], `video-${tag}`]);
  await pool.query('INSERT INTO book_reads(book_id,reader_id) VALUES($1,$2)', [bookId, users[1]]);
  await pool.query(`INSERT INTO premium_applications(id,user_id,package_id,package_identifier,product_id,product_identifier,plan_name,status,decision)
    VALUES($1,$2,'video-test','video-test','video-test','video-test','Video test Premium','active','free')`,
  [premiumApplicationId, users[4]]);
  await pool.query(`INSERT INTO premium_memberships(user_id,application_id,source,status)
    VALUES($1,$2,'free','active')`, [users[4], premiumApplicationId]);

  const sessions = await Promise.all(emails.map(email => api('/auth/login', null, 'POST', { email, password })));
  const [authorToken, readerToken, otherToken, adminToken, premiumToken, applicantToken] = sessions.map(session => session.token);
  const [readerEvents, otherEvents] = await Promise.all([openEventStream(readerToken), openEventStream(otherToken)]);

  const initialReaderFeed = await api('/videos/feed', applicantToken);
  assert.equal(initialReaderFeed.canUpload, false);
  assert.equal(initialReaderFeed.publishAccess.status, 'none');
  await api('/videos/uploads', applicantToken, 'POST', { contentType: 'video/mp4', size: bytes.length }, 403);
  const readerApplications = await Promise.all([
    api('/videos/publish-access-requests', applicantToken, 'POST', undefined, [200, 201]),
    api('/videos/publish-access-requests', applicantToken, 'POST', undefined, [200, 201]),
  ]);
  assert.equal(readerApplications[0].id, readerApplications[1].id,
    'Concurrent taps create one pending video-publishing request.');
  assert.equal(readerApplications[0].status, 'pending');
  accessRequestIds.push(readerApplications[0].id);
  const rejectedApplication = await api('/videos/publish-access-requests', otherToken, 'POST', undefined, 201);
  assert.equal(rejectedApplication.status, 'pending');
  accessRequestIds.push(rejectedApplication.id);
  await api('/admin/video-publish-access-requests', applicantToken, 'GET', undefined, 403);
  const requestQueue = await api('/admin/video-publish-access-requests?offset=0', adminToken);
  assert.ok(requestQueue.items.some((item) => item.id === readerApplications[0].id));
  await api(`/admin/video-publish-access-requests/${readerApplications[0].id}/decision`, applicantToken, 'POST',
    { decision: 'approve', reason: 'Yetki testi' }, 403);
  const approvedAccess = await api(`/admin/video-publish-access-requests/${readerApplications[0].id}/decision`, adminToken, 'POST',
    { decision: 'approve', reason: 'Uygun başvuru' });
  assert.equal(approvedAccess.status, 'approved');
  const readerApprovedFeed = await api('/videos/feed', applicantToken);
  assert.equal(readerApprovedFeed.canUpload, true);
  assert.equal(readerApprovedFeed.publishAccess.status, 'approved');
  assert.equal(
    Math.round((Date.parse(readerApprovedFeed.publishAccess.expiresAt) - Date.parse(readerApprovedFeed.publishAccess.decidedAt)) / 86_400_000),
    30,
    'Approved access must expire 30 days after the administrator decision.',
  );
  const approvedUpload = await api('/videos/uploads', applicantToken, 'POST', { contentType: 'video/mp4', size: bytes.length }, 201);
  videoIds.push(approvedUpload.id);
  await api(`/admin/video-publish-access-requests/${readerApplications[0].id}/decision`, adminToken, 'POST',
    { decision: 'approve', reason: 'Tekrar karar' }, 409);
  await pool.query(
    `UPDATE video_publish_access_requests SET decided_at=clock_timestamp()-interval '31 days' WHERE id=$1`,
    [readerApplications[0].id],
  );
  const expiredAccessFeed = await api('/videos/feed', applicantToken);
  assert.equal(expiredAccessFeed.canUpload, false);
  assert.equal(expiredAccessFeed.publishAccess.status, 'expired');
  assert.equal(expiredAccessFeed.publishAccess.expiresAt !== null, true);
  await api('/videos/uploads', applicantToken, 'POST', { contentType: 'video/mp4', size: bytes.length }, 403);
  const renewedAccess = await api('/videos/publish-access-requests', applicantToken, 'POST', undefined, 201);
  assert.notEqual(renewedAccess.id, readerApplications[0].id);
  assert.equal(renewedAccess.status, 'pending');
  accessRequestIds.push(renewedAccess.id);
  const rejectedAccess = await api(`/admin/video-publish-access-requests/${rejectedApplication.id}/decision`, adminToken, 'POST',
    { decision: 'reject', reason: 'Şu an uygun değil' });
  assert.equal(rejectedAccess.status, 'rejected');
  const otherRejectedFeed = await api('/videos/feed', otherToken);
  assert.equal(otherRejectedFeed.canUpload, false);
  assert.equal(otherRejectedFeed.publishAccess.status, 'rejected');
  assert.equal(otherRejectedFeed.publishAccess.decisionReason, 'Şu an uygun değil');
  await api('/videos/uploads', otherToken, 'POST', { contentType: 'video/mp4', size: bytes.length }, 403);
  const resubmittedAccess = await api('/videos/publish-access-requests', otherToken, 'POST', undefined, 201);
  assert.notEqual(resubmittedAccess.id, rejectedApplication.id);
  assert.equal(resubmittedAccess.status, 'pending');
  accessRequestIds.push(resubmittedAccess.id);

  await api('/videos/uploads', otherToken, 'POST', { contentType: 'video/mp4', size: bytes.length }, 403);
  const upload = await api('/videos/uploads', authorToken, 'POST', { contentType: 'video/mp4', size: bytes.length }, 201);
  videoId = upload.id;
  videoIds.push(videoId);
  const put = await fetch(upload.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'video/mp4' }, body: bytes });
  assert.ok(put.ok, `Synthetic development object upload failed: ${put.status}`);
  checks++;

  const published = await api(`/videos/uploads/${videoId}/complete`, authorToken, 'POST', {
    caption: 'Gece yolunda kısa bir test sahnesi',
    audioName: 'Özgün ses',
    durationMs: 1000,
  });
  assert.equal(published.id, videoId);
  assert.equal(published.author.id, users[0]);
  assert.equal(published.caption, 'Gece yolunda kısa bir test sahnesi');
  assert.ok(published.videoUrl.startsWith('https://'));
  await until(() => readerEvents.events.some((event) => event.kind === 'video' && event.videoId === videoId));
  assert.equal(readerEvents.events.find((event) => event.kind === 'video' && event.videoId === videoId)?.notification, false);
  assert.ok(otherEvents.events.some((event) => event.kind === 'video' && event.videoId === videoId),
    'A second signed-in device must receive the public video invalidation hint.');

  const publishedAgain = await api(`/videos/uploads/${videoId}/complete`, authorToken, 'POST', {
    caption: 'Gece yolunda kısa bir test sahnesi',
    audioName: 'Özgün ses',
    durationMs: 1000,
  });
  assert.equal(publishedAgain.id, videoId, 'Publishing retry must return the same video.');

  const feed = await api('/videos/feed', readerToken);
  assert.equal(feed.canUpload, false);
  assert.ok(feed.items.some(item => item.id === videoId));
  const feedItem = feed.items.find(item => item.id === videoId);
  assert.equal(feedItem.author.id, users[0]);
  const authorFeed = await api('/videos/feed', authorToken);
  assert.equal(authorFeed.canUpload, true, 'A current Popular Writer must see the video-share option in Özel.');
  const unapprovedViewerFeed = await api('/videos/feed', otherToken);
  assert.equal(unapprovedViewerFeed.canUpload, false, 'A user without upload approval still views published videos.');
  assert.equal(unapprovedViewerFeed.items.find(item => item.id === videoId).viewCount, 0);

  const simultaneousViews = await Promise.all([
    api(`/videos/${videoId}/views`, otherToken, 'POST'),
    api(`/videos/${videoId}/views`, otherToken, 'POST'),
  ]);
  assert.equal(simultaneousViews.filter((view) => view.counted).length, 1,
    'Concurrent view requests from one account create one unique view.');
  assert.ok(simultaneousViews.every((view) => view.viewCount === 1));
  const repeatedView = await api(`/videos/${videoId}/views`, otherToken, 'POST');
  assert.deepEqual(repeatedView, { counted: false, viewCount: 1 }, 'A repeat view by the same account does not inflate the count.');
  const secondViewer = await api(`/videos/${videoId}/views`, readerToken, 'POST');
  assert.deepEqual(secondViewer, { counted: true, viewCount: 2 });
  const authorView = await api(`/videos/${videoId}/views`, authorToken, 'POST');
  assert.deepEqual(authorView, { counted: false, viewCount: 2 }, 'The creator cannot inflate views on their own video.');
  assert.equal((await api(`/videos/${videoId}`, otherToken)).viewCount, 2);

  const expiryCheck = await pool.query(
    `SELECT expires_at=(published_at+interval '30 days') AS correct FROM videos WHERE id=$1`, [videoId],
  );
  assert.equal(expiryCheck.rows[0].correct, true, 'Each publication receives a 30-day expiration from its publication instant.');

  const revokedUpload = await api('/videos/uploads', premiumToken, 'POST', { contentType: 'video/mp4', size: bytes.length }, 201);
  revokedUploadId = revokedUpload.id; videoIds.push(revokedUploadId);
  await pool.query("UPDATE premium_memberships SET status='revoked',revoked_at=clock_timestamp() WHERE user_id=$1", [users[4]]);
  await api(`/videos/uploads/${revokedUploadId}/complete`, premiumToken, 'POST', {
    caption: 'Bu yükleme yetki kaldırıldıktan sonra reddedilmeli',
  }, 403);
  await pool.query("UPDATE premium_memberships SET status='active',revoked_at=NULL WHERE user_id=$1", [users[4]]);

  const premiumUpload = await api('/videos/uploads', premiumToken, 'POST', { contentType: 'video/mp4', size: bytes.length }, 201);
  premiumVideoId = premiumUpload.id; videoIds.push(premiumVideoId);
  const premiumPut = await fetch(premiumUpload.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'video/mp4' }, body: bytes });
  assert.ok(premiumPut.ok, `Synthetic Premium object upload failed: ${premiumPut.status}`);
  checks++;
  const premiumPublished = await api(`/videos/uploads/${premiumVideoId}/complete`, premiumToken, 'POST', {
    caption: 'Bireysel Premium yetkisi ile yüklenen video',
  });
  assert.equal(premiumPublished.id, premiumVideoId);
  const premiumFeed = await api('/videos/feed', premiumToken);
  assert.equal(premiumFeed.canUpload, true, 'Individually active Premium grants upload access.');
  assert.ok(premiumFeed.items.some((item) => item.id === premiumVideoId));

  // The published object is a separate immutable copy from the still-valid
  // signed upload URL. Replacing the temporary source must not replace playback.
  const poisonSource = Buffer.from('not a playable video source');
  const overwrite = await fetch(upload.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'video/mp4' }, body: poisonSource });
  assert.ok(overwrite.ok, `Signed source overwrite request failed: ${overwrite.status}`);
  checks++;
  const mediaResponse = await fetch(published.videoUrl);
  assert.equal(mediaResponse.status, 200);
  const downloaded = Buffer.from(await mediaResponse.arrayBuffer());
  assert.equal(createHash('sha256').update(downloaded).digest('hex'), createHash('sha256').update(bytes).digest('hex'));
  await writeFile(downloadedPath, downloaded);
  const probe = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height',
    '-of', 'json', downloadedPath], { encoding: 'utf8' });
  assert.equal(probe.status, 0, `Stored video could not be decoded: ${probe.stderr}`);
  const stream = JSON.parse(probe.stdout).streams?.[0];
  assert.equal(stream?.codec_name, 'h264');
  assert.equal(stream?.width, 540);
  assert.equal(stream?.height, 960);
  checks++;

  await api(`/profiles/${users[0]}/follow`, readerToken, 'PUT', { following: true });
  const followed = await api(`/videos/${videoId}`, readerToken);
  assert.equal(followed.author.following, true);

  const like = await api(`/videos/${videoId}/like`, readerToken, 'PUT', { liked: true });
  assert.equal(like.likeCount, 1);
  await until(() => readerEvents.events.filter((event) => event.kind === 'video' && event.videoId === videoId).length >= 2);
  assert.equal(readerEvents.events.filter((event) => event.kind === 'video' && event.videoId === videoId).at(-1)?.notification, true);
  const likeNotices = (await api('/book-notifications', authorToken)).items.filter((item) => item.kind === 'video_like' && item.videoId === videoId);
  assert.equal(likeNotices.length, 1, 'A new like creates exactly one in-app notification for the video author.');
  assert.equal((await api(`/videos/${videoId}/like`, readerToken, 'PUT', { liked: true })).likeCount, 1);
  assert.equal((await api(`/videos/${videoId}/like`, readerToken, 'PUT', { liked: false })).likeCount, 0);
  assert.equal((await api(`/videos/${videoId}/like`, otherToken, 'PUT', { liked: true })).likeCount, 1,
    'A viewer without publishing approval can like the video.');
  await api(`/videos/${videoId}/like`, otherToken, 'PUT', { liked: false });
  await api(`/videos/${videoId}/save`, readerToken, 'PUT', { saved: true });
  await api(`/videos/${videoId}/save`, readerToken, 'PUT', { saved: true });
  assert.ok((await api('/videos/saved', readerToken)).items.some(item => item.id === videoId));
  await api(`/videos/${videoId}/save`, readerToken, 'PUT', { saved: false });
  assert.ok(!(await api('/videos/saved', readerToken)).items.some(item => item.id === videoId));

  const commentInput = { clientId: randomUUID(), body: 'Sentetik test yorumu' };
  const commentsBefore = readerEvents.events.filter((event) => event.kind === 'video' && event.videoId === videoId).length;
  const comment = await api(`/videos/${videoId}/comments`, readerToken, 'POST', commentInput, 201);
  await until(() => readerEvents.events.filter((event) => event.kind === 'video' && event.videoId === videoId).length > commentsBefore);
  assert.equal(readerEvents.events.filter((event) => event.kind === 'video' && event.videoId === videoId).at(-1)?.notification, true);
  const commentNotices = (await api('/book-notifications', authorToken)).items.filter((item) => item.kind === 'video_comment' && item.videoId === videoId);
  assert.equal(commentNotices.length, 1, 'An idempotent comment retry creates exactly one in-app notification.');
  assert.equal(JSON.stringify(readerEvents.events).includes(commentInput.body), false, 'Realtime video hints must not include comment text.');
  const duplicateComment = await api(`/videos/${videoId}/comments`, readerToken, 'POST', commentInput, 201);
  assert.equal(comment.comment.id, duplicateComment.comment.id);
  assert.equal(comment.commentCount, 1);
  await api(`/videos/${videoId}/comments`, readerToken, 'POST', { ...commentInput, body: 'İçerik değişti' }, 409);
  const comments = await api(`/videos/${videoId}/comments`, otherToken);
  assert.equal(comments.items[0].body, 'Sentetik test yorumu');
  await api(`/videos/${videoId}/comments/${comment.comment.id}`, otherToken, 'DELETE', undefined, 403);
  await api(`/videos/${videoId}/comments/${comment.comment.id}`, readerToken, 'DELETE', undefined, 204);
  assert.equal((await api(`/videos/${videoId}/comments`, readerToken)).items.length, 0);
  const unapprovedComment = await api(`/videos/${videoId}/comments`, otherToken, 'POST', {
    clientId: randomUUID(), body: 'Abone olmayan izleyicinin yorumu',
  }, 201);
  assert.equal(unapprovedComment.commentCount, 1, 'A viewer without publishing approval can comment.');
  await api(`/videos/${videoId}/comments/${unapprovedComment.comment.id}`, otherToken, 'DELETE', undefined, 204);
  assert.equal((await api(`/videos/${videoId}/comments`, readerToken)).items.length, 0);

  const conversation = await api('/conversations', authorToken, 'POST', { peerId: users[1] }, 200);
  const shareInput = { clientId: randomUUID(), body: '', sharedVideoId: videoId };
  const share = await api(`/conversations/${conversation.id}/messages`, authorToken, 'POST', shareInput, 201);
  const shareRetry = await api(`/conversations/${conversation.id}/messages`, authorToken, 'POST', shareInput, 201);
  assert.equal(share.id, shareRetry.id);
  assert.equal(share.sharedVideo.id, videoId);
  assert.equal((await api(`/conversations/${conversation.id}`, readerToken)).lastMessage, 'Video paylaşıldı');
  assert.equal((await api(`/conversations/${conversation.id}/messages`, readerToken)).items[0].sharedVideo.id, videoId);

  await api(`/videos/${videoId}/reports`, null, 'POST', { reason: 'spam' }, 401);
  await api(`/videos/${videoId}/reports`, authorToken, 'POST', { reason: 'spam' }, 400);
  await api(`/videos/${videoId}/reports`, readerToken, 'POST', { reason: 'unknown_reason' }, 400);
  await api(`/videos/${videoId}/reports`, readerToken, 'POST', { reason: 'spam', details: 'x'.repeat(501) }, 400);
  const firstReport = await api(`/videos/${videoId}/reports`, readerToken, 'POST', {
    reason: 'spam', details: 'Sentetik rapor testi',
  }, 200);
  reportIds.push(firstReport.id);
  assert.equal(firstReport.status, 'pending');
  assert.equal(firstReport.alreadyReported, false);
  const duplicateReports = await Promise.all([0, 1].map(() => api(`/videos/${videoId}/reports`, readerToken, 'POST', {
    reason: 'spam', details: 'Aynı kullanıcı tekrar gönderiyor',
  }, 200)));
  for (const duplicateReport of duplicateReports) {
    assert.equal(duplicateReport.id, firstReport.id);
    assert.equal(duplicateReport.alreadyReported, true);
  }
  const otherReport = await api(`/videos/${videoId}/reports`, otherToken, 'POST', {
    reason: 'copyright', details: 'İkinci sentetik kullanıcı',
  }, 200);
  reportIds.push(otherReport.id);
  assert.notEqual(otherReport.id, firstReport.id);
  const reportRows = await pool.query(
    `SELECT count(*)::int AS count,max(duplicate_count)::int AS duplicate_count
      FROM video_reports WHERE video_id=$1`, [videoId],
  );
  assert.equal(reportRows.rows[0].count, 2, 'Unique reporter-video pairs must not create duplicate rows.');
  assert.equal(reportRows.rows[0].duplicate_count, 2);

  await api('/admin/video-reports?status=pending', readerToken, 'GET', undefined, 403);
  await api(`/admin/video-reports/${firstReport.id}`, readerToken, 'PATCH',
    { action: 'dismiss', reason: 'Yönetici yetkisi gerekli' }, 403);
  const pendingReports = await api('/admin/video-reports?status=pending', adminToken);
  assert.equal(pendingReports.total, 2);
  const queuedDuplicate = pendingReports.items.find(item => item.id === firstReport.id);
  assert.equal(queuedDuplicate?.duplicateCount, 2);
  assert.equal(queuedDuplicate?.authorNickname, `VideoTest0-${tag}`);
  assert.equal(queuedDuplicate?.reporterNickname, `VideoTest1-${tag}`);

  const dismissed = await api(`/admin/video-reports/${firstReport.id}`, adminToken, 'PATCH',
    { action: 'dismiss', reason: 'İçerik kurallara uygun.' });
  assert.equal(dismissed.status, 'dismissed');
  assert.equal(dismissed.moderationHidden, false);
  assert.ok((await api('/videos/feed', readerToken)).items.some(item => item.id === videoId),
    'Dismissing an unsupported report must leave the video public.');
  await api(`/admin/video-reports/${firstReport.id}`, adminToken, 'PATCH',
    { action: 'dismiss', reason: 'İkinci karar' }, 409);

  const hidden = await api(`/admin/video-reports/${otherReport.id}`, adminToken, 'PATCH',
    { action: 'hide', reason: 'İncelemede topluluk kuralı ihlali doğrulandı.' });
  assert.equal(hidden.status, 'hidden');
  assert.equal(hidden.moderationHidden, true);
  const retainedMedia = await fetch(published.videoUrl);
  assert.equal(retainedMedia.status, 200, 'Moderation hide must not delete the finalized playback copy.');
  await retainedMedia.body?.cancel();
  checks++;
  assert.equal((await api('/admin/video-reports?status=pending', adminToken)).total, 0,
    'Hiding a video must close all remaining pending reports for it.');
  assert.equal((await api('/admin/video-reports?status=hidden', adminToken)).total, 1);
  assert.ok(!(await api('/videos/feed', readerToken)).items.some(item => item.id === videoId));
  await api(`/videos/${videoId}`, readerToken, 'GET', undefined, 404);
  await api(`/videos/${videoId}/comments`, readerToken, 'GET', undefined, 404);
  await api(`/videos/${videoId}/like`, readerToken, 'PUT', { liked: true }, 404);
  await api(`/videos/${videoId}/save`, readerToken, 'PUT', { saved: true }, 404);
  assert.equal((await api(`/conversations/${conversation.id}/messages`, readerToken)).items[0].sharedVideo, null,
    'Existing shared-message previews must not expose a hidden video.');
  const auditRows = await pool.query(
    `SELECT action,count(*)::int AS count FROM video_moderation_audit
      WHERE video_id=$1 GROUP BY action`, [videoId],
  );
  const auditCounts = Object.fromEntries(auditRows.rows.map(row => [row.action, row.count]));
  assert.equal(auditCounts.report_submitted, 2);
  assert.equal(auditCounts.report_duplicate, 2);
  assert.equal(auditCounts.report_dismissed, 1);
  assert.equal(auditCounts.video_hidden, 1);
  const governance = await pool.query(
    `SELECT count(*)::int AS count FROM admin_audit
      WHERE actor_id=$1 AND target_type='video' AND target_id=$2 AND action='video.report.hide'`,
    [users[3], videoId],
  );
  assert.equal(governance.rows[0].count, 1, 'Administrator hide decisions must also enter the shared admin history.');

  await api(`/videos/${videoId}`, readerToken, 'DELETE', undefined, 403);
  await api(`/videos/${videoId}`, authorToken, 'DELETE', undefined, 204);
  const deletion = await pool.query(
    `SELECT deleted_by,(SELECT count(*)::int FROM video_moderation_audit
      WHERE video_id=$1 AND action='video_deleted') AS count FROM videos WHERE id=$1`, [videoId],
  );
  assert.equal(deletion.rows[0].deleted_by, users[0]);
  assert.equal(deletion.rows[0].count, 1, 'Author deletion must be audited exactly once.');
  await api(`/videos/${videoId}`, authorToken, 'DELETE', undefined, 204);
  const deletionRetry = await pool.query(
    `SELECT count(*)::int AS count FROM video_moderation_audit WHERE video_id=$1 AND action='video_deleted'`, [videoId],
  );
  assert.equal(deletionRetry.rows[0].count, 1, 'Delete retries must not produce duplicate audit events.');
  await api(`/videos/${videoId}`, readerToken, 'GET', undefined, 404);
  assert.equal((await api(`/conversations/${conversation.id}/messages`, readerToken)).items[0].sharedVideo, null);

  await api(`/videos/${premiumVideoId}/save`, readerToken, 'PUT', { saved: true });
  assert.ok((await api('/videos/saved', readerToken)).items.some((item) => item.id === premiumVideoId));
  const expiringConversation = await api('/conversations', premiumToken, 'POST', { peerId: users[1] });
  await pool.query(`UPDATE videos SET expires_at=NULL,published_at=clock_timestamp()-interval '31 days' WHERE id=$1`, [premiumVideoId]);
  assert.ok(!(await api('/videos/feed', premiumToken)).items.some((item) => item.id === premiumVideoId),
    'Legacy videos older than 30 days are hidden even before the cleanup sweep runs.');
  assert.ok(!(await api('/videos/saved', readerToken)).items.some((item) => item.id === premiumVideoId));
  await api(`/videos/${premiumVideoId}`, premiumToken, 'GET', undefined, 404);
  await api(`/videos/${premiumVideoId}/like`, premiumToken, 'PUT', { liked: true }, 404);
  await api(`/videos/${premiumVideoId}/comments`, premiumToken, 'GET', undefined, 404);
  await api(`/videos/${premiumVideoId}/save`, premiumToken, 'PUT', { saved: true }, 404);
  await api(`/conversations/${expiringConversation.id}/messages`, premiumToken, 'POST', {
    clientId: randomUUID(), body: '', sharedVideoId: premiumVideoId,
  }, 422);
  const oldExpiryEvents = readerEvents.events.filter((event) => event.kind === 'video' && event.videoId === premiumVideoId).length;
  await sweepVideoMedia([premiumVideoId]);
  const expiredRow = await pool.query(
    `SELECT status,expires_at=(published_at+interval '30 days') AS correct FROM videos WHERE id=$1`, [premiumVideoId],
  );
  assert.equal(expiredRow.rows[0].status, 'expired');
  assert.equal(expiredRow.rows[0].correct, true, 'The server sweep backfills the original 30-day publication deadline.');
  await until(() => readerEvents.events.filter((event) => event.kind === 'video' && event.videoId === premiumVideoId).length > oldExpiryEvents);
  await pool.query(`UPDATE videos SET deleted_at=clock_timestamp()-interval '11 minutes' WHERE id=$1`, [premiumVideoId]);
  await sweepVideoMedia([premiumVideoId]);
  const canonicalCleanup = await pool.query('SELECT canonical_cleaned_at IS NOT NULL AS cleaned FROM videos WHERE id=$1', [premiumVideoId]);
  assert.equal(canonicalCleanup.rows[0].cleaned, true, 'Expired playback files are removed only after the safety grace.');
  assert.equal((await videoCanonicalObject(premiumVideoId).exists())[0], false);

  console.log(`Video integration checks passed: ${checks} API/storage checks; only synthetic users and media were created.`);
} finally {
  try { await cleanup(); } finally { await pool.end(); }
}
