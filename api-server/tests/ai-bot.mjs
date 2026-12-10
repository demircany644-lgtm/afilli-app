import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { AFILLI_BOT_ID } from '../src/lib/afilli-bot-identity.ts';
import { completeAfilliBotModel, maybeReplyToAfilliBotMention, processAfilliBotMention, streamPrivateAfilliBotReply } from '../src/lib/afilli-bot-service.ts';
import { assertDevelopmentDatabaseTarget } from '../tools/development-db-guard.ts';

assertDevelopmentDatabaseTarget('Synthetic Afilli Bot tests');
assert.ok(process.env.REPLIT_DEV_DOMAIN, 'Use the managed development API, never production.');

const base = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;
const tag = randomUUID().replaceAll('-', '');
const names = ['owner', 'other', 'root', 'admin'];
const roles = { owner: 'user', other: 'user', root: 'superadmin', admin: 'admin' };
const ids = Object.fromEntries(names.map(name => [name, `ai_bot_${tag}_${name}`]));
const emails = Object.fromEntries(names.map(name => [name, `ai-bot-${name}-${tag}@example.com`]));
const tokens = {};
let checks = 0;
let syntheticRoomId;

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
  const text = await response.text();
  assert.equal(response.status, expected, `${method} ${path}: ${text}`);
  checks++;
  return text ? JSON.parse(text) : null;
}

class SseResponse extends EventEmitter {
  statusCode = 0;
  writableEnded = false;
  headers = {};
  chunks = [];
  status(value) { this.statusCode = value; return this; }
  setHeader(name, value) { this.headers[name] = value; }
  flushHeaders() {}
  write(value) { this.chunks.push(value); return true; }
  end() { this.writableEnded = true; }
  events() {
    return this.chunks.join('').split('\n\n').filter(Boolean).map(frame => {
      const line = frame.split('\n').find(part => part.startsWith('data:'));
      return line ? JSON.parse(line.slice(5).trim()) : null;
    }).filter(Boolean);
  }
}

async function generate(ownerId, clientId, content, model) {
  const response = new SseResponse();
  await streamPrivateAfilliBotReply(ownerId, clientId, content, response, model);
  return response.events();
}

