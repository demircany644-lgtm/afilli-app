import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { AFILLI_BOT_ID } from '../src/lib/afilli-bot-identity.ts';
import { processAfilliBotMention } from '../src/lib/ai-bot-public-chat.ts';
import { assertDevelopmentDatabaseTarget } from '../tools/development-db-guard.ts';

assertDevelopmentDatabaseTarget('Synthetic public Afilli Bot quota checks');
const tag = randomUUID().replaceAll('-', '');
const ownerId = `af_bot_quota_${tag}`;
const email = `bot-quota-${tag}@example.com`;
const password = `Synthetic-${randomUUID()}`;
const roomId = randomUUID();
const sourceIds = [];
const base = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;
let token;
let checks = 0;
const quotaNotice = 'Üzgünüm, bugünlük kelime kullanma hakkım bitti. Yarın yeniden sohbet edebiliriz. ❤️';

async function api(path, expected = 200) {
  const response = await fetch(base + path, {
    headers: { Authorization: `Bearer ${token}`, 'X-Afilli-Client': 'native' },
  });
  const body = await response.json();
  assert.equal(response.status, expected, `${path}: ${JSON.stringify(body)}`);
  checks++;
  return body;
}

async function sourceMessage(index) {
  const clientId = randomUUID();
  const body = `@AfilliBot synthetic quota test ${index} ${tag}`;
  const payloadHash = createHash('sha256').update(JSON.stringify([roomId, body, null, null, null, null])).digest('hex');
  const result = await pool.query(`INSERT INTO community_chat_messages(
      room_id,sender_id,client_id,payload_hash,body)
    VALUES($1,$2,$3,$4,$5) RETURNING id`,
  [roomId, ownerId, clientId, payloadHash, body]);
  sourceIds.push(result.rows[0].id);
  return result.rows[0].id;
}

const generatedWords = ({ maxWords }) => ({
  text: Array.from({ length: maxWords }, (_, index) => `kelime${index}`).join(' '),
  promptTokens: 0,
  completionTokens: 0,
});

