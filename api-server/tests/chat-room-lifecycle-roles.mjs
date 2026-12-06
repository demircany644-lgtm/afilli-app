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
const users = [], rooms = [], ids = {}, tokens = {};
const allowed = ['admin', 'management', 'superadmin'];
const denied = ['operator', 'vip', 'master', 'user'];
let checks = 0, requests = 0, uiChecks = 0;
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
const act = (id, name, action, status = 200) => api(work(id), name, 'POST', { action }, status);
async function makeRoom({ closed = true, system = false, expired = false, owner = ids.operator } = {}) {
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
  await pool.query(`INSERT INTO chat_room_themes(room_id,background_color,updated_by) VALUES($1,'#123456',$2)`, [id, ids.admin]);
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
  const password = `Temporary ${randomUUID()}`, passwordHash = await hashPassword(password);
  for (const role of [...allowed, ...denied]) {
    const id = `${prefix}_${role}`, email = `${prefix}-${role}@example.com`;
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, `${prefix.slice(0, 15)}_${role}`]);
    users.push(id); ids[role] = id;
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified)
      VALUES($1,$2,$3,$4,true)`, [id, email, passwordHash, role]);
    const login = await api('/auth/login', null, 'POST', { email, password });
    ok(typeof login.token === 'string' && login.token.length > 20, `${role}: real native test session created`);
    tokens[role] = login.token;
  }
  const closed = await makeRoom(), open = await makeRoom({ closed: false });
  const preserved = await retained(closed);
  await act(closed, null, 'reopen', 401);
  await api(legacy(closed, 'reopen'), null, 'POST', {}, 401);

  for (const role of denied) {
    const before = await state(closed);
    const workspace = await api(work(open), role);
    eq(workspace.isAdmin, false, `${role}: UI receives no administrator capability`);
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

  for (const role of allowed) {
    const workspace = await api(work(closed), role);
    eq(workspace.isAdmin, true, `${role}: UI receives administrator capability on closed rooms`);
    eq(workspace.isSystem, false, `${role}: custom-room lifecycle controls can be shown`);
    ok((await api('/admin/community-chat/rooms?includeAll=true', role)).some(r => r.id === closed), `${role}: closed room available in admin list`);
    await act(closed, role, 'reopen');
    eq((await state(closed)).room[0].closed_at, null, `${role}: workspace API reopened room`);
    await audited(closed, role, 'reopen');
    await api(legacy(closed, 'close'), role, 'POST', {});
    await audited(closed, role, 'close');
    await api(legacy(closed, 'reopen'), role, 'POST', {});
    eq((await state(closed)).room[0].closed_at, null, `${role}: administrator API reopened room`);
    await audited(closed, role, 'reopen');
    await act(closed, role, 'close');
    await audited(closed, role, 'close');
    eq(await retained(closed), preserved, `${role}: messages, room configuration, approval record and paid expiry preserved`);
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
  for (const role of allowed) {
    await act(expired, role, 'reopen', 409);
    await api(legacy(expired, 'reopen'), role, 'POST', {}, 409);
    eq((await api(work(system), role)).isSystem, true, `${role}: system-room metadata suppresses lifecycle controls`);
    for (const action of ['close', 'reopen', 'archive']) await act(system, role, action, 409);
    for (const action of ['close', 'reopen']) await api(legacy(system, action), role, 'POST', {}, 409);
    const archived = await makeRoom({ closed: false }), keep = await retained(archived);
    await act(archived, role, 'archive');
    const archivedState = await state(archived);
    ok(archivedState.room[0].closed_at && archivedState.room[0].archived_at, `${role}: permanent removal means archival`);
    await audited(archived, role, 'archive');
    await act(archived, role, 'reopen', 409);
    await api(legacy(archived, 'reopen'), role, 'POST', {}, 409);
    eq(await state(archived), archivedState, `${role}: archived room cannot be reopened`);
    eq(await retained(archived), keep, `${role}: permanent archive retains public/private messages, settings and approval records`);
    ok((await api('/admin/community-chat/rooms?includeAll=true', role)).some(r => r.id === archived && r.archivedAt),
      `${role}: archival history remains accessible in the admin list`);
  }
  eq(await state(system), systemBefore, 'Neither API changed the synthetic system room');
  eq(await state(expired), expiredBefore, 'Reopening never extends an expired paid term');

  const ui = await readFile(new URL('../../components/ChatRoomWorkspace.tsx', import.meta.url), 'utf8');
  for (const pattern of [
    /data\?\.isAdmin && !workspace\.isError/,
    /data\.isSystem === false \? <>/,
    /!data\?\.isAdmin \|\| data\.isSystem !== false \|\| workspace\.isError/,
    /invalidateQueries\(\{ queryKey: getGetAdminCommunityChatRoomsQueryKey\(\)/,
    /Arşivleme odayı kalıcı kapatır; kullanıcı, mesaj ve ödeme kayıtlarını silmez/,
  ]) { assert.match(ui, pattern); checks++; uiChecks++; }
  eq(await realSnapshot(), original, 'Existing rooms, messages, settings, payments, audits and real account roles were not changed');
} finally {
  // Exact, successfully inserted IDs only. No real room, account, message or object-storage file is targeted.
  try {
    for (const table of ['chat_room_private_messages', 'chat_room_presence', 'chat_room_bans', 'chat_room_themes',
      'community_chat_room_mutes', 'community_chat_room_notices', 'community_chat_messages']) {
      await pool.query(`DELETE FROM ${table} WHERE room_id=ANY($1::uuid[])`, [rooms]);
    }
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
console.log(`Passed ${checks} lifecycle role checks across ${requests} authenticated/unauthenticated HTTP requests, including ${uiChecks} UI source guards. Synthetic fixtures cleaned; no real-device or signed-in browser UI test was performed.`);
