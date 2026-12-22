import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { COMMUNITY_CHAT_SHARED_ROOM_ID, pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { sweepExpiredCommunityChatTermMutes } from '../src/lib/community-chat-term-moderation.ts';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Synthetic development sessions only');
}

const tag = randomUUID().replaceAll('-', '');
const users = ['reader', 'admin', 'superadmin', 'room-reader', 'dm-writer',
  'room-private-writer', 'book-writer', 'bulletin-writer'].map(name => `af_term_${tag}_${name}`);
const emails = users.map((_, index) => `term-${index}-${tag}@example.com`);
const password = `Synthetic-${randomUUID()}`;
const base = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;
const rooms = [randomUUID(), randomUUID()];
const bookId = randomUUID(), bulletinId = randomUUID();
const fixtureComments = { book: null, bulletin: null };
const termIds = [];
let tokens = [];
let checks = 0;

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
  const body = expected === 204 ? null : await response.json();
  assert.ok(Array.isArray(expected) ? expected.includes(response.status) : response.status === expected,
    `${method} ${path}: expected ${expected}, received ${response.status}: ${JSON.stringify(body)}`);
  checks++;
  return body;
}

async function count(sql, params) {
  const result = await pool.query(sql, params);
  return Number(result.rows[0].count);
}