try {
  const passwordHash = await hashPassword(password);
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [ownerId, `Quota ${tag.slice(0, 6)}`]);
  await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified,role)
    VALUES($1,$2,$3,true,'user')`, [ownerId, email, passwordHash]);
  await pool.query(`INSERT INTO community_chat_rooms(id,owner_id,title,expires_at)
    VALUES($1,$2,$3,clock_timestamp()+interval '1 day')`, [roomId, ownerId, `Quota ${tag.slice(0, 6)}`]);
  assert.equal((await pool.query('SELECT id FROM ai_bot_settings WHERE id=true')).rowCount, 1,
    'The shared bot configuration must exist before a synthetic reply can run.');
  const login = await (async () => {
    const response = await fetch(base + '/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Afilli-Client': 'native' },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(response.status, 200);
    checks++;
    return response.json();
  })();
  assert.ok(typeof login.token === 'string' && login.token.length > 20,
    `Synthetic account login did not return a bearer token. Response fields: ${Object.keys(login).join(',')}`);
  token = login.token;

  const first = await sourceMessage(1);
  let firstGeneratorCalls = 0;
  await processAfilliBotMention(ownerId, first, roomId, async (input) => {
    firstGeneratorCalls++;
    return generatedWords(input);
  }, { recordDiagnostics: false });
  assert.equal(firstGeneratorCalls, 1);
  const duplicateGeneratorCalls = await processAfilliBotMention(ownerId, first, roomId, async () => {
    firstGeneratorCalls++;
    return generatedWords({ maxWords: 100 });
  }, { recordDiagnostics: false });
  assert.equal(duplicateGeneratorCalls, undefined);
  assert.equal(firstGeneratorCalls, 1, 'A duplicate source message must not spend quota or call the model twice.');
  checks += 2;

  for (let index = 2; index <= 5; index++) {
    const id = await sourceMessage(index);
    await processAfilliBotMention(ownerId, id, roomId, generatedWords, { recordDiagnostics: false });
  }
  let quota = await api('/ai-bot/quota');
  assert.deepEqual(
    { dailyLimit: quota.dailyLimit, usedWords: quota.usedWords, reservedWords: quota.reservedWords, remainingWords: quota.remainingWords },
    { dailyLimit: 500, usedWords: 500, reservedWords: 0, remainingWords: 0 },
  );
  assert.ok(Number.isFinite(Date.parse(quota.resetAt)), 'Quota response includes a valid next Istanbul reset time.');
  checks += 2;

  const exhaustedSource = await sourceMessage(6);
  let exhaustedGeneratorCalls = 0;
  await processAfilliBotMention(ownerId, exhaustedSource, roomId, async () => {
    exhaustedGeneratorCalls++;
    return generatedWords({ maxWords: 100 });
  }, { recordDiagnostics: false });
  assert.equal(exhaustedGeneratorCalls, 0, 'The model is not called after the daily word quota is exhausted.');
  const secondExhaustedSource = await sourceMessage(7);
  await processAfilliBotMention(ownerId, secondExhaustedSource, roomId, generatedWords, { recordDiagnostics: false });
  assert.equal((await pool.query(`SELECT count(*)::int AS count FROM community_chat_messages
    WHERE room_id=$1 AND sender_id=$2 AND body=$3`, [roomId, AFILLI_BOT_ID, quotaNotice])).rows[0].count, 1,
  'The exact exhaustion notice is published once per Istanbul calendar day.');
  assert.equal((await pool.query(`SELECT count(*)::int AS count FROM ai_bot_requests
    WHERE owner_id=$1 AND error_code='quota_exhausted' AND response_message_id IS NOT NULL`, [ownerId])).rows[0].count, 2,
  'Later exhausted mentions reuse the original notice instead of publishing duplicates.');
  checks += 3;

  const concurrentOwner = `${ownerId}_race`;
  const concurrentEmail = `bot-quota-race-${tag}@example.com`;
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [concurrentOwner, `Race ${tag.slice(0, 6)}`]);
  await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified,role)
    VALUES($1,$2,$3,true,'user')`, [concurrentOwner, concurrentEmail, passwordHash]);
  const concurrentSources = await Promise.all(Array.from({ length: 10 }, (_, index) => (async () => {
    const clientId = randomUUID(), body = `@AfilliBot concurrent quota ${index} ${tag}`;
    const payloadHash = createHash('sha256').update(JSON.stringify([roomId, body, null, null, null, null])).digest('hex');
    const result = await pool.query(`INSERT INTO community_chat_messages(
        room_id,sender_id,client_id,payload_hash,body)
      VALUES($1,$2,$3,$4,$5) RETURNING id`, [roomId, concurrentOwner, clientId, payloadHash, body]);
    sourceIds.push(result.rows[0].id);
    return result.rows[0].id;
  })()));
  let generatedCount = 0;
  let releaseGenerator;
  let signalReady;
  const ready = new Promise(resolve => { signalReady = resolve; });
  const wait = new Promise(resolve => { releaseGenerator = resolve; });
  const concurrentGenerator = async (input) => {
    generatedCount++;
    if (generatedCount === 5) signalReady();
    await wait;
    return generatedWords(input);
  };
  const requests = concurrentSources.map(id =>
    processAfilliBotMention(concurrentOwner, id, roomId, concurrentGenerator, { recordDiagnostics: false }));
  await Promise.race([
    ready,
    new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('Quota reservation race did not start five model requests.')), 10_000);
      timer.unref?.();
    }),
  ]);
  releaseGenerator();
  await Promise.all(requests);
  assert.equal(generatedCount, 5, 'Concurrent reservations never permit more than 500 generated words.');
  const raceUsage = (await pool.query(`SELECT used_words FROM ai_bot_daily_word_usage
    WHERE owner_id=$1 AND usage_date=to_char(clock_timestamp() AT TIME ZONE 'Europe/Istanbul','YYYY-MM-DD')::date`,
  [concurrentOwner])).rows[0];
  assert.equal(raceUsage.used_words, 500);
  checks += 2;

  await pool.query(`UPDATE ai_bot_daily_word_usage SET usage_date=
    (to_char(clock_timestamp() AT TIME ZONE 'Europe/Istanbul' - interval '1 day','YYYY-MM-DD'))::date
    WHERE owner_id=$1`, [ownerId]);
  quota = await api('/ai-bot/quota');
  assert.equal(quota.usedWords, 0, 'A previous Istanbul calendar day does not consume today’s allowance.');
  assert.equal(quota.remainingWords, 500);
  checks += 2;
  console.log(`PASS ${checks} synthetic bot quota checks: 500-word cap, cross-request idempotency, concurrent reservations, exact one-time exhaustion notice, and Istanbul-day reset.`);
} finally {
  await pool.query('DELETE FROM community_chat_messages WHERE room_id=$1', [roomId]);
  await pool.query('DELETE FROM ai_bot_requests WHERE owner_id=$1 OR owner_id=$2', [ownerId, `${ownerId}_race`]);
  await pool.query('DELETE FROM ai_bot_daily_word_usage WHERE owner_id=$1 OR owner_id=$2', [ownerId, `${ownerId}_race`]);
  await pool.query('DELETE FROM community_chat_rooms WHERE id=$1', [roomId]);
  await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=$1 OR user_id=$2', [ownerId, `${ownerId}_race`]);
  await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=$1 OR user_id=$2', [ownerId, `${ownerId}_race`]);
  await pool.query('DELETE FROM community_users WHERE id=$1 OR id=$2', [ownerId, `${ownerId}_race`]);
  await pool.end();
}
