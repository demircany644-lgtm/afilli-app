import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { feedbackCanonicalObject, feedbackSourceObject } from '../src/lib/bulletin-storage.ts';

if (process.env.NODE_ENV === 'production') throw new Error('Development tests only');
const base = 'http://localhost:80/api';
const marker = randomUUID().replaceAll('-', '');
const password = `Feedback test ${randomUUID()}`;
const users = [];
const feedbackIds = [];
const mediaIds = [];
let checks = 0;

async function api(path, token = null, method = 'GET', data, expected = 200) {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const text = await response.text();
  const result = text ? JSON.parse(text) : null;
  const accepted = Array.isArray(expected) ? expected.includes(response.status) : response.status === expected;
  assert.ok(accepted, `${method} ${path}: ${response.status} ${result?.error ?? ''}`);
  checks++;
  return Array.isArray(expected) ? { status: response.status, data: result } : result;
}

async function seed(role, index) {
  const id = `feedback_${marker}_${index}`;
  const email = `feedback-${marker}-${index}@example.com`;
  const nickname = `Feedback${index}_${marker.slice(0, 5)}`;
  users.push(id);
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, nickname]);
  await pool.query(`INSERT INTO afilli_auth_accounts
    (user_id,email,password_hash,role,email_verified) VALUES($1,$2,$3,$4,true)`,
  [id, email, await hashPassword(password), role]);
  const login = await api('/auth/login', null, 'POST', { email, password });
  return { id, email, nickname, token: login.token };
}

async function uploadPhoto(user, bytes, contentType = 'image/png') {
  const ticket = await api('/feedback/uploads', user.token, 'POST', { contentType, size: bytes.length });
  mediaIds.push(ticket.id);
  const put = await fetch(ticket.uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body: bytes,
  });
  assert.ok(put.ok, `signed upload failed: ${put.status}`);
  checks++;
  await api(`/feedback/uploads/${ticket.id}/complete`, user.token, 'POST');
  return ticket.id;
}