try {
  const password = `Synthetic-${randomUUID()}`;
  const passwordHash = await hashPassword(password);
  for (const name of names) {
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [ids[name], `AI test ${name} ${tag.slice(0, 6)}`]);
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified)
      VALUES($1,$2,$3,$4,true)`, [ids[name], emails[name], passwordHash, roles[name]]);
    const login = await api('/auth/login', null, 'POST', { email: emails[name], password });
    assert.ok(login.token, `${name}: authenticated test token`); checks++;
    tokens[name] = login.token;
  }

  await api('/ai-bot/messages', null, 'GET', undefined, 401);
  await api('/admin/ai-bot/settings', 'owner', 'GET', undefined, 403);
  await api('/admin/ai-bot/settings', 'admin', 'GET', undefined, 403);
  const rootSettings = await api('/admin/ai-bot/settings', 'root');
  const botIdentity = await pool.query('SELECT nickname FROM community_users WHERE id=$1', [AFILLI_BOT_ID]);
  assert.equal(rootSettings.nickname, botIdentity.rows[0]?.nickname);
  assert.ok(rootSettings.nickname.trim().length > 0); checks++;
  await api('/admin/ai-bot/settings', 'owner', 'PUT', {
    nickname: 'Unauthorized test write', greeting: 'No change', personality: 'No change',
  }, 403);

  const online = await api('/community-chat/online', 'owner');
  const bot = online.items.find(item => item.id === AFILLI_BOT_ID);
  assert.equal(bot?.isBot, true, 'The permanent bot identity appears in the shared online list');
  const botLogin = await pool.query('SELECT 1 FROM afilli_auth_accounts WHERE user_id=$1', [AFILLI_BOT_ID]);
  assert.equal(botLogin.rowCount, 0, 'The bot has no login credential'); checks += 2;

  syntheticRoomId = randomUUID();
  await pool.query(`INSERT INTO community_chat_rooms(id,owner_id,title,description,is_system)
    VALUES($1,$2,'Synthetic Afilli Bot test room','Private integration-test fixture',false)`,
  [syntheticRoomId, ids.owner]);
  const syntheticSourceId = randomUUID();
  const syntheticSourceBody = 'Afilli Bot, kısa bir kitap fikri ver.';
  await pool.query(`INSERT INTO community_chat_messages(id,room_id,sender_id,client_id,payload_hash,body,type)
    VALUES($1,$2,$3,$4,$5,$6,'text')`, [
    syntheticSourceId, syntheticRoomId, ids.owner, randomUUID(),
    createHash('sha256').update(syntheticSourceBody).digest('hex'), syntheticSourceBody,
  ]);
  assert.equal(await maybeReplyToAfilliBotMention(syntheticSourceId, ids.owner, syntheticRoomId, syntheticSourceBody,
    async () => ({ promptTokens: 0, completionTokens: 0 })), null,
    'The production wrapper rejects any room other than the shared public room');
  let syntheticNotifies = 0;
  const roomModel = async (messages, onChunk) => {
    assert.ok(messages.some(message => message.content.includes(syntheticSourceBody)));
    assert.ok(!messages.some(message => message.content.includes('Other account private phrase')));
    onChunk('Synthetic room reply.');
    return { promptTokens: 6, completionTokens: 3 };
  };
  const roomReplyId = await processAfilliBotMention(syntheticSourceId, ids.owner, syntheticRoomId, syntheticSourceBody,
    roomModel, async () => { syntheticNotifies++; });
  assert.ok(roomReplyId);
  assert.equal(await processAfilliBotMention(syntheticSourceId, ids.owner, syntheticRoomId, syntheticSourceBody,
    roomModel, async () => { syntheticNotifies++; }), null, 'A repeated public-room request creates no second reply');
  const roomReplies = await pool.query(`SELECT id,body FROM community_chat_messages
    WHERE room_id=$1 AND sender_id=$2 AND reply_to_id=$3`, [syntheticRoomId, AFILLI_BOT_ID, syntheticSourceId]);
  assert.equal(roomReplies.rowCount, 1);
  assert.equal(roomReplies.rows[0].body, 'Synthetic room reply.');
  assert.equal(syntheticNotifies, 1, 'Only one synthetic-room sync event is emitted');
  const failingSourceId = randomUUID();
  await pool.query(`INSERT INTO community_chat_messages(id,room_id,sender_id,client_id,payload_hash,body,type)
    VALUES($1,$2,$3,$4,$5,$6,'text')`, [
    failingSourceId, syntheticRoomId, ids.owner, randomUUID(),
    createHash('sha256').update('Afilli Bot fail test').digest('hex'), 'Afilli Bot fail test',
  ]);
  assert.equal(await processAfilliBotMention(failingSourceId, ids.owner, syntheticRoomId, 'Afilli Bot fail test',
    async () => { throw Object.assign(new Error('Synthetic group provider error'), { status: 503 }); },
    async () => { syntheticNotifies++; }), null);
  assert.equal(await processAfilliBotMention(failingSourceId, ids.owner, syntheticRoomId, 'Afilli Bot fail test',
    roomModel, async () => { syntheticNotifies++; }), null, 'The fallback also prevents duplicate replies');
  const fallback = await pool.query(`SELECT m.body,r.status,r.error_code FROM community_chat_messages m
    JOIN ai_bot_requests r ON r.response_message_id=m.id WHERE m.room_id=$1 AND m.reply_to_id=$2`,
  [syntheticRoomId, failingSourceId]);
  assert.equal(fallback.rowCount, 1);
  assert.match(fallback.rows[0].body, /şu anda yanıt veremiyor/i);
  assert.equal(fallback.rows[0].status, 'completed');
  assert.equal(fallback.rows[0].error_code, 'provider_503');
  assert.equal(syntheticNotifies, 2, 'A failed group request emits one synthetic-room sync event');
  checks += 12;

  let modelCalls = 0;
  const model = async (messages, onChunk) => {
    modelCalls++;
    assert.ok(messages.some(message => message.role === 'user' && message.content === 'Synthetic question one'));
    onChunk('Synthetic answer one.');
    return { promptTokens: 4, completionTokens: 3 };
  };
  const firstId = randomUUID();
  const first = await generate(ids.owner, firstId, 'Synthetic question one', model);
  assert.deepEqual(first.map(event => event.content).filter(Boolean), ['Synthetic answer one.']);
  assert.equal(first.at(-1)?.done, true);
  const replay = await generate(ids.owner, firstId, 'Synthetic question one', model);
  assert.equal(modelCalls, 1, 'A completed request replay does not call the model twice');
  assert.deepEqual(replay.map(event => event.content).filter(Boolean), ['Synthetic answer one.']);
  checks += 4;

  const failedId = randomUUID();
  const failed = await generate(ids.owner, failedId, 'Synthetic retry question', async () => {
    modelCalls++;
    throw Object.assign(new Error('Synthetic provider unavailable'), { status: 503 });
  });
  assert.equal(failed.find(event => event.error)?.error?.code, 'AI_UNAVAILABLE');
  const retried = await generate(ids.owner, failedId, 'Synthetic retry question', async (messages, onChunk) => {
    modelCalls++;
    onChunk('Recovered synthetic answer.');
    return { promptTokens: 5, completionTokens: 4 };
  });
  assert.equal(retried.find(event => event.content)?.content, 'Recovered synthetic answer.');
  const failedStatus = await pool.query(`SELECT status,error_code FROM ai_bot_requests WHERE owner_id=$1 AND client_id=$2`,
    [ids.owner, failedId]);
  assert.equal(failedStatus.rows[0]?.status, 'completed');
  assert.equal(failedStatus.rows[0]?.error_code, null);
  checks += 4;

  const otherId = randomUUID();
  const otherResponse = await generate(ids.other, otherId, 'Other account private phrase', async (messages, onChunk) => {
    onChunk('Other synthetic answer.');
    return { promptTokens: 3, completionTokens: 2 };
  });
  assert.equal(otherResponse.find(event => event.content)?.content, 'Other synthetic answer.');
  const isolatedRealModel = (messages, onChunk, signal) => {
    assert.ok(!JSON.stringify(messages).includes('Other account private phrase'), 'The real provider receives no other account text');
    return completeAfilliBotModel(messages, onChunk, signal);
  };
  const realModelResponse = await generate(
    ids.owner,
    randomUUID(),
    "Kısa test: deniz feneri sözünü içeren, yalnızca tek cümlelik hayalî bir kitap önerisi yaz.",
    isolatedRealModel,
  );
  const realAnswer = realModelResponse.map(event => event.content ?? '').join('');
  assert.ok(realAnswer.length > 8, 'The configured Replit OpenAI integration returned real streamed text');
  assert.equal(realModelResponse.at(-1)?.done, true);
  const ownerHistory = await api('/ai-bot/messages', 'owner');
  const otherHistory = await api('/ai-bot/messages', 'other');
  assert.ok(ownerHistory.items.some(item => item.content === 'Synthetic question one'));
  assert.ok(!ownerHistory.items.some(item => item.content === 'Other account private phrase'));
  assert.ok(otherHistory.items.some(item => item.content === 'Other account private phrase'));
  assert.ok(!otherHistory.items.some(item => item.content === 'Synthetic question one'));
  const ownerRows = await pool.query('SELECT count(*)::int AS count FROM ai_bot_private_messages WHERE owner_id=$1', [ids.owner]);
  const otherRows = await pool.query('SELECT count(*)::int AS count FROM ai_bot_private_messages WHERE owner_id=$1', [ids.other]);
  assert.equal(ownerRows.rows[0].count, 6);
  assert.equal(otherRows.rows[0].count, 2);
  checks += 10;

  await api('/ai-bot/messages', 'owner', 'DELETE', undefined, 204);
  assert.equal((await api('/ai-bot/messages', 'owner')).items.length, 0);
  assert.equal((await api('/ai-bot/messages', 'other')).items.length, 2, 'Deleting one account history preserves the other account');
  checks += 3;

  console.log(`PASS: ${checks} synthetic auth, authorization, identity, privacy, streaming, retry, idempotency, and isolated group-room checks. One short real-model call used only synthetic text; no public-room messages or real-user notifications were created.`);
} finally {
  const userIds = Object.values(ids);
  if (syntheticRoomId) await pool.query('DELETE FROM community_chat_rooms WHERE id=$1', [syntheticRoomId]);
  await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [userIds]);
  await pool.query('DELETE FROM afilli_auth_codes WHERE user_id=ANY($1::text[])', [userIds]);
  await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [userIds]);
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [userIds]);
  await pool.end();
}
