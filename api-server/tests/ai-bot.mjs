import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { AFILLI_BOT_ID, afilliBotWelcomeMessage } from '../src/lib/afilli-bot-identity.ts';
import { assertDevelopmentDatabaseTarget } from '../tools/development-db-guard.ts';

assertDevelopmentDatabaseTarget('Synthetic Afilli Bot policy tests');
assert.ok(process.env.REPLIT_DEV_DOMAIN, 'Use the managed development API, never production.');

const base = process.env.AFFILLI_TEST_API_BASE ?? 'http://127.0.0.1:8080/api';
const tag = randomUUID().replaceAll('-', '');
const userId = `ai_policy_${tag}_reader`;
const nickname = `Bot policy ${tag.slice(0, 8)}`;
const email = `ai-policy-${tag}@example.com`;
const password = `Synthetic-${randomUUID()}`;
const roomId = randomUUID();
const welcome = afilliBotWelcomeMessage(nickname);
let token;
let conversationId;
let requestId;
let streams = [];
let checks = 0;

async function api(path, method = 'GET', data, expected = 200) {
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
  assert.equal(response.status, expected, `${method} ${path}: ${text}`);
  checks++;
  return text ? JSON.parse(text) : null;
}

async function openEvents() {
  const controller = new AbortController();
  const headerTimeout = setTimeout(() => controller.abort(), 8000);
  let response;
  try {
    response = await fetch(`${base}/community-chat-events?roomId=${roomId}`, {
      headers: { Accept: 'text/event-stream', Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
  } finally { clearTimeout(headerTimeout); }
  if (response.status !== 200) throw new Error(`Room event stream failed (${response.status}): ${await response.text()}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const readyTimeout = setTimeout(() => controller.abort(), 8000);
  let buffer = '', ready = false;
  try {
    while (!ready) {
      const { value, done } = await reader.read();
      assert.ok(!done, 'The room event stream stayed open until its ready event.');
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.search(/\r?\n\r?\n/);
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary);
        const separator = /\r?\n\r?\n/.exec(buffer.slice(boundary));
        buffer = buffer.slice(boundary + (separator?.[0].length ?? 2));
        const line = frame.split(/\r?\n/).find(item => item.startsWith('data:'));
        if (line && JSON.parse(line.slice(5).trim()).kind === 'ready') ready = true;
        boundary = buffer.search(/\r?\n\r?\n/);
      }
    }
  } finally { clearTimeout(readyTimeout); }
  streams.push({ controller, reader });
}

try {
  const bot = await pool.query('SELECT 1 FROM community_users WHERE id=$1', [AFILLI_BOT_ID]);
  assert.equal(bot.rowCount, 1, 'The system bot is initialized.');
  const moderationTables = await pool.query(`SELECT
    to_regclass('ai_bot_settings') IS NOT NULL
    AND to_regclass('ai_bot_requests') IS NOT NULL
    AND to_regclass('ai_bot_private_messages') IS NOT NULL
    AND to_regclass('ai_bot_daily_word_usage') IS NOT NULL AS ready`);
  assert.equal(moderationTables.rows[0]?.ready, true, 'The shared quota and existing bot history tables remain available.');

  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [userId, nickname]);
  const passwordHash = await hashPassword(password);
  await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified)
    VALUES($1,$2,$3,'user',true)`, [userId, email, passwordHash]);
  await pool.query(`INSERT INTO community_chat_rooms(id,owner_id,title,description,is_system)
    VALUES($1,$2,'Synthetic Afilli Bot policy room','Isolated development test room',false)`, [roomId, userId]);
  const login = await api('/auth/login', 'POST', { email, password });
  token = login.token;
  assert.ok(token, 'The synthetic test account authenticated.');
  const quota = await api('/ai-bot/quota');
  assert.equal(quota.dailyLimit, 500);
  assert.equal(quota.remainingWords, 500);

  await api('/ai-bot/messages', 'GET', undefined, 410);
  await api('/ai-bot/messages', 'DELETE', undefined, 410);
  await api('/ai-bot/messages', 'POST', { clientId: randomUUID(), content: 'A private bot request' }, 410);
  const legacyRequest = await pool.query(`INSERT INTO ai_bot_requests(id,owner_id,client_id,scope,payload_hash,status)
    VALUES($1,$2,$3,'private',$4,'completed') RETURNING id`,
  [randomUUID(), userId, randomUUID(), createHash('sha256').update('synthetic-old-history').digest('hex')]);
  requestId = legacyRequest.rows[0].id;
  await pool.query(`INSERT INTO ai_bot_private_messages(owner_id,request_id,role,content)
    VALUES($1,$2,'user','Preserved synthetic private history')`, [userId, requestId]);
  const oldHistoryBefore = await pool.query('SELECT count(*)::int AS count FROM ai_bot_private_messages WHERE owner_id=$1', [userId]);
  await api('/ai-bot/messages', 'GET', undefined, 410);
  await api('/ai-bot/messages', 'DELETE', undefined, 410);
  const oldHistoryAfter = await pool.query('SELECT count(*)::int AS count FROM ai_bot_private_messages WHERE owner_id=$1', [userId]);
  assert.equal(oldHistoryAfter.rows[0].count, oldHistoryBefore.rows[0].count, 'Disabling private bot chat does not delete historical records.');
  checks++;

  await api('/conversations', 'POST', { peerId: AFILLI_BOT_ID }, 410);
  conversationId = randomUUID();
  await pool.query(`INSERT INTO conversations(id,user_low,user_high)
    VALUES($1,least($2::text,$3::text),greatest($2::text,$3::text))`, [conversationId, userId, AFILLI_BOT_ID]);
  const inbox = await api('/conversations');
  assert.ok(!inbox.some(item => item.peer.id === AFILLI_BOT_ID), 'Legacy bot conversations are hidden from the private inbox.');
  await api(`/conversations/${conversationId}`, 'GET', undefined, 410);
  await api(`/conversations/${conversationId}/messages`, 'POST', {
    clientId: randomUUID(), body: 'Blocked legacy bot DM',
  }, 410);
  await api(`/community-chat/rooms/${roomId}/private-messages?peerId=${AFILLI_BOT_ID}`, 'GET', undefined, 410);
  await api(`/community-chat/rooms/${roomId}/private-messages`, 'POST', {
    peerId: AFILLI_BOT_ID, clientId: randomUUID(), body: 'Blocked room-private bot message',
  }, 410);

  await Promise.all([openEvents(), openEvents()]);
  const joined = await pool.query(`SELECT count(*)::int AS count FROM community_chat_messages
    WHERE room_id=$1 AND sender_id=$2 AND body=$3`, [roomId, AFILLI_BOT_ID, welcome]);
  assert.equal(joined.rows[0].count, 1, 'Parallel room connections create one public welcome per presence session.');
  const mentionBody = `AfilliBot without an explicit mention stays silent ${tag}`;
  const mention = await api('/community-chat/messages', 'POST', {
    clientId: randomUUID(), roomId, body: mentionBody,
  }, 201);
  const mentionReply = await pool.query(`SELECT count(*)::int AS count FROM community_chat_messages
    WHERE room_id=$1 AND sender_id=$2 AND reply_to_id=$3`, [roomId, AFILLI_BOT_ID, mention.id]);
  assert.equal(mentionReply.rows[0].count, 0, 'A message without an explicit bot mention does not trigger an AI response.');
  const groupRequests = await pool.query(`SELECT count(*)::int AS count FROM ai_bot_requests
    WHERE owner_id=$1 AND scope='group'`, [userId]);
  assert.equal(groupRequests.rows[0].count, 0, 'A message without an explicit mention does not create an AI generation request.');
  checks += 3;

  console.log(`PASS: ${checks} Afilli Bot policy checks: private APIs disabled, legacy records preserved, quota endpoint, inbox and old threads blocked, public welcome deduplicated, and explicit-mention behavior.`);
} finally {
  for (const stream of streams) {
    stream.controller.abort();
    await stream.reader.cancel().catch(() => {});
  }
  const botMessageBodies = [welcome, `AfilliBot without an explicit mention stays silent ${tag}`];
  await pool.query('DELETE FROM chat_room_presence WHERE user_id=$1', [userId]);
  await pool.query('DELETE FROM community_chat_messages WHERE sender_id=$1 OR (sender_id=$2 AND body=ANY($3::text[]))',
    [userId, AFILLI_BOT_ID, botMessageBodies]);
  await pool.query('DELETE FROM community_chat_rooms WHERE id=$1', [roomId]);
  if (conversationId) await pool.query('DELETE FROM conversations WHERE id=$1', [conversationId]);
  if (requestId) await pool.query('DELETE FROM ai_bot_requests WHERE id=$1', [requestId]);
  await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=$1', [userId]);
  await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=$1', [userId]);
  await pool.query('DELETE FROM community_users WHERE id=$1', [userId]);
  await pool.end();
}
