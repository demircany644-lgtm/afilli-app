import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { assertDevelopmentDatabaseTarget } from '../tools/development-db-guard.ts';

assertDevelopmentDatabaseTarget('Synthetic chat-room lifecycle role checks');
assert.ok(process.env.REPLIT_DEV_DOMAIN, 'Use the managed development API, never production.');
const base = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;
const prefix = `roomroles_${randomUUID().replaceAll('-', '')}`;
const users = [], rooms = [], uploads = [], ids = {}, tokens = {};
const managers = ['admin', 'management', 'superadmin'];
const denied = ['operator', 'vip', 'master', 'user'];
let checks = 0, requests = 0, uiChecks = 0, originalSharedSettings = null, sharedSettingsSnapshotTaken = false;
const eq = (actual, expected, label) => { assert.deepEqual(actual, expected, label); checks++; };
const ok = (value, label) => { assert.ok(value, label); checks++; };
const work = id => `/community-chat/rooms/${id}/workspace`;
const legacy = (id, action) => `/admin/community-chat/rooms/${id}/${action}`;
async function api(path, name, method = 'GET', data, status = 200) {
  const response = await fetch(base + path, {
    method, signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', 'X-Afilli-Client': 'native',
      ...(tokens[name] ? { Authorization: `Bearer ${tokens[name]}` } : {}) },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  requests++;
  const result = await response.json();
  ok((Array.isArray(status) ? status : [status]).includes(response.status),
    `${method} ${path}: expected ${status}, got ${response.status}: ${result?.error ?? ''}`);
  return result;
}
async function readSseChunk(reader) {
  let timer;
  try {
    const result = await Promise.race([
      reader.read(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('SSE event timed out')), 7000); }),
    ]);
    assert.equal(result.done, false, 'room-list event stream remains open');
    return new TextDecoder().decode(result.value);
  } finally { if (timer) clearTimeout(timer); }
}
const act = (id, name, action, status = 200) => api(work(id), name, 'POST', { action }, status);
async function makeRoom({ closed = true, system = false, expired = false, theme = true, owner = ids.operator } = {}) {
  const id = randomUUID();
  await pool.query(`INSERT INTO community_chat_rooms(id,owner_id,title,description,is_system,closed_at,expires_at)
    VALUES($1,$2,$3,'Synthetic lifecycle fixture',$4,CASE WHEN $5 THEN now() ELSE NULL END,
      now()+CASE WHEN $6 THEN interval '-1 day' ELSE interval '30 days' END)`,
  [id, owner, `Lifecycle test ${id.slice(0, 8)}`, system, closed, expired]);
  rooms.push(id); // Track only successfully inserted fixtures; never delete a pre-existing row.
  const peer = owner === ids.user ? ids.operator : ids.user;
  await pool.query(`INSERT INTO community_chat_messages(room_id,sender_id,client_id,payload_hash,body)
    VALUES($1,$2,$3,$4,'Retained synthetic public message')`, [id, owner, randomUUID(), randomUUID()]);
  await pool.query(`INSERT INTO chat_room_private_messages(room_id,sender_id,recipient_id,client_id,body)
    VALUES($1,$2,$3,$4,'Retained synthetic private message')`, [id, owner, peer, randomUUID()]);
  if (theme) await pool.query(`INSERT INTO chat_room_themes(room_id,background_color,updated_by) VALUES($1,'#123456',$2)`, [id, ids.admin]);
  await pool.query(`INSERT INTO community_chat_room_requests(requester_id,title,status,room_id,decided_by,decided_at)
    VALUES($1,'Synthetic approval record','approved',$2,$3,now())`, [owner, id, ids.superadmin]);
  return id;
}
async function retained(id) {
  const result = {};
  result.room = (await pool.query(`SELECT id,owner_id,title,description,is_system,created_at,expires_at
    FROM community_chat_rooms WHERE id=$1`, [id])).rows;
  for (const table of ['community_chat_messages', 'chat_room_private_messages', 'chat_room_themes', 'community_chat_room_requests']) {
    result[table] = (await pool.query(`SELECT * FROM ${table} WHERE room_id=$1 ORDER BY to_jsonb(${table})::text`, [id])).rows;
  }
  return result;
}
async function state(id) {
  return {
    room: (await pool.query('SELECT * FROM community_chat_rooms WHERE id=$1', [id])).rows,
    audit: (await pool.query(`SELECT * FROM admin_audit WHERE target_type='community_chat_room' AND target_id=$1 ORDER BY id`, [id])).rows,
    notices: (await pool.query('SELECT * FROM community_chat_room_notices WHERE room_id=$1 ORDER BY id', [id])).rows,
  };
}
async function audited(id, name, action) {
  const rows = (await pool.query(`SELECT actor_id,action,target_type,target_id,created_at FROM admin_audit
    WHERE target_type='community_chat_room' AND target_id=$1 ORDER BY created_at DESC,id DESC`, [id])).rows;
  eq(rows[0]?.actor_id, ids[name], `${action}: the authenticated administrator is recorded`);
  eq(rows[0]?.action, `community_chat.room_${action}`, `${action}: correct audit action`);
  ok(rows[0]?.created_at instanceof Date, `${action}: audit timestamp recorded`);
}
async function realSnapshot() {
  const snapshot = {};
  for (const [table, key, excluded, cast] of [
    ['community_chat_rooms', 'id', rooms, 'uuid'],
    ['community_chat_messages', 'room_id', rooms, 'uuid'],
    ['chat_room_private_messages', 'room_id', rooms, 'uuid'],
    ['chat_room_themes', 'room_id', rooms, 'uuid'],
    ['community_chat_uploads', 'owner_id', users, 'text'],
    ['community_chat_room_requests', 'requester_id', users, 'text'],
    ['admin_audit', 'actor_id', users, 'text'],
  ]) {
    snapshot[table] = (await pool.query(`SELECT count(*)::int AS n,
      coalesce(sum(hashtextextended(to_jsonb(t)::text,0)::numeric),0)::text AS hash
      FROM ${table} t WHERE ${key} IS NULL OR NOT(${key}=ANY($1::${cast}[]))`, [excluded])).rows[0];
  }
  // Do not read real users' passwords, email addresses or session tokens.
  snapshot.roles = (await pool.query(`SELECT count(*)::int AS n,
    coalesce(sum(hashtextextended(to_jsonb(t)::text,0)::numeric),0)::text AS hash
    FROM (SELECT user_id,role,disabled FROM afilli_auth_accounts WHERE NOT(user_id=ANY($1::text[]))) t`, [users])).rows[0];
  for (const table of ['community_chat_settings', 'community_chat_room_payment_settings']) {
    snapshot[table] = (await pool.query(`SELECT count(*)::int AS n,
      coalesce(sum(hashtextextended(to_jsonb(t)::text,0)::numeric),0)::text AS hash FROM ${table} t`)).rows[0];
  }
  return snapshot;
}

