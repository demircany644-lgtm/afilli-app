import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1'
  || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Okey timeout worker tests only run in the Replit development environment.');
}

const testDatabaseUrl = process.env.VISUAL_STORY_TEST_DATABASE_URL;
if (!testDatabaseUrl) {
  throw new Error('Set VISUAL_STORY_TEST_DATABASE_URL to a dedicated PostgreSQL test database.');
}
if (process.env.DATABASE_URL) {
  const databaseTarget = (value) => {
    const url = new URL(value);
    return `${url.protocol}//${url.hostname}:${url.port || '5432'}${url.pathname}`;
  };
  if (databaseTarget(testDatabaseUrl) === databaseTarget(process.env.DATABASE_URL)) {
    throw new Error('The Okey timeout worker test database must be separate from DATABASE_URL.');
  }
}

process.env.DATABASE_URL = testDatabaseUrl;
const { pool } = await import('@workspace/db');
const { createOkeyRound } = await import('../src/lib/okey-game.ts');

const marker = randomUUID().replaceAll('-', '');
const gameId = randomUUID();
const userIds = [0, 1, 2, 3].map((seat) => `okey_timeout_${marker}_${seat}`);
let child;
let childOutput = '';

async function findAvailablePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (!address || typeof address === 'string') throw new Error('Could not reserve the isolated API test port.');
  return address.port;
}

function spawnApi(port) {
  const serverPath = fileURLToPath(new URL('../dist/index.mjs', import.meta.url));
  const env = {
    ...process.env,
    DATABASE_URL: testDatabaseUrl,
    VISUAL_STORY_TEST_DATABASE_URL: testDatabaseUrl,
    NODE_ENV: 'development',
    PORT: String(port),
    BASE_PATH: '/',
  };
  delete env.VISUAL_STORY_TEST_DISABLE_BACKGROUND_WORKERS;
  child = spawn(process.execPath, ['--enable-source-maps', serverPath], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => { childOutput += chunk; });
  }
  return child;
}

async function stopApi() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
  assert.equal(child.kill('SIGTERM'), true, `The isolated Okey worker did not accept SIGTERM.\n${childOutput}`);
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill('SIGKILL');
  }, 5000);
  const result = await closed;
  clearTimeout(timeout);
  assert.equal(timedOut, false, `The isolated Okey worker required forced termination.\n${childOutput}`);
  assert.deepEqual(result, { code: 0, signal: null }, `The isolated Okey worker did not stop cleanly.\n${childOutput}`);
}

try {
  const tables = await pool.query(`SELECT to_regclass(current_schema() || '.okey_games') AS games,
      to_regclass(current_schema() || '.okey_game_players') AS players`);
  assert.deepEqual(tables.rows[0], { games: 'okey_games', players: 'okey_game_players' },
    'The dedicated test database must already contain the Okey schema.');

  const existingGames = await pool.query(`SELECT count(*)::int AS count
    FROM okey_games WHERE status='playing'`);
  assert.equal(existingGames.rows[0].count, 0,
    'The isolated test database must have no unrelated active Okey games; existing rows are preserved.');

  const otherUsers = userIds.map((_, seat) => `TimeoutPlayer${seat}_${marker.slice(0, 6)}`);
  await pool.query(`INSERT INTO community_users(id,nickname)
    VALUES($1,$5),($2,$6),($3,$7),($4,$8)`, [...userIds, ...otherUsers]);
  const state = createOkeyRound([0, 1, 2, 3]);
  const timedOutSeat = state.turnSeat;
  assert.notEqual(timedOutSeat, null);
  state.turnDeadlineAt = new Date(Date.now() - 5000).toISOString();
  await pool.query(`INSERT INTO okey_games
    (id,mode,visibility,status,owner_id,invite_token_hash,state,version,expires_at)
    VALUES($1,'single','invite','playing',$2,$3,$4::jsonb,0,now()+interval '1 hour')`,
  [gameId, userIds[0], `synthetic-okey-timeout-${marker}`, JSON.stringify(state)]);
  await pool.query(`INSERT INTO okey_game_players(game_id,seat,user_id)
    VALUES($1,0,$2),($1,1,$3),($1,2,$4),($1,3,$5)`,
  [gameId, ...userIds]);

  const port = await findAvailablePort();
  spawnApi(port);
  const apiBase = `http://127.0.0.1:${port}/api`;
  let ready = false;
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(`${apiBase}/auth/session`);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.equal(ready, true, `The isolated API did not start its background workers.\n${childOutput}`);

  const deadline = Date.now() + 20_000;
  let result;
  while (Date.now() < deadline) {
    result = (await pool.query(`SELECT status,version,state
      FROM okey_games WHERE id=$1`, [gameId])).rows[0];
    if (result?.version > 0) break;
    if (child.exitCode !== null) {
      throw new Error(`The isolated API exited before auto-playing the expired turn.\n${childOutput}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(result?.version > 0,
    `The server did not auto-play the expired turn without a player action.\n${childOutput}`);
  const nextState = typeof result.state === 'string' ? JSON.parse(result.state) : result.state;
  assert.equal(nextState.hands[String(timedOutSeat)].length, 14,
    'The timed-out player must automatically discard one tile.');
  assert.ok(nextState.turnSeat === null || nextState.turnSeat !== timedOutSeat,
    'The table must advance to the next turn or finish the round.');
  assert.ok(nextState.turnDeadlineAt === null || Date.parse(nextState.turnDeadlineAt) > Date.now(),
    'A continuing round must give its next player a fresh turn deadline.');
  assert.match(childOutput, /Expired Okey turns were auto-played/,
    'The background worker must report processing the expired turn.');

  await stopApi();
  child = null;
  console.log('PASS the API background worker auto-plays an expired Okey turn without a player request.');
} finally {
  if (child) await stopApi().catch(() => undefined);
  await pool.query('DELETE FROM okey_player_scores WHERE user_id=ANY($1::text[])', [userIds]);
  await pool.query('DELETE FROM okey_game_players WHERE game_id=$1', [gameId]);
  await pool.query('DELETE FROM okey_games WHERE id=$1', [gameId]);
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [userIds]);
  const remaining = (await pool.query(`SELECT
      (SELECT count(*)::int FROM community_users WHERE id=ANY($1::text[])) AS users,
      (SELECT count(*)::int FROM okey_games WHERE id=$2) AS games,
      (SELECT count(*)::int FROM okey_game_players WHERE game_id=$2) AS players,
      (SELECT count(*)::int FROM okey_player_scores WHERE user_id=ANY($1::text[])) AS scores`,
  [userIds, gameId])).rows[0];
  assert.deepEqual(remaining, { users: 0, games: 0, players: 0, scores: 0 },
    'The isolated test database must contain no Okey timeout fixtures after cleanup.');
  await pool.end();
}