try {
  const readiness = await pool.query(`SELECT
    to_regclass('community_chat_banned_terms') IS NOT NULL
    AND to_regclass('community_chat_term_states') IS NOT NULL
    AND to_regclass('community_chat_term_violations') IS NOT NULL AS ready`);
  assert.equal(readiness.rows[0]?.ready, true,
    'Moderation schema must be applied before any synthetic account or room is created.');

  const passwordHash = await hashPassword(password);
  for (let index = 0; index < users.length; index++) {
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)',
      [users[index], `Term Test ${index + 1} ${tag.slice(0, 5)}`]);
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified,role)
      VALUES($1,$2,$3,true,$4)`,
    [users[index], emails[index], passwordHash, index === 1 ? 'admin' : index === 2 ? 'superadmin' : 'user']);
  }
  const sessions = await Promise.all(emails.map(email => api('/auth/login', null, 'POST', { email, password })));
  tokens = sessions.map(session => session.token);
  const [reader, admin, superadmin, roomReader] = tokens;
  await pool.query(`INSERT INTO community_chat_rooms(id,owner_id,title,description,is_system,created_at)
    SELECT room_id,$1,'Synthetic term moderation room','Isolated fixture room',false,clock_timestamp()
    FROM unnest($2::uuid[]) AS rooms(room_id)`, [users[2], rooms]);
  await pool.query(`INSERT INTO authored_books(id,author_id,local_id,title,body,publication,published_at)
    VALUES($1,$2,$3,'Synthetic moderation book','Published moderation fixture','published',clock_timestamp())`,
  [bookId, users[2], `moderation-${tag}`]);
  await pool.query(`INSERT INTO bulletins(id,author_id,client_id,body)
    VALUES($1,$2,$3,$4)`, [bulletinId, users[2], randomUUID(), `Synthetic moderation bulletin ${tag}`]);
  await pool.query(`INSERT INTO chat_room_presence(room_id,user_id,connection_id,expires_at)
    SELECT $1,user_id,gen_random_uuid(),clock_timestamp()+interval '5 minutes'
    FROM unnest($2::text[]) AS presence(user_id)`, [rooms[0], [users[0], users[2], users[3], users[5]]]);

  await api('/admin/community-chat/moderation', reader, 'GET', undefined, 403);
  const adminModeration = await api('/admin/community-chat/moderation', admin);
  assert.ok(Array.isArray(adminModeration.terms)); checks++;
  const adminTerm = await api('/admin/community-chat/terms', admin, 'POST', { term: 'Yönetici deneme ifadesi' }, 201);
  termIds.push(adminTerm.id);
  await api(`/admin/community-chat/terms/${adminTerm.id}`, admin, 'PATCH', { term: 'Yönetici güncel ifadesi' });
  await api(`/admin/community-chat/terms/${adminTerm.id}`, admin, 'DELETE', undefined, 204);
  const createdTerm = await api('/admin/community-chat/terms', superadmin, 'POST', { term: 'Kötü söz' }, 201);
  termIds.push(createdTerm.id);
  const renamed = await api(`/admin/community-chat/terms/${createdTerm.id}`, superadmin, 'PATCH', { term: 'Kötü ifade' });
  assert.equal(renamed.term, 'Kötü ifade'); checks++;
  await api(`/admin/community-chat/terms/${createdTerm.id}`, superadmin, 'PATCH', { term: 'Kötü söz' });
  const secondBannedTerm = await api('/admin/community-chat/terms', superadmin, 'POST', { term: 'Yasak kelime' }, 201);
  termIds.push(secondBannedTerm.id);
  const duplicateTerm = await api('/admin/community-chat/terms', superadmin, 'POST', { term: 'K0tü---söz' }, 409);
  assert.match(duplicateTerm.error, /zaten yasaklı/i); checks++;
  await api('/admin/community-chat/terms', superadmin, 'POST', { term: '.*' }, 400);

  const adminFirstStrike = await api('/community-chat/messages', admin, 'POST', {
    clientId: randomUUID(), roomId: rooms[0], body: 'KÖTÜ SÖZ',
  }, 422);
  assert.equal(adminFirstStrike.error,
    'Uyarı: Topluluk kurallarına aykırı bir kelime kullandınız. Lütfen sohbet kurallarına uyun. Tekrarında hesabınıza geçici yazma kısıtlaması uygulanacaktır.');
  const adminSecondStrike = await api('/community-chat/messages', admin, 'POST', {
    clientId: randomUUID(), roomId: rooms[0], body: 'KÖTÜ SÖZ',
  }, 403);
  assert.equal(adminSecondStrike.code, 'COMMUNITY_CHAT_AUTO_MUTED', JSON.stringify(adminSecondStrike));
  assert.equal(await count('SELECT count(*)::int AS count FROM community_chat_term_violations WHERE user_id=$1', [users[1]]), 2);
  const adminDuringAutoMute = await api('/community-chat/messages', admin, 'POST', {
    clientId: randomUUID(), roomId: rooms[0], body: `Admin remains able to write ${tag}`,
  }, 403);
  assert.equal(adminDuringAutoMute.code, 'COMMUNITY_CHAT_AUTO_MUTED');
  const adminConversation = await api('/conversations', admin, 'POST', { peerId: users[0] });
  const adminDirectBlocked = await api(`/conversations/${adminConversation.id}/messages`, admin, 'POST', {
    clientId: randomUUID(), body: 'Admin remains able to send a direct message',
  }, 403);
  assert.equal(adminDirectBlocked.code, 'COMMUNITY_CHAT_AUTO_MUTED');
  for (const roomId of [COMMUNITY_CHAT_SHARED_ROOM_ID, ...rooms]) {
    const roomOnline = await api(`/community-chat/online?roomId=${roomId}`, reader);
    assert.ok(roomOnline.items.some(person => person.id === 'afilli_system_bot' && person.isBot), `Afilli Bot should be present in ${roomId}.`);
    checks++;
  }
  checks += 4;

  const sharedRoomBlock = await api('/community-chat/messages', roomReader, 'POST', {
    clientId: randomUUID(), roomId: COMMUNITY_CHAT_SHARED_ROOM_ID, body: 'KÖTÜ SÖZ',
  }, 422);
  assert.equal(sharedRoomBlock.code, 'COMMUNITY_CHAT_BANNED_TERM');
  assert.equal(sharedRoomBlock.error,
    'Uyarı: Topluluk kurallarına aykırı bir kelime kullandınız. Lütfen sohbet kurallarına uyun. Tekrarında hesabınıza geçici yazma kısıtlaması uygulanacaktır.');
  const customRoomBlock = await api('/community-chat/messages', roomReader, 'POST', {
    clientId: randomUUID(), roomId: rooms[0], body: 'KÖTÜ SÖZ',
  }, 403);
  assert.equal(customRoomBlock.code, 'COMMUNITY_CHAT_AUTO_MUTED');
  assert.equal(await count(`SELECT count(*)::int AS count FROM community_chat_term_violations
    WHERE user_id=$1 AND room_id=ANY($2::uuid[])`, [users[3], [COMMUNITY_CHAT_SHARED_ROOM_ID, rooms[0]]]), 2);
  checks += 3;

  const clearMessage = await api('/community-chat/messages', reader, 'POST', {
    clientId: randomUUID(), roomId: rooms[0], body: `Synthetic clean message ${tag}`,
  }, 201);
  assert.equal(clearMessage.body, `Synthetic clean message ${tag}`); checks++;
  const readerConversation = await api('/conversations', reader, 'POST', { peerId: users[3] });
  await api(`/conversations/${readerConversation.id}/messages`, reader, 'POST', {
    clientId: randomUUID(), body: `Clean direct-message fixture ${tag}`,
  }, 201);
  await api(`/community-chat/rooms/${rooms[0]}/private-messages`, reader, 'POST', {
    peerId: users[2], clientId: randomUUID(), body: `Clean room-private fixture ${tag}`,
  }, 201);
  fixtureComments.book = await api(`/authored-books/${bookId}/comments`, reader, 'POST', {
    clientId: randomUUID(), body: `Clean book comment fixture ${tag}`,
  }, 200);
  fixtureComments.bulletin = await api(`/bulletins/${bulletinId}/comments`, reader, 'POST', {
    clientId: randomUUID(), body: `Clean bulletin comment fixture ${tag}`,
  }, 201);

  const dmConversation = await api('/conversations', tokens[4], 'POST', { peerId: users[3] });
  const blockedDirectId = randomUUID();
  const blockedDirect = await api(`/conversations/${dmConversation.id}/messages`, tokens[4], 'POST', {
    clientId: blockedDirectId, body: 'KÖTÜ SÖZ',
  }, 422);
  assert.equal(blockedDirect.error, 'Uyarı: Topluluk kurallarına aykırı bir kelime kullandınız. Lütfen sohbet kurallarına uyun. Tekrarında hesabınıza geçici yazma kısıtlaması uygulanacaktır.');
  assert.equal((await pool.query('SELECT source FROM community_chat_term_violations WHERE user_id=$1 AND client_id=$2',
    [users[4], blockedDirectId])).rows[0]?.source, 'direct_message');
  const blockedRoomPrivateId = randomUUID();
  const blockedRoomPrivate = await api(`/community-chat/rooms/${rooms[0]}/private-messages`, tokens[5], 'POST', {
    peerId: users[2], clientId: blockedRoomPrivateId, body: 'KÖTÜ SÖZ',
  }, 422);
  assert.equal(blockedRoomPrivate.error, 'Uyarı: Topluluk kurallarına aykırı bir kelime kullandınız. Lütfen sohbet kurallarına uyun. Tekrarında hesabınıza geçici yazma kısıtlaması uygulanacaktır.');
  assert.equal((await pool.query('SELECT source FROM community_chat_term_violations WHERE user_id=$1 AND client_id=$2',
    [users[5], blockedRoomPrivateId])).rows[0]?.source, 'room_private_message');
  const blockedBookId = randomUUID();
  const blockedBook = await api(`/authored-books/${bookId}/comments`, tokens[6], 'POST', {
    clientId: blockedBookId, body: 'KÖTÜ SÖZ',
  }, 422);
  assert.equal(blockedBook.error, 'Uyarı: Topluluk kurallarına aykırı bir kelime kullandınız. Lütfen sohbet kurallarına uyun. Tekrarında hesabınıza geçici yazma kısıtlaması uygulanacaktır.');
  assert.equal((await pool.query('SELECT source FROM community_chat_term_violations WHERE user_id=$1 AND client_id=$2',
    [users[6], blockedBookId])).rows[0]?.source, 'book_comment');
  const blockedBulletinId = randomUUID();
  const blockedBulletin = await api(`/bulletins/${bulletinId}/comments`, tokens[7], 'POST', {
    clientId: blockedBulletinId, body: 'KÖTÜ SÖZ',
  }, 422);
  assert.equal(blockedBulletin.error, 'Uyarı: Topluluk kurallarına aykırı bir kelime kullandınız. Lütfen sohbet kurallarına uyun. Tekrarında hesabınıza geçici yazma kısıtlaması uygulanacaktır.');
  assert.equal((await pool.query('SELECT source FROM community_chat_term_violations WHERE user_id=$1 AND client_id=$2',
    [users[7], blockedBulletinId])).rows[0]?.source, 'bulletin_comment');
  const multiTermStrike = await api(`/bulletins/${bulletinId}/comments`, tokens[7], 'POST', {
    clientId: randomUUID(), body: 'KÖTÜ SÖZ ve YASAK KELİME',
  }, 403);
  assert.equal(multiTermStrike.code, 'COMMUNITY_CHAT_AUTO_MUTED');
  assert.equal(await count('SELECT count(*)::int AS count FROM community_chat_term_violations WHERE user_id=$1',
    [users[7]]), 2, 'Multiple prohibited terms in one submission produce one strike.');
  assert.equal(await count('SELECT count(*)::int AS count FROM direct_messages WHERE sender_id=$1 AND client_id=$2',
    [users[4], blockedDirectId]), 0);
  assert.equal(await count('SELECT count(*)::int AS count FROM chat_room_private_messages WHERE sender_id=$1 AND client_id=$2',
    [users[5], blockedRoomPrivateId]), 0);
  assert.equal(await count('SELECT count(*)::int AS count FROM writer_comments WHERE author_id=$1 AND client_id=$2',
    [users[6], blockedBookId]), 0);
  assert.equal(await count('SELECT count(*)::int AS count FROM bulletin_comments WHERE author_id=$1 AND post_id=$2 AND body=$3',
    [users[7], bulletinId, 'KÖTÜ SÖZ']), 0);
  checks += 12;

  const firstClientId = randomUUID();
  const duplicateFirst = await Promise.all([1, 2].map(() => api('/community-chat/messages', reader, 'POST', {
    clientId: firstClientId, roomId: rooms[0], body: 'KÖTÜ---SÖZ',
  }, 422)));
  assert.ok(duplicateFirst.every(result => result.code === 'COMMUNITY_CHAT_BANNED_TERM'));
  assert.ok(duplicateFirst.every(result => result.error === 'Uyarı: Topluluk kurallarına aykırı bir kelime kullandınız. Lütfen sohbet kurallarına uyun. Tekrarında hesabınıza geçici yazma kısıtlaması uygulanacaktır.'));
  assert.equal(await count('SELECT count(*)::int AS count FROM community_chat_term_violations WHERE user_id=$1', [users[0]]), 1);
  assert.equal(await count(`SELECT count(*)::int AS count FROM ai_bot_private_messages
    WHERE owner_id=$1 AND content LIKE 'Lütfen argo / küfürlü kelime kullanma%'`, [users[0]]), 0);
  const publicWarningHistory = await api(`/community-chat/messages?roomId=${rooms[0]}`, roomReader);
  assert.ok(!publicWarningHistory.items.some(message => message.sender.id === 'afilli_system_bot'
    && message.body.includes('Topluluk kurallarına aykırı')),
  'The first-strike warning is returned only to the writer, not posted publicly.');
  await api('/ai-bot/messages', reader, 'GET', undefined, 410);
  assert.equal(await count(`SELECT count(*)::int AS count FROM ai_bot_private_messages
    WHERE owner_id=$1 AND content LIKE 'Lütfen argo / küfürlü kelime kullanma%'`, [users[3]]), 0);
  await api('/community-chat/messages', reader, 'POST', {
    clientId: randomUUID(), roomId: rooms[0], body: 'AfilliBot without explicit mention stays silent',
  }, 201);
  assert.equal(await count('SELECT count(*)::int AS count FROM ai_bot_requests WHERE owner_id=$1', [users[0]]), 0);
  checks += 6;

  const changedReplay = await api('/community-chat/messages', reader, 'POST', {
    clientId: firstClientId, roomId: rooms[0], body: 'A different body with the same request id',
  }, 409);
  assert.match(changedReplay.error, /gönderim kimliği/i); checks++;

  const secondClientId = randomUUID();
  const duplicateSecond = await Promise.all([1, 2].map(() => api('/community-chat/messages', reader, 'POST', {
    clientId: secondClientId, roomId: rooms[0], body: 'k0tü s0z',
  }, 403)));
  assert.ok(duplicateSecond.every(result => result.code === 'COMMUNITY_CHAT_AUTO_MUTED'));
  const firstMute = (await pool.query(
    'SELECT muted_until,reason FROM community_chat_mutes WHERE user_id=$1', [users[0]],
  )).rows[0];
  assert.equal(firstMute.reason, 'Yasaklı ifade tekrarı');
  const remaining = new Date(firstMute.muted_until).getTime() - Date.now();
  assert.ok(remaining > 59 * 60_000 && remaining <= 60 * 60_000);
  assert.equal(await count('SELECT count(*)::int AS count FROM community_chat_term_violations WHERE user_id=$1', [users[0]]), 2);
  const directConversation = await api('/conversations', reader, 'POST', { peerId: users[1] });
  const directBlocked = await api(`/conversations/${directConversation.id}/messages`, reader, 'POST', {
    clientId: randomUUID(), body: 'Direct message during automatic mute',
  }, 403);
  assert.equal(directBlocked.code, 'COMMUNITY_CHAT_AUTO_MUTED');
  const roomPrivateBlocked = await api(`/community-chat/rooms/${rooms[0]}/private-messages`, reader, 'POST', {
    peerId: users[2], clientId: randomUUID(), body: 'Room-private message during automatic mute',
  }, 403);
  assert.equal(roomPrivateBlocked.code, 'COMMUNITY_CHAT_AUTO_MUTED');
  const bookCommentBlocked = await api(`/authored-books/${bookId}/comments`, reader, 'POST', {
    clientId: randomUUID(), body: 'Book comment during automatic mute',
  }, 403);
  assert.equal(bookCommentBlocked.code, 'COMMUNITY_CHAT_AUTO_MUTED');
  const bookEditBlocked = await api(`/writer-comments/${fixtureComments.book.id}`, reader, 'PATCH', {
    clientId: randomUUID(), body: 'Book edit during automatic mute',
  }, 403);
  assert.equal(bookEditBlocked.code, 'COMMUNITY_CHAT_AUTO_MUTED');
  const bulletinCommentBlocked = await api(`/bulletins/${bulletinId}/comments`, reader, 'POST', {
    clientId: randomUUID(), body: 'Bulletin comment during automatic mute',
  }, 403);
  assert.equal(bulletinCommentBlocked.code, 'COMMUNITY_CHAT_AUTO_MUTED');
  const bulletinEditBlocked = await api(`/bulletin-comments/${fixtureComments.bulletin.id}`, reader, 'PATCH', {
    clientId: randomUUID(), body: 'Bulletin edit during automatic mute',
  }, 403);
  assert.equal(bulletinEditBlocked.code, 'COMMUNITY_CHAT_AUTO_MUTED');
  const publicEditBlocked = await api(`/community-chat/messages/${clearMessage.id}`, reader, 'PATCH', {
    clientId: randomUUID(), body: `Public edit during automatic mute ${tag}`,
  }, 403);
  assert.equal(publicEditBlocked.code, 'COMMUNITY_CHAT_AUTO_MUTED');
  const sanctionHistory = await pool.query(`SELECT source,created_at,muted_until,lifted_at,lifted_by
    FROM community_chat_term_violations WHERE user_id=$1 AND violation_number=2
    ORDER BY created_at DESC,id DESC LIMIT 1`, [users[0]]);
  assert.equal(sanctionHistory.rows[0].source, 'public_chat');
  assert.ok(sanctionHistory.rows[0].muted_until);
  assert.ok(new Date(sanctionHistory.rows[0].muted_until).getTime() - Date.now() > 59 * 60_000);
  await api('/ai-bot/messages', reader, 'POST', {
    clientId: randomUUID(), content: 'Private bot message during automatic mute',
  }, 410);
  const restartedProcess = spawnSync(process.execPath,
    ['--import', 'tsx', 'tests/community-chat-moderation-restart-check.mjs', users[0]],
    { cwd: process.cwd(), env: process.env, encoding: 'utf8' });
  assert.equal(restartedProcess.status, 0, restartedProcess.stdout + restartedProcess.stderr);
  await api('/community-chat/messages', reader, 'POST', {
    clientId: randomUUID(), roomId: rooms[1], body: `A different room is blocked ${tag}`,
  }, 403);
  await api(`/admin/community-chat/moderation/mutes/${users[0]}`, admin, 'DELETE', undefined, 403);
  checks += 19;

  const snapshot = await api('/admin/community-chat/moderation', superadmin);
  assert.ok(snapshot.terms.some(term => term.id === createdTerm.id));
  const readerHistory = snapshot.violations.filter(violation => violation.userId === users[0]);
  assert.equal(readerHistory.length, 2);
  assert.equal(readerHistory.find(violation => violation.violationNumber === 1).warning,
    'Uyarı: Topluluk kurallarına aykırı bir kelime kullandınız. Lütfen sohbet kurallarına uyun. Tekrarında hesabınıza geçici yazma kısıtlaması uygulanacaktır.');
  assert.ok(readerHistory.find(violation => violation.violationNumber === 2).mutedUntil);
  assert.ok(snapshot.mutes.some(mute => mute.userId === users[0]));
  checks += 5;
  await api(`/admin/community-chat/moderation/mutes/${users[0]}`, superadmin, 'DELETE', undefined, 204);
  const lifted = await pool.query(`SELECT lifted_at,lifted_by FROM community_chat_term_violations
    WHERE user_id=$1 AND violation_number=2 ORDER BY created_at DESC,id DESC LIMIT 1`, [users[0]]);
  assert.ok(lifted.rows[0].lifted_at, 'Early administrator lift is preserved in violation history.');
  assert.equal(lifted.rows[0].lifted_by, users[2]);
  const historyAfterLift = await api('/admin/community-chat/moderation', superadmin);
  assert.ok(historyAfterLift.violations.find(violation => violation.userId === users[0]
    && violation.violationNumber === 2).liftedAt);
  const allowedAfterManualLift = await api('/community-chat/messages', reader, 'POST', {
    clientId: randomUUID(), roomId: rooms[1], body: `Manual lift works ${tag}`,
  }, 201);
  assert.match(allowedAfterManualLift.body, /Manual lift works/); checks++;

  const racingIds = [randomUUID(), randomUUID(), randomUUID()];
  const racing = await Promise.all(racingIds.map((clientId, index) => api('/community-chat/messages', reader, 'POST', {
    clientId, roomId: rooms[index % 2], body: 'kötü söz',
  }, [422, 403])));
  assert.equal(racing.filter(result => result.code === 'COMMUNITY_CHAT_BANNED_TERM').length, 1);
  const persistedViolations = await pool.query(`SELECT client_id,violation_number FROM community_chat_term_violations
    WHERE user_id=$1 AND client_id=ANY($2::uuid[]) ORDER BY violation_number`, [users[0], racingIds]);
  assert.equal(persistedViolations.rowCount, 2);
  assert.deepEqual(persistedViolations.rows.map(row => row.violation_number), [1, 2]);
  assert.equal(await count('SELECT count(*)::int AS count FROM community_chat_mutes WHERE user_id=$1', [users[0]]), 1);
  assert.equal(await count(`SELECT count(*)::int AS count FROM ai_bot_private_messages
    WHERE owner_id=$1 AND content LIKE 'Lütfen argo / küfürlü kelime kullanma%'`, [users[0]]), 0);
  checks += 4;

  await pool.query(`UPDATE community_chat_mutes SET muted_until=clock_timestamp()-interval '1 second'
    WHERE user_id=$1 AND reason='Yasaklı ifade tekrarı'`, [users[0]]);
  await pool.query(`UPDATE community_chat_term_states SET reset_at=clock_timestamp()-interval '1 second'
    WHERE user_id=$1`, [users[0]]);
  const expiry = await sweepExpiredCommunityChatTermMutes();
  assert.ok(expiry.expired >= 1);
  assert.equal(await count('SELECT count(*)::int AS count FROM community_chat_mutes WHERE user_id=$1', [users[0]]), 0);
  const resetState = (await pool.query('SELECT violation_count,reset_at FROM community_chat_term_states WHERE user_id=$1',
    [users[0]])).rows[0];
  assert.equal(resetState.violation_count, 0);
  assert.equal(resetState.reset_at, null);
  const afterExpiry = await api('/community-chat/messages', reader, 'POST', {
    clientId: randomUUID(), roomId: rooms[0], body: 'KÖTÜ SÖZ',
  }, 422);
  assert.equal(afterExpiry.code, 'COMMUNITY_CHAT_BANNED_TERM'); checks += 5;

  const deleteTerm = await api('/admin/community-chat/terms', superadmin, 'POST', { term: `Testban${tag.slice(0, 8)}` }, 201);
  termIds.push(deleteTerm.id);
  await api(`/admin/community-chat/terms/${deleteTerm.id}`, superadmin, 'DELETE', undefined, 204);
  const retainedHistory = await pool.query(`SELECT matched_term FROM community_chat_term_violations
    WHERE user_id=$1 ORDER BY created_at,id`, [users[0]]);
  assert.ok(retainedHistory.rows.every(row => row.matched_term === 'Kötü söz'));
  checks++;
  console.log(`PASS ${checks} synthetic moderation checks: normalization, admin controls, private warning, all write scopes, retry safety, global one-hour restriction, administrator lift history, expiry reset, and cleanup.`);
} finally {
  const cleanupErrors = [];
  try {
    await pool.query('DELETE FROM community_chat_term_violations WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM community_chat_mutes WHERE user_id=ANY($1::text[]) OR muted_by=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM community_chat_term_states WHERE user_id=ANY($1::text[])', [users]);
    if (termIds.length) await pool.query('DELETE FROM community_chat_banned_terms WHERE id=ANY($1::uuid[])', [termIds]);
    await pool.query('DELETE FROM community_chat_messages WHERE sender_id=ANY($1::text[]) OR room_id=ANY($2::uuid[])',
      [users, rooms]);
    await pool.query('DELETE FROM chat_room_private_messages WHERE room_id=ANY($1::uuid[]) OR sender_id=ANY($2::text[]) OR recipient_id=ANY($2::text[])',
      [rooms, users]);
    await pool.query('DELETE FROM chat_room_presence WHERE room_id=ANY($1::uuid[]) OR user_id=ANY($2::text[])',
      [rooms, users]);
    await pool.query('DELETE FROM community_chat_rooms WHERE id=ANY($1::uuid[])', [rooms]);
    await pool.query('DELETE FROM writer_comments WHERE book_id=$1 OR author_id=ANY($2::text[])', [bookId, users]);
    await pool.query('DELETE FROM bulletin_comments WHERE post_id=$1 OR author_id=ANY($2::text[])', [bulletinId, users]);
    await pool.query('DELETE FROM bulletins WHERE id=$1', [bulletinId]);
    await pool.query('DELETE FROM authored_books WHERE id=$1', [bookId]);
    await pool.query('DELETE FROM ai_bot_requests WHERE owner_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[]) OR target_id=ANY($1::text[])', [users]);
    if (termIds.length) await pool.query("DELETE FROM admin_audit WHERE target_type='community_chat_banned_term' AND target_id=ANY($1::text[])", [termIds]);
    await pool.query('DELETE FROM conversations WHERE user_low=ANY($1::text[]) OR user_high=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
    const residual = await pool.query(`SELECT
      (SELECT count(*)::int FROM community_users WHERE id=ANY($1::text[])) AS users,
      (SELECT count(*)::int FROM community_chat_rooms WHERE id=ANY($2::uuid[])) AS rooms,
      (SELECT count(*)::int FROM community_chat_banned_terms WHERE id=ANY($3::uuid[])) AS terms,
      (SELECT count(*)::int FROM community_chat_term_violations WHERE user_id=ANY($1::text[])) AS violations`,
    [users, rooms, termIds]);
    const remaining = residual.rows[0];
    assert.deepEqual(remaining, { users: 0, rooms: 0, terms: 0, violations: 0 }, 'Synthetic moderation fixture was not fully removed.');
  } catch (error) {
    cleanupErrors.push(error);
  } finally {
    await pool.end();
  }
  assert.equal(cleanupErrors.length, 0, `Synthetic moderation cleanup failed: ${cleanupErrors.map(error => String(error)).join('; ')}`);
}