try {
  const original = await realSnapshot();
  originalSharedSettings = (await pool.query(`SELECT id,background_color,background_upload_id,updated_by,updated_at
    FROM community_chat_settings WHERE id=true`)).rows[0] ?? null;
  sharedSettingsSnapshotTaken = true;
  const password = `Temporary ${randomUUID()}`, passwordHash = await hashPassword(password);
  for (const role of [...managers, ...denied]) {
    const id = `${prefix}_${role}`, email = `${prefix}-${role}@example.com`;
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, `${prefix.slice(0, 15)}_${role}`]);
    users.push(id); ids[role] = id;
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified)
      VALUES($1,$2,$3,$4,true)`, [id, email, passwordHash, role]);
    const login = await api('/auth/login', null, 'POST', { email, password });
    ok(typeof login.token === 'string' && login.token.length > 20, `${role}: real native test session created`);
    tokens[role] = login.token;
  }
  const createInput = { clientId: randomUUID(), title: 'Synthetic admin room', description: 'Synthetic room description' };
  for (const role of [...denied, 'admin', 'management']) {
    await api('/admin/community-chat/rooms?includeAll=true', role, 'GET', undefined, 403);
    await api('/admin/community-chat/rooms', role, 'POST', createInput, 403);
  }
  const created = await api('/admin/community-chat/rooms', 'superadmin', 'POST', createInput, 201);
  rooms.push(created.id);
  const createReplay = await api('/admin/community-chat/rooms', 'superadmin', 'POST', createInput, 201);
  eq(createReplay.id, created.id, 'Repeated room-create identity returns the same room');
  const createAuditCount = (await pool.query(`SELECT count(*)::int AS n FROM admin_audit
    WHERE actor_id=$1 AND action='community_chat.room_create' AND target_id=$2`, [ids.superadmin, created.id])).rows[0].n;
  eq(createAuditCount, 1, 'Room-create retry creates only one audit record');
  for (const role of [...denied, 'admin', 'management']) {
    await api(`/admin/community-chat/rooms/${created.id}`, role, 'PATCH', {
      title: 'Unauthorized room title', description: 'No change',
    }, 403);
  }
  const renamed = await api(`/admin/community-chat/rooms/${created.id}`, 'superadmin', 'PATCH', {
    title: 'Updated synthetic room', description: 'Updated synthetic description',
  }, 200);
  eq(renamed.title, 'Updated synthetic room', 'Superadmin can rename a room');
  eq(renamed.description, 'Updated synthetic description', 'Superadmin can update the room description');
  const updateAudit = await pool.query(`SELECT actor_id FROM admin_audit
    WHERE action='community_chat.room_update' AND target_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1`, [created.id]);
  eq(updateAudit.rows[0]?.actor_id, ids.superadmin, 'Room update records the superadmin identity');

  const untitled = await makeRoom({ closed: false, theme: false });
  const defaultSettings = await api(`/community-chat/settings?roomId=${untitled}`, 'operator');
  const expectedSharedColor = originalSharedSettings?.updated_by ? originalSharedSettings.background_color : '#808080';
  eq(defaultSettings.backgroundColor, expectedSharedColor, 'An unconfigured room inherits the shared chat background');
  eq(defaultSettings.roomTheme, Boolean(originalSharedSettings?.updated_by), 'Shared appearance is identified consistently across rooms');
  for (const role of denied) {
    await api('/community-chat/uploads', role, 'POST', {
      clientId: randomUUID(), kind: 'background', contentType: 'image/jpeg', size: 2048,
    }, 403);
  }
  for (const role of ['admin', 'management']) {
    await api('/community-chat/uploads', role, 'POST', {
      clientId: randomUUID(), kind: 'background', contentType: 'image/jpeg', size: 2048,
    }, 403);
  }
  const upload = await api('/community-chat/uploads', 'superadmin', 'POST', {
    clientId: randomUUID(), kind: 'background', contentType: 'image/jpeg', size: 2048,
  });
  uploads.push(upload.id);
  eq(upload.ready, false, 'Superadmin background upload begins pending and owner-bound');
  const backgroundBody = {
    roomId: untitled, backgroundColor: '#445566', backgroundUploadId: originalSharedSettings?.background_upload_id ?? null,
  };
  await api('/admin/community-chat/settings', 'operator', 'PUT', backgroundBody, 403);
  await api('/admin/community-chat/settings', 'user', 'PUT', backgroundBody, 403);
  for (const role of ['admin', 'management']) {
    await api('/admin/community-chat/settings', role, 'PUT', backgroundBody, 403);
  }
  await api('/admin/community-chat/settings', 'superadmin', 'PUT', backgroundBody, 200);
  const chosen = await api(`/community-chat/settings?roomId=${untitled}`, 'operator');
  eq(chosen.backgroundColor, backgroundBody.backgroundColor, 'Superadmin can change the shared room background');
  eq(chosen.roomTheme, true, 'The superadmin-selected background is marked shared');

  const closed = await makeRoom(), open = await makeRoom({ closed: false });
  const preserved = await retained(closed);
  await act(closed, null, 'reopen', 401);
  await api(legacy(closed, 'reopen'), null, 'POST', {}, 401);

  for (const role of denied) {
    const before = await state(closed);
    const workspace = await api(work(open), role);
    eq(workspace.isAdmin, false, `${role}: UI receives no administrator capability`);
    eq(workspace.isSuperAdmin, false, `${role}: no superadmin capability is exposed`);
    eq(workspace.isOperator, role === 'operator', `${role}: ownership is separate from administrator authority`);
    await api('/admin/community-chat/rooms?includeAll=true', role, 'GET', undefined, 403);
    for (const action of ['close', 'reopen', 'archive']) await act(closed, role, action, 403);
    for (const action of ['close', 'reopen']) await api(legacy(closed, action), role, 'POST', {}, 403);
    eq(await state(closed), before, `${role}: denied actions change neither room, audit nor owner notices`);
  }
  await api(work(closed), 'user', 'POST', { action: 'reopen', actorId: ids.superadmin, role: 'superadmin', isAdmin: true }, [400, 403]);
  const owned = await makeRoom({ owner: ids.user });
  await act(owned, 'user', 'reopen', 403);
  await api(legacy(owned, 'reopen'), 'user', 'POST', {}, 403);

  const unreadRoom = await makeRoom({ closed: false });
  const firstUnreadIds = [randomUUID(), randomUUID()];
  for (const clientId of firstUnreadIds) {
    await pool.query(`INSERT INTO chat_room_private_messages(room_id,sender_id,recipient_id,client_id,body,read_at)
      VALUES($1,$2,$3,$4,'Unread synthetic message',NULL)`,
    [unreadRoom, ids.operator, ids.user, clientId]);
  }
  await pool.query(`INSERT INTO chat_room_private_messages(room_id,sender_id,recipient_id,client_id,body,read_at)
    VALUES($1,$2,$3,$4,'Unread in the opposite direction',NULL)`,
  [unreadRoom, ids.user, ids.operator, randomUUID()]);
  let unreadState = await api(`/community-chat/rooms/${unreadRoom}/private-unread`, 'user');
  eq(unreadState.totalUnreadCount, 2, 'Unread counts include every incoming message but exclude messages sent by the caller');
  eq(unreadState.items[0]?.peerId, ids.operator, 'Unread sender is scoped to this room and recipient');
  eq(unreadState.items[0]?.unreadCount, 2, 'Repeated unread messages keep one sender conversation with its full count');
  const incomingHistory = await api(`/community-chat/rooms/${unreadRoom}/private-messages?peerId=${ids.operator}`, 'user');
  const latestIncoming = incomingHistory.items.filter(message => message.senderId === ids.operator).at(-1)?.sequence;
  ok(typeof latestIncoming === 'string', 'Recipient can load the sender-specific private history');
  const readStream = await fetch(`${base}/community-chat-events?roomId=${unreadRoom}`, {
    headers: { Accept: 'text/event-stream', 'X-Afilli-Client': 'native', Authorization: `Bearer ${tokens.user}` },
  });
  assert.equal(readStream.status, 200, 'Private read updates can reach the active room stream');
  const readStreamReader = readStream.body.getReader();
  try {
    assert.match(await readSseChunk(readStreamReader), /"kind":"ready"/);
    checks++;
    const marked = await api(`/community-chat/rooms/${unreadRoom}/private-messages/read`, 'user', 'POST', {
      peerId: ids.operator, throughSequence: latestIncoming,
    });
    eq(marked.readCount, 2, 'Opening a conversation marks only incoming messages through the viewed sequence');
    let privateEvent = '';
    for (let attempt = 0; attempt < 6 && !/"kind":"private"/.test(privateEvent); attempt++) {
      privateEvent = await readSseChunk(readStreamReader);
    }
    assert.match(privateEvent, /"kind":"private"/, 'Read state is broadcast to other open clients');
    checks++;
  } finally { await readStreamReader.cancel(); await readStream.body.cancel().catch(() => undefined); }
  unreadState = await api(`/community-chat/rooms/${unreadRoom}/private-unread`, 'user');
  eq(unreadState.totalUnreadCount, 0, 'Reading all incoming messages clears the recipient notification');
  const attackerHistory = await api(`/community-chat/rooms/${unreadRoom}/private-messages?peerId=${ids.operator}`,
    'vip', 'GET', undefined, 404);
  eq(attackerHistory.error, 'Bu konuşma artık yok.',
    'A different room participant cannot read another pair’s private messages');
  const oppositeUnread = await api(`/community-chat/rooms/${unreadRoom}/private-unread`, 'operator');
  eq(oppositeUnread.totalUnreadCount, 1, 'Unread state is tracked independently for each recipient');
  const deniedRead = await api(`/community-chat/rooms/${unreadRoom}/private-messages/read`, 'vip', 'POST', {
    peerId: ids.operator, throughSequence: '9223372036854775807',
  }, 404);
  eq(deniedRead.error, 'Bu konuşma artık yok.', 'A non-member cannot mark another pair’s messages read');
  eq((await api(`/community-chat/rooms/${unreadRoom}/private-unread`, 'operator')).totalUnreadCount, 1,
    'Unauthorized read attempts do not clear the actual recipient’s notification');
  await pool.query(`INSERT INTO chat_room_private_messages(room_id,sender_id,recipient_id,client_id,body,read_at)
    VALUES($1,$2,$3,$4,'Arrived after the read cursor',NULL)`,
  [unreadRoom, ids.operator, ids.user, randomUUID()]);
  const olderRead = await api(`/community-chat/rooms/${unreadRoom}/private-messages/read`, 'user', 'POST', {
    peerId: ids.operator, throughSequence: latestIncoming,
  });
  eq(olderRead.readCount, 0, 'An older read cursor leaves later incoming messages unread');
  eq((await api(`/community-chat/rooms/${unreadRoom}/private-unread`, 'user')).totalUnreadCount, 1,
    'A message arriving during the open conversation keeps its unread indicator');
  await api(`/community-chat/rooms/${unreadRoom}/private-messages/read`, 'user', 'POST', {
    peerId: ids.operator,
    throughSequence: (await pool.query(`SELECT max(sequence)::text AS sequence FROM chat_room_private_messages
      WHERE room_id=$1 AND sender_id=$2 AND recipient_id=$3`, [unreadRoom, ids.operator, ids.user])).rows[0].sequence,
  });
  eq((await api(`/community-chat/rooms/${unreadRoom}/private-unread`, 'user')).totalUnreadCount, 0,
    'The unread dot clears only after every received message is read');

  // Keep system-room state untouched; two open synthetic CHT rooms exercise roomId isolation.
  const firstIsolationRoom = await makeRoom({ closed: false });
  const secondIsolationRoom = await makeRoom({ closed: false });
  for (const roomId of [firstIsolationRoom, secondIsolationRoom]) {
    await pool.query(`INSERT INTO chat_room_private_messages(room_id,sender_id,recipient_id,client_id,body,read_at)
      VALUES($1,$2,$3,$4,'Cross-room unread fixture',NULL)`,
    [roomId, ids.operator, ids.user, randomUUID()]);
  }
  eq((await api(`/community-chat/rooms/${firstIsolationRoom}/private-unread`, 'user')).totalUnreadCount, 1,
    'The same recipient has one unread private message in the first room');
  eq((await api(`/community-chat/rooms/${secondIsolationRoom}/private-unread`, 'user')).totalUnreadCount, 1,
    'The same recipient has one unread private message in the second room');
  const firstIsolationHistory = await api(
    `/community-chat/rooms/${firstIsolationRoom}/private-messages?peerId=${ids.operator}`, 'user');
  const firstIsolationSequence = firstIsolationHistory.items
    .filter(message => message.senderId === ids.operator).at(-1)?.sequence;
  ok(typeof firstIsolationSequence === 'string', 'First room has a readable incoming message sequence');
  const firstIsolationRead = await api(
    `/community-chat/rooms/${firstIsolationRoom}/private-messages/read`, 'user', 'POST',
    { peerId: ids.operator, throughSequence: firstIsolationSequence });
  eq(firstIsolationRead.readCount, 1, 'Reading the first room marks its incoming message read');
  eq((await api(`/community-chat/rooms/${firstIsolationRoom}/private-unread`, 'user')).totalUnreadCount, 0,
    'Reading the first room clears only its own unread indicator');
  eq((await api(`/community-chat/rooms/${secondIsolationRoom}/private-unread`, 'user')).totalUnreadCount, 1,
    'The second room remains unread until its own conversation is opened');
  const secondIsolationHistory = await api(
    `/community-chat/rooms/${secondIsolationRoom}/private-messages?peerId=${ids.operator}`, 'user');
  const secondIsolationSequence = secondIsolationHistory.items
    .filter(message => message.senderId === ids.operator).at(-1)?.sequence;
  ok(typeof secondIsolationSequence === 'string', 'Second room has its own incoming message sequence');
  const secondIsolationRead = await api(
    `/community-chat/rooms/${secondIsolationRoom}/private-messages/read`, 'user', 'POST',
    { peerId: ids.operator, throughSequence: secondIsolationSequence });
  eq(secondIsolationRead.readCount, 1, 'Reading the second room marks its own incoming message read');
  eq((await api(`/community-chat/rooms/${secondIsolationRoom}/private-unread`, 'user')).totalUnreadCount, 0,
    'The second room clears after its own conversation is read');

  for (const role of managers) {
    const workspace = await api(work(open), role);
    eq(workspace.isAdmin, true, `${role}: existing admin capability remains available`);
    eq(workspace.isSuperAdmin, role === 'superadmin', `${role}: superadmin status matches the actual role`);
    eq(workspace.isSystem, false, `${role}: custom-room metadata is exposed`);
    if (role === 'superadmin') {
      ok((await api('/admin/community-chat/rooms?includeAll=true', role)).some(r => r.id === closed), 'Superadmin can list closed rooms');
      const closedWorkspace = await api(work(closed), role);
      eq(closedWorkspace.isSuperAdmin, true, 'Superadmin can inspect a closed room workspace');
      await act(closed, role, 'reopen');
      eq((await state(closed)).room[0].closed_at, null, 'Superadmin can reopen through the workspace API');
      await audited(closed, role, 'reopen');
      await api(legacy(closed, 'close'), role, 'POST', {});
      await audited(closed, role, 'close');
      await api(legacy(closed, 'reopen'), role, 'POST', {});
      eq((await state(closed)).room[0].closed_at, null, 'Superadmin can reopen through the administrator API');
      await audited(closed, role, 'reopen');
      await act(closed, role, 'close');
      await audited(closed, role, 'close');
      eq(await retained(closed), preserved, 'Lifecycle controls preserve messages, themes, requests and paid expiry');
    } else {
      await api('/admin/community-chat/rooms?includeAll=true', role, 'GET', undefined, 403);
      await api(work(closed), role, 'GET', undefined, 404);
      const before = await state(closed);
      for (const action of ['close', 'reopen', 'archive']) {
        await act(closed, role, action, 403);
        await api(work(closed), role, 'POST', { action }, 403);
      }
      for (const action of ['close', 'reopen']) await api(legacy(closed, action), role, 'POST', {}, 403);
      eq(await state(closed), before, `${role}: cannot change or audit room lifecycle`);
    }
  }

  const beforeRevocation = await state(closed);
  await pool.query(`UPDATE afilli_auth_accounts SET role='user' WHERE user_id=$1`, [ids.management]);
  await act(closed, 'management', 'reopen', 403);
  await api(legacy(closed, 'reopen'), 'management', 'POST', {}, 403);
  eq((await api(work(open), 'management')).isAdmin, false, 'Existing session loses room rights after role revocation');
  eq(await state(closed), beforeRevocation, 'Revoked session cannot change room or audit');
  await pool.query(`UPDATE afilli_auth_accounts SET role='management' WHERE user_id=$1`, [ids.management]);
  await pool.query('UPDATE afilli_auth_accounts SET disabled=true WHERE user_id=$1', [ids.admin]);
  await act(closed, 'admin', 'reopen', 401);
  await api(legacy(closed, 'reopen'), 'admin', 'POST', {}, 401);
  eq(await state(closed), beforeRevocation, 'Disabled administrator cannot use an existing session to reopen');
  await pool.query('UPDATE afilli_auth_accounts SET disabled=false WHERE user_id=$1', [ids.admin]);

  const expired = await makeRoom({ expired: true }), expiredBefore = await state(expired);
  const system = await makeRoom({ system: true, closed: false }), systemBefore = await state(system);
  for (const role of ['admin', 'management']) {
    await act(expired, role, 'reopen', 403);
    await api(legacy(expired, 'reopen'), role, 'POST', {}, 403);
    for (const action of ['close', 'reopen', 'archive']) await act(system, role, action, 403);
  }
  const role = 'superadmin';
  await act(expired, role, 'reopen', 409);
  await api(legacy(expired, 'reopen'), role, 'POST', {}, 409);
  eq((await api(work(system), role)).isSystem, true, 'Superadmin receives system-room metadata');
  const systemContents = await retained(system);
  await act(system, role, 'close');
  ok((await state(system)).room[0].closed_at, 'Superadmin can temporarily close a system room');
  await audited(system, role, 'close');
  await api(legacy(system, 'reopen'), role, 'POST', {});
  eq((await state(system)).room[0].closed_at, null, 'Superadmin can reopen a system room');
  await audited(system, role, 'reopen');
  eq(await retained(system), systemContents, 'System-room lifecycle changes preserve its content');
  const archived = await makeRoom({ closed: false }), keep = await retained(archived);
  await act(archived, role, 'archive');
  const archivedState = await state(archived);
  ok(archivedState.room[0].closed_at && archivedState.room[0].archived_at, 'Superadmin can permanently archive a custom room');
  await audited(archived, role, 'archive');
  await act(archived, role, 'reopen', 409);
  await api(legacy(archived, 'reopen'), role, 'POST', {}, 409);
  eq(await state(archived), archivedState, 'Archived room cannot be reopened');
  eq(await retained(archived), keep, 'Permanent archive retains public/private messages, settings and approval records');
  ok((await api('/admin/community-chat/rooms?includeAll=true', role)).some(r => r.id === archived && r.archivedAt),
    'Archived room history remains visible to superadmin');
  const permanentSystemArchive = await makeRoom({ system: true, closed: false });
  await act(permanentSystemArchive, role, 'archive');
  ok((await state(permanentSystemArchive)).room[0].archived_at, 'Superadmin can archive a system room');
  await audited(permanentSystemArchive, role, 'archive');
  eq(await state(expired), expiredBefore, 'Reopening never extends an expired paid term');

  const deletionRoom = await makeRoom({ system: true, closed: false });
  const deletionUploadId = randomUUID(), deletionUploadClientId = randomUUID();
  uploads.push(deletionUploadId);
  await pool.query(`INSERT INTO community_chat_uploads(id,owner_id,client_id,kind,content_type,size,ready,source_put_until)
    VALUES($1,$2,$3,'photo','image/jpeg',2048,true,clock_timestamp()+interval '15 minutes')`,
  [deletionUploadId, ids.operator, deletionUploadClientId]);
  await pool.query('UPDATE chat_room_themes SET background_upload_id=$2 WHERE room_id=$1',
    [deletionRoom, deletionUploadId]);
  await pool.query(`UPDATE community_chat_room_requests SET receipt_client_id=$2,receipt_content_type='image/jpeg',
    receipt_size=2048,receipt_ready=true WHERE room_id=$1`, [deletionRoom, deletionUploadClientId]);
  await pool.query(`INSERT INTO community_chat_messages(room_id,sender_id,client_id,payload_hash,body,type,media_id)
    VALUES($1,$2,$3,$4,'','photo',$5)`,
  [deletionRoom, ids.operator, randomUUID(), 'a'.repeat(64), deletionUploadId]);
  const deletionRoomContents = await retained(deletionRoom);
  const deletionClientId = randomUUID();
  for (const unauthorized of [...denied, 'admin', 'management']) {
    await api(`/admin/community-chat/rooms/${deletionRoom}`, unauthorized, 'DELETE', { clientId: deletionClientId }, 403);
  }
  await api(`/admin/community-chat/rooms/${deletionRoom}`, null, 'DELETE', { clientId: deletionClientId }, 401);
  eq(await retained(deletionRoom), deletionRoomContents, 'Unauthorized room deletion preserves all room content');
  const deletedRoom = await api(`/admin/community-chat/rooms/${deletionRoom}`, role, 'DELETE', { clientId: deletionClientId });
  eq(deletedRoom.roomId, deletionRoom, 'Superadmin can permanently delete a system room');
  eq(deletedRoom.deletedMessageCount, 2, 'Deletion reports how many public messages were removed');
  eq((await retained(deletionRoom)).room.length, 0, 'Deleted room is removed');
  for (const table of ['community_chat_messages', 'chat_room_private_messages', 'chat_room_themes', 'community_chat_room_requests']) {
    eq((await pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE room_id=$1`, [deletionRoom])).rows[0].n,
      0, `Deletion removes related ${table} rows`);
  }
  const deletionAudit = await pool.query(`SELECT actor_id,action,changes FROM admin_audit
    WHERE target_type='community_chat_room' AND target_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1`, [deletionRoom]);
  eq(deletionAudit.rows[0]?.actor_id, ids.superadmin, 'Deletion audit records the responsible superadmin');
  eq(deletionAudit.rows[0]?.action, 'community_chat.room_delete', 'Deletion leaves an accountability tombstone');
  eq((await pool.query(`SELECT count(*)::int AS n FROM admin_audit
    WHERE target_type='community_chat_room' AND target_id=$1`, [deletionRoom])).rows[0].n,
  1, 'Only the deletion tombstone remains in the room audit history');
  const queuedUpload = (await pool.query('SELECT delete_requested_at,purged_at FROM community_chat_uploads WHERE id=$1',
    [deletionUploadId])).rows[0];
  ok(queuedUpload?.delete_requested_at instanceof Date && queuedUpload.purged_at === null,
    'Room-linked media is queued for safe object-storage cleanup');
  const deletionReplay = await api(`/admin/community-chat/rooms/${deletionRoom}`, role, 'DELETE', { clientId: deletionClientId });
  eq(deletionReplay, deletedRoom, 'Retrying a completed deletion returns the original result');
  const conflictRoom = await makeRoom({ closed: false });
  await api(`/admin/community-chat/rooms/${conflictRoom}`, role, 'DELETE', { clientId: deletionClientId }, 409);
  const stateAfterDelete = await api('/community-chat/state', role);
  eq(stateAfterDelete.isSuperAdmin, true, 'Superadmin can still load their role with no public room');
  await api(`/community-chat/messages?roomId=${deletionRoom}`, 'user', 'GET', undefined, 404);
  const streamResponse = await fetch(`${base}/community-chat-events?roomId=${deletionRoom}`, {
    headers: { Accept: 'text/event-stream', 'X-Afilli-Client': 'native', Authorization: `Bearer ${tokens.superadmin}` },
  });
  assert.equal(streamResponse.status, 200, 'deleted-room client can subscribe to public room-list changes');
  const streamReader = streamResponse.body.getReader();
  try {
    const readyEvent = await readSseChunk(streamReader);
    assert.match(readyEvent, /"kind":"ready"/);
    checks++;
    const liveRoom = await api('/admin/community-chat/rooms', role, 'POST', {
      clientId: randomUUID(), title: 'Synthetic live room', description: '',
    }, 201);
    rooms.push(liveRoom.id);
    const roomsEvent = await readSseChunk(streamReader);
    assert.match(roomsEvent, /"kind":"rooms"/, 'new room reaches clients without an active room in real time');
    checks++;
  } finally { await streamReader.cancel(); await streamResponse.body.cancel().catch(() => undefined); }
  ok(!(await api('/community-chat/rooms', role)).rooms.some(room => room.id === deletionRoom),
    'Deleted room no longer appears in the active room list');

  const webUi = await readFile(new URL('../../afilli-web/src/components/chat-salon-admin.tsx', import.meta.url), 'utf8');
  for (const pattern of [
    /if \(!isSuperAdmin \|\| deleteRoom\.isPending\) return/,
    /Kalıcı sil/,
    /Bu işlem geri alınamaz/,
    /room\.isSystem/,
    /useDeleteAdminCommunityChatRoom/,
    /deleteClientIds\.current\.get\(room\.id\)/,
  ]) { assert.match(webUi, pattern); checks++; uiChecks++; }
  const communityUi = await readFile(new URL('../../app/community-chat.tsx', import.meta.url), 'utf8');
  for (const pattern of [
    /enabled: !!state\.data\?\.isSuperAdmin/,
    /\{isSuperAdmin \? <>/,
    /community-admin-room-create/,
    /community-admin-room-edit-save/,
    /useDeleteAdminCommunityChatRoom/,
    /community-admin-room-delete-\$\{room\.id\}/,
    /Bu işlem geri alınamaz/,
    /roomDeleteClientIds\.current\.get\(room\.id\)/,
  ]) { assert.match(communityUi, pattern); checks++; uiChecks++; }
  const adminUi = await readFile(new URL('../../app/admin.tsx', import.meta.url), 'utf8');
  assert.match(adminUi, /o\.role === 'superadmin' \? <NavRow icon="message-circle"/);
  checks++; uiChecks++;
  if (sharedSettingsSnapshotTaken && originalSharedSettings) {
    await pool.query(`INSERT INTO community_chat_settings(id,background_color,background_upload_id,updated_by,updated_at)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO UPDATE SET background_color=excluded.background_color,
      background_upload_id=excluded.background_upload_id,updated_by=excluded.updated_by,updated_at=excluded.updated_at`,
    [originalSharedSettings.id, originalSharedSettings.background_color, originalSharedSettings.background_upload_id,
      originalSharedSettings.updated_by, originalSharedSettings.updated_at]);
  } else if (sharedSettingsSnapshotTaken) {
    await pool.query('DELETE FROM community_chat_settings WHERE id=true');
  }
  eq(await realSnapshot(), original, 'Existing rooms, messages, settings, payments, audits and real account roles were not changed');
} finally {
  // Exact, successfully inserted IDs only. No real room, account, message or object-storage file is targeted.
  try {
    if (sharedSettingsSnapshotTaken && originalSharedSettings) {
      await pool.query(`INSERT INTO community_chat_settings(id,background_color,background_upload_id,updated_by,updated_at)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO UPDATE SET background_color=excluded.background_color,
        background_upload_id=excluded.background_upload_id,updated_by=excluded.updated_by,updated_at=excluded.updated_at`,
      [originalSharedSettings.id, originalSharedSettings.background_color, originalSharedSettings.background_upload_id,
        originalSharedSettings.updated_by, originalSharedSettings.updated_at]);
    } else if (sharedSettingsSnapshotTaken) {
      await pool.query('DELETE FROM community_chat_settings WHERE id=true');
    }
    for (const table of ['chat_room_private_messages', 'chat_room_presence', 'chat_room_bans', 'chat_room_themes',
      'community_chat_room_mutes', 'community_chat_room_notices', 'community_chat_messages']) {
      await pool.query(`DELETE FROM ${table} WHERE room_id=ANY($1::uuid[])`, [rooms]);
    }
    await pool.query('DELETE FROM community_chat_uploads WHERE id=ANY($1::uuid[])', [uploads]);
    await pool.query('DELETE FROM community_chat_room_requests WHERE requester_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM community_chat_rooms WHERE id=ANY($1::uuid[])', [rooms]);
    await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[])', [users]);
    for (const table of ['afilli_auth_codes', 'afilli_auth_sessions', 'afilli_auth_accounts']) {
      await pool.query(`DELETE FROM ${table} WHERE user_id=ANY($1::text[])`, [users]);
    }
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
    eq((await pool.query('SELECT count(*)::int AS n FROM community_users WHERE id=ANY($1::text[])', [users])).rows[0].n, 0, 'Synthetic accounts cleaned');
    eq((await pool.query('SELECT count(*)::int AS n FROM community_chat_rooms WHERE id=ANY($1::uuid[])', [rooms])).rows[0].n, 0, 'Synthetic rooms cleaned');
  } finally { await pool.end(); }
}
  console.log(`Passed ${checks} lifecycle and room-management checks across ${requests} authenticated/unauthenticated HTTP requests, including ${uiChecks} UI source guards. Synthetic fixtures cleaned; no real-device or signed-in browser UI test was performed.`);
