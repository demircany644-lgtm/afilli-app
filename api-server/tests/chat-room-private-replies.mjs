import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { assertDevelopmentDatabaseTarget } from '../tools/development-db-guard.ts';

assertDevelopmentDatabaseTarget('Synthetic room-private reply integration checks');
const prefix = `roomreply_${randomUUID().replaceAll('-', '')}`;
const password = `Test ${randomUUID()}`;
const users = [], rooms = [], tokens = {}, ids = {};
const base = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;
let checks = 0;
const eq = (actual, expected, label) => { assert.deepEqual(actual, expected, label); checks++; };
const nickname = name => `${prefix.slice(0, 18)}${name}`;

async function api(path, token, method = 'GET', data, status = 200) {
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
  eq(response.status, status, `${method} ${path}: ${result?.error ?? 'Unexpected response status'}`);
  return result;
}

const privatePath = roomId => `/community-chat/rooms/${roomId}/private-messages`;
try {
  const hash = await hashPassword(password);
  for (const name of ['a', 'b']) {
    const id = `${prefix}_${name}`;
    ids[name] = id;
    users.push(id);
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, nickname(name)]);
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified)
      VALUES($1,$2,$3,'user',true)`, [id, `${prefix}-${name}@example.com`, hash]);
    tokens[name] = (await api('/auth/login', null, 'POST', {
      email: `${prefix}-${name}@example.com`, password,
    })).token;
  }
  for (let i = 0; i < 2; i++) {
    const roomId = randomUUID();
    rooms.push(roomId);
    await pool.query(`INSERT INTO community_chat_rooms(id,owner_id,title,expires_at)
      VALUES($1,$2,$3,now()+interval '30 days')`, [roomId, ids.a, `${prefix}-${i}`]);
    for (const userId of [ids.a, ids.b]) {
      await pool.query(`INSERT INTO chat_room_presence(room_id,user_id,connection_id,expires_at)
        VALUES($1,$2,$3,clock_timestamp()+interval '5 minutes')`, [roomId, userId, randomUUID()]);
    }
  }
  const [room, otherRoom] = rooms;
  const firstInput = { peerId: ids.b, clientId: randomUUID(), body: 'Original room message' };
  const first = await api(privatePath(room), tokens.a, 'POST', firstInput, 201);
  const otherRoomTarget = await api(privatePath(otherRoom), tokens.a, 'POST', {
    peerId: ids.b, clientId: randomUUID(), body: 'Different room target',
  }, 201);
  const secondTarget = await api(privatePath(room), tokens.a, 'POST', {
    peerId: ids.b, clientId: randomUUID(), body: 'Second target in this conversation',
  }, 201);

  const replyInput = { peerId: ids.a, clientId: randomUUID(), body: 'A quoted room reply', replyToId: first.id };
  const reply = await api(privatePath(room), tokens.b, 'POST', replyInput, 201);
  eq(reply.replyToId, first.id, 'Room-private reply stores the target id');
  eq(reply.reply.id, first.id, 'Room-private send includes a reply preview');
  eq(reply.reply.senderId, ids.a, 'Reply preview identifies its sender');
  eq(reply.reply.senderNickname, nickname('a'), 'Reply preview includes the sender name');
  eq(reply.reply.body, firstInput.body, 'Reply preview includes the original text');
  const retried = await api(privatePath(room), tokens.b, 'POST', replyInput, 201);
  eq(retried.id, reply.id, 'Idempotent retry returns the same room message');
  eq(retried.reply.id, first.id, 'Idempotent retry preserves its preview');
  await api(privatePath(room), tokens.b, 'POST', { ...replyInput, replyToId: secondTarget.id }, 409);
  await api(privatePath(room), tokens.a, 'POST', {
    peerId: ids.b, clientId: randomUUID(), body: 'Cross-room quote is rejected', replyToId: otherRoomTarget.id,
  }, 422);
  const history = await api(`${privatePath(room)}?peerId=${ids.a}`, tokens.b);
  eq(history.items.find(message => message.id === reply.id)?.reply?.body, firstInput.body,
    'Private history returns the same reply preview');
  eq((await pool.query(`SELECT count(*)::int AS count FROM chat_room_private_messages
    WHERE room_id=$1 AND sender_id=$2 AND client_id=$3`, [room, ids.b, replyInput.clientId])).rows[0].count,
  1, 'Retry creates one persisted message');
  console.log(`PASS: ${checks} room-private reply, preview, retry, and room-isolation assertions.`);
} finally {
  if (rooms.length) {
    await pool.query('DELETE FROM chat_room_private_messages WHERE room_id=ANY($1::uuid[])', [rooms]);
    await pool.query('DELETE FROM chat_room_presence WHERE room_id=ANY($1::uuid[])', [rooms]);
    await pool.query('DELETE FROM community_chat_rooms WHERE id=ANY($1::uuid[])', [rooms]);
  }
  if (users.length) {
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
  }
  await pool.end();
}
