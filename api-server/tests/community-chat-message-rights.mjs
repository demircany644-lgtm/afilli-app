import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { assertDevelopmentDatabaseTarget } from '../tools/development-db-guard.ts';

assertDevelopmentDatabaseTarget('Synthetic community-chat message rights checks');
assert.ok(process.env.REPLIT_DEV_DOMAIN, 'Use the managed development API, never production.');

const base = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;
const tag = randomUUID().replaceAll('-', '');
const names = ['writer', 'peer', 'admin', 'management', 'superadmin', 'operator'];
const roles = { writer: 'user', peer: 'user', admin: 'admin', management: 'management', superadmin: 'superadmin', operator: 'operator' };
const userIds = Object.fromEntries(names.map((name) => [name, `cht_msg_${tag}_${name}`]));
const emails = Object.fromEntries(names.map((name) => [name, `cht-msg-${name}-${tag}@example.com`]));
const tokens = {};
const messageIds = [];
const uploadIds = [];
let roomId = null, bookId = null;
let checks = 0;

async function api(path, name, method = 'GET', data, expected = 200) {
  const response = await fetch(base + path, {
    method, signal: AbortSignal.timeout(15000),
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(tokens[name] ? { Authorization: `Bearer ${tokens[name]}` } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  assert.equal(response.status, expected, `${method} ${path}: ${await response.clone().text()}`);
  checks++;
  return expected === 204 ? null : response.json();
}

const queryRoom = (path) => `${path}${path.includes('?') ? '&' : '?'}roomId=${roomId}`;
async function send(name, body, extra = {}) {
  const message = await api('/community-chat/messages', name, 'POST', {
    clientId: randomUUID(), roomId, body, ...extra,
  }, 201);
  messageIds.push(message.id);
  return message;
}

try {
  const password = `Temporary-${randomUUID()}`;
  const passwordHash = await hashPassword(password);
  for (const name of names) {
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [
      userIds[name], `Test ${name} ${tag.slice(0, 6)}`,
    ]);
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified)
      VALUES($1,$2,$3,$4,true)`, [userIds[name], emails[name], passwordHash, roles[name]]);
    tokens[name] = (await api('/auth/login', null, 'POST', { email: emails[name], password })).token;
    assert.ok(tokens[name], `${name}: synthetic authenticated session created`); checks++;
  }

  roomId = randomUUID();
  await pool.query(`INSERT INTO community_chat_rooms(id,owner_id,title,description,is_system)
    VALUES($1,$2,$3,'Synthetic message rights fixture',false)`,
  [roomId, userIds.writer, `Message rights ${tag.slice(0, 8)}`]);

  const parent = await send('writer', 'Original synthetic text');
  const reply = await send('peer', 'Synthetic reply', { replyToId: parent.id });
  const beforeEditCursor = (await api(queryRoom('/community-chat/messages'), 'writer')).changeCursor;

  await api(`/community-chat/messages/${parent.id}`, 'peer', 'PATCH', { body: 'Unauthorized edit' }, 403);
  await api(`/community-chat/messages/${parent.id}`, 'admin', 'PATCH', { body: 'Admin cannot edit another user message' }, 403);
  await api(`/community-chat/messages/${parent.id}`, 'writer', 'PATCH', { body: '' }, 400);
  const unchanged = await api(queryRoom('/community-chat/messages'), 'writer');
  assert.equal(unchanged.items.find((item) => item.id === parent.id)?.body, 'Original synthetic text');
  checks++;

  const edited = await api(`/community-chat/messages/${parent.id}`, 'writer', 'PATCH', { body: 'Edited synthetic text' });
  assert.equal(edited.id, parent.id);
  assert.equal(edited.body, 'Edited synthetic text');
  assert.equal(edited.sequence, parent.sequence);
  assert.ok(BigInt(edited.changeSequence) > BigInt(parent.changeSequence));
  checks += 4;
  const editChanges = await api(queryRoom(`/community-chat/changes?after=${encodeURIComponent(beforeEditCursor)}`), 'peer');
  const changedReply = editChanges.items.find((item) => item.id === reply.id);
  assert.equal(changedReply?.replyTo?.body, 'Edited synthetic text');
  assert.ok(BigInt(changedReply?.changeSequence ?? '0') > BigInt(reply.changeSequence));
  checks += 2;

  await api(`/community-chat/messages/${parent.id}`, 'writer', 'DELETE', undefined, 403);
  await api(`/community-chat/messages/${reply.id}`, 'peer', 'DELETE', undefined, 403);
  await api(`/community-chat/messages/${parent.id}`, 'operator', 'DELETE', undefined, 403);
  const stillPresent = await api(queryRoom('/community-chat/messages'), 'peer');
  assert.ok(stillPresent.items.some((item) => item.id === parent.id && !item.deletedAt));
  assert.ok(stillPresent.items.some((item) => item.id === reply.id && !item.deletedAt));
  checks += 2;

  const beforeDeleteCursor = stillPresent.changeCursor;
  const deletedParent = await api(`/community-chat/messages/${parent.id}`, 'admin', 'DELETE');
  assert.equal(deletedParent.deletedAt !== null, true);
  assert.equal(deletedParent.body, '');
  const deleteChanges = await api(queryRoom(`/community-chat/changes?after=${encodeURIComponent(beforeDeleteCursor)}`), 'peer');
  assert.equal(deleteChanges.items.find((item) => item.id === reply.id)?.replyTo, null);
  checks += 3;
  const deletedSequence = (await pool.query(
    'SELECT change_sequence::text FROM community_chat_messages WHERE id=$1', [parent.id],
  )).rows[0].change_sequence;
  await api(`/community-chat/messages/${parent.id}`, 'admin', 'DELETE');
  const replaySequence = (await pool.query(
    'SELECT change_sequence::text FROM community_chat_messages WHERE id=$1', [parent.id],
  )).rows[0].change_sequence;
  assert.equal(replaySequence, deletedSequence, 'Repeated admin delete is idempotent.');
  checks++;

  const gif = {
    provider: 'klipy', id: 'synthetic-gif', title: 'Synthetic GIF',
    url: 'https://static.klipy.com/test/synthetic.gif', width: 320, height: 240,
    sourceUrl: 'https://klipy.com/gifs/synthetic-gif', attribution: 'Powered by KLIPY', license: null,
  };
  const gifMessage = await send('writer', '', { gif });
  const captionedGif = await api(`/community-chat/messages/${gifMessage.id}`, 'writer', 'PATCH', { body: 'Synthetic GIF caption' });
  assert.equal(captionedGif.body, 'Synthetic GIF caption');
  assert.equal(captionedGif.gif?.id, gif.id, 'Editing a shared GIF caption must preserve the GIF.');
  checks += 2;
  const clearedGifCaption = await api(`/community-chat/messages/${gifMessage.id}`, 'writer', 'PATCH', { body: '' });
  assert.equal(clearedGifCaption.body, '');
  assert.equal(clearedGifCaption.gif?.id, gif.id, 'Clearing a caption must preserve the shared GIF.');
  checks += 2;
  const photoUploadId = randomUUID();
  uploadIds.push(photoUploadId);
  await pool.query(`INSERT INTO community_chat_uploads
      (id,owner_id,client_id,kind,content_type,size,ready,source_put_until)
    VALUES($1,$2,$3,'photo','image/jpeg',128,true,now()+interval '1 day')`,
  [photoUploadId, userIds.writer, randomUUID()]);
  const photoMessage = await send('writer', '', { uploadId: photoUploadId });

  bookId = randomUUID();
  await pool.query(`INSERT INTO authored_books(id,author_id,local_id,title,body,publication,published_at)
    VALUES($1,$2,$3,'Synthetic shared book','Synthetic content','published',now())`,
  [bookId, userIds.writer, `rights-${tag}`]);
  const bookMessage = await send('writer', '', { bookId });
  const managementMessage = await send('writer', 'Management deletion fixture');
  const superadminMessage = await send('writer', 'Superadmin deletion fixture');

  await api(`/community-chat/messages/${gifMessage.id}`, 'writer', 'DELETE', undefined, 403);
  await api(`/community-chat/messages/${gifMessage.id}`, 'admin', 'DELETE');
  await api(`/community-chat/messages/${photoMessage.id}`, 'admin', 'DELETE');
  await api(`/community-chat/messages/${bookMessage.id}`, 'admin', 'DELETE');
  await api(`/community-chat/messages/${managementMessage.id}`, 'management', 'DELETE');
  await api(`/community-chat/messages/${superadminMessage.id}`, 'superadmin', 'DELETE');

  const rows = await api(queryRoom('/community-chat/messages'), 'peer');
  for (const id of [gifMessage.id, photoMessage.id, bookMessage.id, managementMessage.id, superadminMessage.id]) {
    const row = rows.items.find((item) => item.id === id);
    assert.equal(row?.deletedAt !== null, true, `Admin tombstoned shared item ${id}.`);
    assert.equal(row?.gif, null);
    assert.equal(row?.mediaId, null);
    assert.equal(row?.sharedBook, null);
    checks += 4;
  }
  const uploadState = (await pool.query(
    'SELECT delete_requested_at FROM community_chat_uploads WHERE id=$1', [photoUploadId],
  )).rows[0];
  assert.ok(uploadState?.delete_requested_at, 'Deleting a photo message schedules its upload for safe cleanup.');
  checks++;

  const appSource = await readFile(new URL('../../app/community-chat.tsx', import.meta.url), 'utf8');
  assert.match(appSource, /activeMessage\.sender\.id === owner && activeMessage\.type !== 'system'/);
  assert.match(appSource, /\{isAdmin \? <Pressable testID="community-message-delete"/);
  assert.doesNotMatch(appSource, /activeMessage\.sender\.id === owner \|\| isAdmin/);
  checks += 3;

  console.log(`PASS: ${checks} synthetic API, synchronization, media, and UI checks; no real chat records were touched.`);
} finally {
  if (roomId) await pool.query('DELETE FROM community_chat_messages WHERE room_id=$1', [roomId]);
  if (uploadIds.length) await pool.query('DELETE FROM community_chat_uploads WHERE id=ANY($1::uuid[])', [uploadIds]);
  if (roomId) await pool.query('DELETE FROM community_chat_rooms WHERE id=$1', [roomId]);
  if (bookId) await pool.query('DELETE FROM authored_books WHERE id=$1', [bookId]);
  await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [Object.values(userIds)]);
  await pool.query('DELETE FROM afilli_auth_codes WHERE user_id=ANY($1::text[])', [Object.values(userIds)]);
  await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [Object.values(userIds)]);
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [Object.values(userIds)]);
  await pool.end();
}