try {
  const admin = await seed('admin', 0);
  const management = await seed('management', 1);
  const operator = await seed('operator', 2);
  const owner = await seed('user', 3);
  const other = await seed('user', 4);
  const racer = await seed('user', 5);
  const image = await sharp({
    create: { width: 32, height: 24, channels: 3, background: { r: 180, g: 30, b: 70 } },
  }).png().toBuffer();

  await api('/feedback', null, 'GET', undefined, 401);
  await api('/feedback/uploads', null, 'POST', { contentType: 'image/png', size: image.length }, 401);
  await api('/admin/feedback', owner.token, 'GET', undefined, 403);
  await api('/admin/feedback', operator.token, 'GET', undefined, 403);
  await api('/admin/feedback', admin.token, 'GET');
  await api('/admin/feedback', management.token, 'GET');

  const complaintRequestId = randomUUID();
  const mediaId = await uploadPhoto(owner, image);
  await api(`/feedback/uploads/${mediaId}/complete`, other.token, 'POST', undefined, 404);
  await api('/feedback', other.token, 'POST', {
    requestId: randomUUID(), type: 'complaint', subject: 'Foreign photo', description: 'Must not attach another account photo.',
    attachmentId: mediaId,
  }, 404);
  const complaint = await api('/feedback', owner.token, 'POST', {
    requestId: complaintRequestId,
    type: 'complaint',
    subject: `Feedback complaint ${marker}`,
    description: `Private image and owner scope ${marker}.`,
    attachmentId: mediaId,
  }, 201);
  feedbackIds.push(complaint.id);
  const replay = await api('/feedback', owner.token, 'POST', {
    requestId: complaintRequestId,
    type: 'complaint',
    subject: `Feedback complaint ${marker}`,
    description: `Private image and owner scope ${marker}.`,
    attachmentId: mediaId,
  }, 200);
  assert.equal(replay.id, complaint.id);
  await api('/feedback', owner.token, 'POST', {
    requestId: complaintRequestId, type: 'complaint', subject: 'Different payload',
    description: 'Replays cannot change the content.',
  }, 409);
  checks += 2;

  const ownItems = await api('/feedback?offset=0', owner.token);
  assert.ok(ownItems.items.some(item => item.id === complaint.id && item.attachmentId === mediaId));
  assert.ok(ownItems.items.every(item => item.id === complaint.id), 'synthetic user sees only its own submissions');
  await api('/feedback/media/' + mediaId + '/access', other.token, 'GET', undefined, 404);
  const userMedia = await api(`/feedback/media/${mediaId}/access`, owner.token);
  const imageResponse = await fetch(userMedia.url);
  assert.equal(imageResponse.status, 200);
  assert.match(imageResponse.headers.get('content-type') ?? '', /image\/jpeg/i);
  assert.equal((await sharp(Buffer.from(await imageResponse.arrayBuffer())).metadata()).format, 'jpeg');
  checks += 2;

  const attachmentReuseId = await uploadPhoto(owner, image);
  const secondId = randomUUID();
  const secondFeedback = await api('/feedback', owner.token, 'POST', {
    requestId: secondId, type: 'suggestion', subject: `Feedback second ${marker}`,
    description: 'Attachment reference is valid and private.', attachmentId: attachmentReuseId,
  }, 201);
  feedbackIds.push(secondFeedback.id);
  await api('/feedback', owner.token, 'POST', {
    requestId: randomUUID(), type: 'suggestion', subject: 'Reuse attachment',
    description: 'A file can belong to only one submission.', attachmentId: attachmentReuseId,
  }, 409);

  const suggestion = await api('/feedback', other.token, 'POST', {
    requestId: randomUUID(), type: 'suggestion', subject: `Feedback suggestion ${marker}`,
    description: 'A second account has separate history.',
  }, 201);
  feedbackIds.push(suggestion.id);
  const otherItems = await api('/feedback?offset=0', other.token);
  assert.deepEqual(otherItems.items.map(item => item.id), [suggestion.id]);
  checks++;

  const concurrentRequestId = randomUUID();
  const concurrentPayload = {
    requestId: concurrentRequestId,
    type: 'suggestion',
    subject: `Feedback concurrent ${marker}`,
    description: 'Concurrent retries must create exactly one submission.',
  };
  const concurrent = await Promise.all([
    api('/feedback', racer.token, 'POST', concurrentPayload, [200, 201]),
    api('/feedback', racer.token, 'POST', concurrentPayload, [200, 201]),
  ]);
  assert.deepEqual(concurrent.map(result => result.status).sort(), [200, 201]);
  assert.equal(concurrent[0].data.id, concurrent[1].data.id);
  feedbackIds.push(concurrent[0].data.id);
  checks += 2;

  const filtered = await api(`/admin/feedback?type=complaint&q=${encodeURIComponent(marker)}`, admin.token);
  assert.deepEqual(filtered.items.map(item => item.id), [complaint.id]);
  const statusFiltered = await api('/admin/feedback?status=new', management.token);
  assert.ok(statusFiltered.items.some(item => item.id === complaint.id));
  const searchFiltered = await api(`/admin/feedback?q=${encodeURIComponent(owner.nickname)}`, admin.token);
  assert.ok(searchFiltered.items.some(item => item.id === complaint.id));
  const adminMedia = await api(`/feedback/media/${mediaId}/access`, admin.token);
  assert.ok(adminMedia.url.startsWith('https://') || adminMedia.url.startsWith('http://'));
  await api(`/admin/feedback/${complaint.id}`, owner.token, 'PATCH', { status: 'resolved' }, 403);
  await api(`/admin/feedback/${complaint.id}/history`, operator.token, 'GET', undefined, 403);

  const reviewed = await api(`/admin/feedback/${complaint.id}`, admin.token, 'PATCH', { status: 'reviewing' });
  assert.equal(reviewed.status, 'reviewing');
  await api(`/admin/feedback/${complaint.id}`, management.token, 'PATCH', { status: 'answered' }, 400);
  const answered = await api(`/admin/feedback/${complaint.id}`, management.token, 'PATCH', {
    status: 'answered', reply: `We received this report ${marker}.`,
  });
  assert.equal(answered.status, 'answered');
  assert.equal(answered.adminReply, `We received this report ${marker}.`);
  const replyNotifications = await pool.query(`SELECT id,kind,notification_body AS body
    FROM social_notifications WHERE recipient_id=$1 AND event_key LIKE $2`, [
    owner.id, `feedback-reply:${complaint.id}:%`,
  ]);
  assert.equal(replyNotifications.rowCount, 1, 'a changed admin reply creates one inbox notification');
  assert.equal(replyNotifications.rows[0].kind, 'feedback_reply');
  assert.equal(replyNotifications.rows[0].body, 'Afilli ekibi şikâyetine yanıt verdi.');
  const feedbackInbox = await api('/book-notifications', owner.token);
  assert.ok(feedbackInbox.items.some(item => item.id === replyNotifications.rows[0].id
    && item.kind === 'feedback_reply' && item.body === 'Afilli ekibi şikâyetine yanıt verdi.'));
  await api(`/admin/feedback/${complaint.id}`, management.token, 'PATCH', {
    status: 'answered', reply: `We received this report ${marker}.`,
  });
  const replayNotifications = await pool.query(`SELECT count(*)::int AS count
    FROM social_notifications WHERE recipient_id=$1 AND event_key LIKE $2`, [
    owner.id, `feedback-reply:${complaint.id}:%`,
  ]);
  assert.equal(replayNotifications.rows[0].count, 1, 'replaying an unchanged reply does not duplicate its notification');
  checks += 5;
  const history = await api(`/admin/feedback/${complaint.id}/history`, admin.token);
  assert.ok(history.some(entry => entry.actorNickname && entry.actorRole === 'admin' && entry.nextStatus === 'reviewing'));
  assert.ok(history.some(entry => entry.actorRole === 'management' && entry.nextStatus === 'answered' && entry.replyChanged));
  const refreshedOwner = await api('/feedback?offset=0', owner.token);
  assert.equal(refreshedOwner.items.find(item => item.id === complaint.id).adminReply, `We received this report ${marker}.`);
  assert.equal(refreshedOwner.items.find(item => item.id === complaint.id).status, 'answered');

  await api('/feedback/uploads', owner.token, 'POST', { contentType: 'image/png', size: 10 * 1024 * 1024 + 1 }, 413);
  await api('/feedback/uploads', owner.token, 'POST', { contentType: 'image/gif', size: 100 }, 400);
  await api('/feedback?offset=1000001', owner.token, 'GET', undefined, 400);

  console.log(`PASS ${checks} feedback checks: account isolation, concurrent idempotency, private photo flow, admin filtering, role access, replies, and audit history.`);
} finally {
  for (const id of mediaIds) {
    await feedbackSourceObject(id).delete({ ignoreNotFound: true }).catch(() => {});
    await feedbackCanonicalObject(id).delete({ ignoreNotFound: true }).catch(() => {});
  }
  if (feedbackIds.length) {
    await pool.query('DELETE FROM admin_audit WHERE target_type=$1 AND target_id=ANY($2::text[])', ['user_feedback', feedbackIds]);
    await pool.query('DELETE FROM social_notifications WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM user_feedback WHERE id=ANY($1::uuid[])', [feedbackIds]);
  }
  if (mediaIds.length) await pool.query('DELETE FROM feedback_media WHERE id=ANY($1::uuid[])', [mediaIds]);
  if (users.length) {
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM afilli_auth_codes WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
  }
  await pool.end();
}
