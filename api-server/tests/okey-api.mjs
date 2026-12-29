import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1') {
  throw new Error('Synthetic Okey tests are development-only.');
}
if (!process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Synthetic Okey API tests require the Replit development database.');
}

const base = process.env.AFFILLI_TEST_API_BASE
  || (process.env.REPLIT_DEV_DOMAIN ? `https://${process.env.REPLIT_DEV_DOMAIN}/api` : null);
if (!base) throw new Error('Set AFFILLI_TEST_API_BASE or run inside the Replit development environment.');
const baseUrl = new URL(base);
if (!['localhost', '127.0.0.1', '::1'].includes(baseUrl.hostname) && !baseUrl.hostname.endsWith('.replit.dev')) {
  throw new Error('Okey synthetic tests only allow a local or Replit development API host.');
}

const tag = randomUUID().replaceAll('-', '');
const userIds = Array.from({ length: 6 }, (_, index) => `af_okey_${tag}_${index}`);
const emails = userIds.map((_, index) => `okey-${tag}-${index}@example.com`);
const password = `Okey-Synthetic-${randomUUID()}-7f`;
const sockets = [];
const restartProcesses = [];
let checks = 0;
let cleanupSchemaReady = false;

async function apiAt(endpoint, path, token, method = 'GET', body, expected = 200) {
  const response = await fetch(`${endpoint}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  assert.equal(response.status, expected, `${method} ${path}: ${text}`);
  checks += 1;
  return text ? JSON.parse(text) : null;
}

async function api(path, token, method = 'GET', body, expected = 200) {
  return apiAt(base, path, token, method, body, expected);
}

async function raceApi(path, token, body) {
  return raceApiAt(base, path, token, body);
}

async function raceApiAt(endpoint, path, token, body) {
  const response = await fetch(`${endpoint}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  assert.ok([200, 409].includes(response.status), `POST ${path}: ${text}`);
  checks += 1;
  return { status: response.status, body: JSON.parse(text) };
}

function connect(token, endpoint = base, cookieOnly = false) {
  return new Promise((resolve, reject) => {
    const socket = io(new URL(endpoint).origin, {
      path: '/api/okey-socket.io',
      auth: cookieOnly ? {} : { token },
      ...(cookieOnly ? { extraHeaders: { Cookie: `afilli_session=${encodeURIComponent(token)}` } } : {}),
      transports: ['websocket'],
      reconnection: false,
      timeout: 7000,
    });
    sockets.push(socket);
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Okey socket connection timed out.'));
    }, 8000);
    socket.once('connect', () => { clearTimeout(timer); resolve(socket); });
    socket.once('connect_error', (error) => { clearTimeout(timer); reject(error); });
  });
}

function startOkeyRestartServer() {
  const child = fork(fileURLToPath(new URL('./helpers/okey-restart-server.mjs', import.meta.url)), [], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    execArgv: ['--import', 'tsx'],
    env: { ...process.env, NODE_ENV: 'development' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let output = '';
  child.stdout.on('data', (data) => { output = `${output}${data}`.slice(-8000); });
  child.stderr.on('data', (data) => { output = `${output}${data}`.slice(-8000); });
  const exit = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  const ready = new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, endpoint) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off('message', onMessage);
      if (error) reject(error);
      else resolve(endpoint);
    };
    const onMessage = (message) => {
      if (message?.type === 'ready' && Number.isInteger(message.port)) {
        finish(null, `http://127.0.0.1:${message.port}/api`);
      } else if (message?.type === 'startup-error') {
        finish(new Error(`Isolated Okey API failed to start: ${message.message}\n${output}`));
      }
    };
    const timer = setTimeout(() => {
      finish(new Error(`Isolated Okey API did not start in time.\n${output}`));
    }, 15_000);
    child.on('message', onMessage);
    child.once('error', (error) => finish(error));
    exit.then(({ code, signal }) => {
      finish(new Error(`Isolated Okey API exited before readiness (${code}/${signal}).\n${output}`));
    });
  });
  return { child, ready, exit, output: () => output };
}

async function stopOkeyRestartServer(server) {
  if (server.child.exitCode !== null || server.child.signalCode !== null) return server.exit;
  if (server.child.connected) server.child.send({ type: 'shutdown' });
  const forceKill = setTimeout(() => server.child.kill('SIGKILL'), 8_000);
  const result = await server.exit;
  clearTimeout(forceKill);
  assert.equal(result.signal, null, `Isolated Okey API was killed unexpectedly.\n${server.output()}`);
  assert.equal(result.code, 0, `Isolated Okey API did not shut down cleanly.\n${server.output()}`);
  return result;
}

function socketAck(socket, event, payload) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${event} acknowledgement timed out.`)), 7000);
    socket.emit(event, payload, (result) => {
      clearTimeout(timer);
      resolve(result);
    });
  });
}

function waitForEvent(socket, eventName, predicate = () => true, timeoutMs = 7000) {
  const callSite = new Error().stack?.split('\n').slice(2, 6).join('\n') ?? 'call site unavailable';
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, onEvent);
      reject(new Error(`Did not receive ${eventName}.\nListener created at:\n${callSite}`));
    }, timeoutMs);
    const onEvent = (event) => {
      if (!predicate(event)) return;
      clearTimeout(timer);
      socket.off(eventName, onEvent);
      resolve(event);
    };
    socket.on(eventName, onEvent);
  });
}

async function assertNoEvent(socket, eventName, message, timeoutMs = 300) {
  const received = await new Promise((resolve) => {
    const onEvent = () => {
      clearTimeout(timer);
      socket.off(eventName, onEvent);
      resolve(true);
    };
    const timer = setTimeout(() => {
      socket.off(eventName, onEvent);
      resolve(false);
    }, timeoutMs);
    socket.once(eventName, onEvent);
  });
  assert.equal(received, false, message);
  checks += 1;
}

async function waitForOnlinePresence(token, userId, expected) {
  let lastResponse;
  for (let attempt = 0; attempt < 25; attempt += 1) {
    lastResponse = await api('/okey/online-players', token);
    const isOnline = lastResponse.items.some((player) => player.userId === userId);
    if (isOnline === expected) return lastResponse;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`Okey online presence for ${userId} did not become ${expected ? 'active' : 'inactive'}.`);
}

async function prepareWinningHand(tableId, winnerToken, winnerSeat, endpoint = base) {
  const game = await pool.query('SELECT state FROM okey_games WHERE id=$1', [tableId]);
  assert.ok(game.rows[0]?.state, 'a started game has a server-owned round state');
  const state = typeof game.rows[0].state === 'string' ? JSON.parse(game.rows[0].state) : game.rows[0].state;
  const tile = (color, number) => ({ id: randomUUID(), color, number, isFalseJoker: false });
  const winningTiles = [
    tile('red', 1), tile('red', 2), tile('red', 3),
    tile('blue', 5), tile('black', 5), tile('red', 5),
    tile('blue', 7), tile('blue', 8), tile('blue', 9), tile('blue', 10),
    tile('black', 1), tile('black', 2), tile('black', 3), tile('black', 4),
  ];
  const discardTile = tile('yellow', 12);
  state.phase = 'discard';
  state.turnSeat = winnerSeat;
  state.turnDeadlineAt = new Date(Date.now() + 5 * 60_000).toISOString();
  state.winnerSeat = null;
  state.drawReason = null;
  state.okeyFace = { color: 'yellow', number: 13 };
  state.indicator = { id: randomUUID(), color: 'yellow', number: 12, isFalseJoker: false };
  state.discards = [];
  state.hands[String(winnerSeat)] = [...winningTiles, discardTile];
  const changed = await pool.query(`UPDATE okey_games SET state=$2::jsonb,status='playing',
      winner_user_id=NULL,finished_at=NULL,version=version+1,updated_at=now()
    WHERE id=$1 RETURNING version`, [tableId, JSON.stringify(state)]);
  const before = await apiAt(endpoint, `/okey/tables/${tableId}`, winnerToken);
  assert.equal(before.phase, 'discard');
  assert.equal(before.myHand.length, 15);
  assert.equal(before.version, changed.rows[0].version);
  return {
    before,
    finishIntent: {
      expectedVersion: before.version,
      tileId: discardTile.id,
    },
  };
}

async function forceWinningHand(tableId, winnerToken, winnerSeat, endpoint = base) {
  const { finishIntent } = await prepareWinningHand(tableId, winnerToken, winnerSeat, endpoint);
  const result = await apiAt(endpoint, `/okey/tables/${tableId}/discard`, winnerToken, 'POST', finishIntent);
  assert.equal(result.status, 'finished');
  assert.equal(result.winnerUserId, result.players.find((player) => player.seat === winnerSeat).userId);
  assert.equal(result.phase, 'finished');
  result.finishIntent = finishIntent;
  checks += 4;
  return result;
}

async function raceWinningFinish(endpointA, endpointB, tokens, mode, winnerSeat) {
  const tableId = await createFilledInviteTable(endpointA, tokens, mode);
  const state = await apiAt(endpointA, `/okey/tables/${tableId}`, tokens[0]);
  const winnerId = state.players.find((player) => player.seat === winnerSeat).userId;
  const winnerToken = tokens[userIds.indexOf(winnerId)];
  const scoresBefore = await Promise.all(tokens.slice(0, 4).map((token) =>
    apiAt(endpointA, '/okey/scores', token)));
  const { before, finishIntent } = await prepareWinningHand(tableId, winnerToken, winnerSeat, endpointA);
  const competingView = await apiAt(endpointB, `/okey/tables/${tableId}`, winnerToken);
  assert.equal(competingView.status, 'playing');
  assert.equal(competingView.version, before.version);
  assert.deepEqual(competingView.myHand, before.myHand,
    'both API processes must read the same persisted winning hand before racing');

  const finishes = await Promise.all([
    raceApiAt(endpointA, `/okey/tables/${tableId}/discard`, winnerToken, finishIntent),
    raceApiAt(endpointB, `/okey/tables/${tableId}/discard`, winnerToken, finishIntent),
  ]);
  assert.deepEqual(finishes.map((result) => result.status).sort((a, b) => a - b), [200, 409],
    `only one same-version ${mode} finish can succeed across separate API processes`);
  const winningFinish = finishes.find((result) => result.status === 200);
  assert.equal(winningFinish.body.status, 'finished');
  assert.equal(winningFinish.body.phase, 'finished');
  assert.equal(winningFinish.body.winnerUserId, winnerId);
  assert.equal(winningFinish.body.version, before.version + 1);
  const scoresAfter = await Promise.all(tokens.slice(0, 4).map((token) =>
    apiAt(endpointB, '/okey/scores', token)));
  assertScoreAward(mode, winnerSeat, winningFinish.body.players, scoresBefore, scoresAfter);
  const finalViews = await Promise.all(tokens.slice(0, 4).map((token) =>
    apiAt(endpointA, `/okey/tables/${tableId}`, token)));
  assert.ok(finalViews.every((view) => view.status === 'finished' && view.winnerUserId === winnerId));
  assert.ok(finalViews.every((view) => JSON.stringify(view.scores) === JSON.stringify(finalViews[0].scores)),
    'all four players see the same single-settlement score table');
  const stateFromCompetingProcess = await apiAt(endpointB, `/okey/tables/${tableId}`, winnerToken);
  assert.equal(stateFromCompetingProcess.status, 'finished');
  assert.equal(stateFromCompetingProcess.version, before.version + 1);
  assert.deepEqual(stateFromCompetingProcess.scores, winningFinish.body.scores);
  checks += 10;
}

function finishedResultSnapshot(state) {
  return {
    id: state.id,
    mode: state.mode,
    status: state.status,
    phase: state.phase,
    version: state.version,
    players: state.players.map(({ userId, seat, team, tileCount, score }) =>
      ({ userId, seat, team, tileCount, score })),
    winnerUserId: state.winnerUserId,
    scores: state.scores,
  };
}

async function raceIndependentGameFinishes(endpointA, endpointB, tokens) {
  const [pairsTableId, singleTableId] = await Promise.all([
    createFilledInviteTable(endpointA, tokens, 'pairs'),
    createFilledInviteTable(endpointA, tokens, 'single'),
  ]);
  const pairWinnerSeat = 0;
  const singleWinnerSeat = 1;
  const [pairsState, singleState, scoresBefore] = await Promise.all([
    apiAt(endpointA, `/okey/tables/${pairsTableId}`, tokens[0]),
    apiAt(endpointA, `/okey/tables/${singleTableId}`, tokens[0]),
    Promise.all(tokens.slice(0, 4).map((token) => apiAt(endpointA, '/okey/scores', token))),
  ]);
  const pairWinnerId = pairsState.players.find((player) => player.seat === pairWinnerSeat)?.userId;
  const singleWinnerId = singleState.players.find((player) => player.seat === singleWinnerSeat)?.userId;
  assert.ok(pairWinnerId && singleWinnerId, 'each independent game must have its expected winner seated');
  const [pairsFinish, singleFinish] = await Promise.all([
    prepareWinningHand(pairsTableId, tokens[userIds.indexOf(pairWinnerId)], pairWinnerSeat, endpointA),
    prepareWinningHand(singleTableId, tokens[userIds.indexOf(singleWinnerId)], singleWinnerSeat, endpointA),
  ]);

  const finishes = await Promise.all([
    raceApiAt(endpointA, `/okey/tables/${pairsTableId}/discard`,
      tokens[userIds.indexOf(pairWinnerId)], pairsFinish.finishIntent),
    raceApiAt(endpointB, `/okey/tables/${singleTableId}/discard`,
      tokens[userIds.indexOf(singleWinnerId)], singleFinish.finishIntent),
  ]);
  assert.deepEqual(finishes.map((result) => result.status), [200, 200],
    'finishes on separate tables must both commit through separate API processes');
  assert.ok(finishes.every((result) => result.body.status === 'finished' && result.body.phase === 'finished'));
  assert.equal(finishes[0].body.winnerUserId, pairWinnerId);
  assert.equal(finishes[1].body.winnerUserId, singleWinnerId);

  const scoresAfter = await Promise.all(tokens.slice(0, 4).map((token) =>
    apiAt(endpointB, '/okey/scores', token)));
  const expectedBySeat = [
    { points: 100, wins: 1, losses: 1, teamWins: 1 },
    { points: 100, wins: 1, losses: 1, teamWins: 0 },
    { points: 100, wins: 1, losses: 1, teamWins: 1 },
    { points: 0, wins: 0, losses: 2, teamWins: 0 },
  ];
  for (let seat = 0; seat < 4; seat += 1) {
    const before = scoresBefore[seat].mine ?? { points: 0, wins: 0, losses: 0, teamWins: 0 };
    const after = scoresAfter[seat].mine;
    assert.ok(after, `seat ${seat} must retain its combined score row`);
    for (const field of ['points', 'wins', 'losses', 'teamWins']) {
      assert.equal(after[field] - before[field], expectedBySeat[seat][field],
        `seat ${seat} must receive both independent ${field} results`);
    }
  }

  const [pairsFinal, singleFinal] = await Promise.all([
    apiAt(endpointA, `/okey/tables/${pairsTableId}`, tokens[0]),
    apiAt(endpointB, `/okey/tables/${singleTableId}`, tokens[0]),
  ]);
  assert.equal(pairsFinal.status, 'finished');
  assert.equal(singleFinal.status, 'finished');
  assert.deepEqual(pairsFinal.scores, singleFinal.scores,
    'both completed tables must show the same combined persisted player totals');
  for (let seat = 0; seat < 4; seat += 1) {
    const userId = userIds[seat];
    const tableScore = pairsFinal.scores.find((score) => score.userId === userId);
    assert.ok(tableScore);
    assert.equal(tableScore.points, scoresAfter[seat].mine.points);
    assert.equal(tableScore.wins, scoresAfter[seat].mine.wins);
    assert.equal(tableScore.losses, scoresAfter[seat].mine.losses);
    assert.equal(tableScore.teamWins, scoresAfter[seat].mine.teamWins);
  }
  checks += 30;
  return {
    tableIds: [pairsTableId, singleTableId],
    playerScores: scoresAfter.map((score) => score.mine),
    finishedResults: [pairsFinal, singleFinal].map(finishedResultSnapshot),
  };
}

async function createFilledInviteTable(endpoint, tokens, mode) {
  const created = await apiAt(endpoint, '/okey/tables', tokens[0], 'POST', {
    mode,
    visibility: 'invite',
  }, 201);
  let state = created.state;
  for (const token of tokens.slice(1, 4)) {
    state = await apiAt(endpoint, `/okey/tables/${state.id}/join`, token, 'POST', {
      inviteToken: created.inviteToken,
    });
  }
  assert.equal(state.status, 'playing');
  assert.equal(state.players.length, 4);
  checks += 2;
  return state.id;
}

function assertScoreAward(mode, winnerSeat, players, before, after) {
  for (const player of players) {
    const index = userIds.indexOf(player.userId);
    assert.ok(index >= 0 && index < 4, 'finished score rows belong only to the four synthetic players');
    const prior = before[index].mine ?? { points: 0, wins: 0, losses: 0, teamWins: 0 };
    const current = after[index].mine;
    assert.ok(current, 'the finished round persists a score row for every player');
    const won = mode === 'pairs' ? player.seat % 2 === winnerSeat % 2 : player.seat === winnerSeat;
    assert.equal(current.points - prior.points, won ? 100 : 0);
    assert.equal(current.wins - prior.wins, won ? 1 : 0);
    assert.equal(current.losses - prior.losses, won ? 0 : 1);
    assert.equal(current.teamWins - prior.teamWins, won && mode === 'pairs' ? 1 : 0);
    assert.equal(player.score, current.points);
  }
}

try {
  const databaseIdentity = await pool.query('SELECT current_database() AS name');
  const databaseName = String(databaseIdentity.rows[0]?.name ?? '');
  if (!databaseName || /(^|[_-])prod(?:uction)?($|[_-])/i.test(databaseName)) {
    throw new Error('Synthetic Okey tests refuse a production or unidentified database.');
  }
  const schema = await pool.query(`SELECT to_regclass('public.okey_games') AS games,
      to_regclass('public.okey_game_players') AS players,
      to_regclass('public.okey_player_scores') AS scores,
      to_regclass('public.okey_live_connections') AS live_connections`);
  if (!schema.rows[0]?.games || !schema.rows[0]?.players || !schema.rows[0]?.scores || !schema.rows[0]?.live_connections) {
    throw new Error('Development Okey tables are missing; apply the additive development schema before running this test.');
  }
  cleanupSchemaReady = true;
  const passwordHash = await hashPassword(password);
  for (let index = 0; index < userIds.length; index += 1) {
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)',
      [userIds[index], `OkeyTest${index}${tag.slice(0, 5)}`]);
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified)
      VALUES($1,$2,$3,true)`, [userIds[index], emails[index], passwordHash]);
  }
  const tokens = [];
  for (const email of emails) tokens.push((await api('/auth/login', null, 'POST', { email, password })).token);
  const [ownerToken, inviteeToken, playerTokenA, playerTokenB, outsiderToken] = tokens;

  await api('/okey/tables', null, 'GET', undefined, 401);
  await api('/okey/online-players', null, 'GET', undefined, 401);
  const initialScores = await api('/okey/scores', ownerToken);
  assert.equal(initialScores.mine, null);
  checks += 1;

  const lobbyOwnerSocket = await connect(ownerToken);
  const lobbyDuplicateSocket = await connect(ownerToken);
  const lobbyGuestSocket = await connect(tokens[5], base, true);
  assert.equal((await socketAck(lobbyOwnerSocket, 'okey:lobby:join', {})).ok, true);
  assert.equal((await socketAck(lobbyDuplicateSocket, 'okey:lobby:join', {})).ok, true);
  assert.equal((await socketAck(lobbyGuestSocket, 'okey:lobby:join', {})).ok, true);
  const duplicateOnline = await api('/okey/online-players', ownerToken);
  assert.equal(duplicateOnline.items.filter((player) => player.userId === userIds[0]).length, 1,
    'multiple active sockets for one account must produce one online player');
  assert.equal(duplicateOnline.items.filter((player) => player.userId === userIds[5]).length, 1);
  assert.equal(duplicateOnline.items.find((player) => player.userId === userIds[0]).nickname,
    `OkeyTest0${tag.slice(0, 5)}`);
  checks += 4;
  lobbyOwnerSocket.disconnect();
  await waitForOnlinePresence(ownerToken, userIds[0], true);
  lobbyDuplicateSocket.disconnect();
  await waitForOnlinePresence(ownerToken, userIds[0], false);
  const lobbyReconnectSocket = await connect(ownerToken);
  assert.equal((await socketAck(lobbyReconnectSocket, 'okey:lobby:join', {})).ok, true);
  const restoredLobby = await waitForOnlinePresence(ownerToken, userIds[0], true);
  assert.equal(restoredLobby.items.filter((player) => player.userId === userIds[0]).length, 1,
    'a reconnected account is restored once in the live roster');
  checks += 2;

  const privateTable = await api('/okey/tables', ownerToken, 'POST', {
    mode: 'single', visibility: 'invite',
  }, 201);
  const privateId = privateTable.state.id;
  assert.ok(privateTable.inviteToken.length >= 32);
  assert.equal(privateTable.state.players.length, 1);
  assert.ok(!(await api('/okey/tables', inviteeToken)).items.some((item) => item.id === privateId));
  await api(`/okey/tables/${privateId}/join`, inviteeToken, 'POST', {}, 403);
  const joinedPrivate = await api(`/okey/tables/${privateId}/join`, inviteeToken, 'POST', {
    inviteToken: privateTable.inviteToken,
  });
  assert.equal(joinedPrivate.players.length, 2);
  assert.equal(joinedPrivate.visibility, 'invite');
  await api(`/okey/tables/${privateId}`, outsiderToken, 'GET', undefined, 404);
  checks += 4;

  const privateHostSocket = await connect(ownerToken);
  const privateInviteSocket = await connect(inviteeToken, base, true);
  const privateInviteDuplicateSocket = await connect(inviteeToken);
  assert.equal((await socketAck(privateHostSocket, 'okey:join', { gameId: privateId })).ok, true);
  const privatePlayerOnline = waitForEvent(privateHostSocket, 'okey:chat',
    (event) => event.kind === 'system' && event.userId === userIds[1] && event.text.includes('çevrimiçi oldu'));
  let privateOnlineNoticeCount = 0;
  const countPrivateOnlineNotice = (event) => {
    if (event.kind === 'system' && event.userId === userIds[1] && event.text.includes('çevrimiçi oldu')) {
      privateOnlineNoticeCount += 1;
    }
  };
  privateHostSocket.on('okey:chat', countPrivateOnlineNotice);
  const privateInviteAcks = await Promise.all([
    socketAck(privateInviteSocket, 'okey:join', { gameId: privateId }),
    socketAck(privateInviteDuplicateSocket, 'okey:join', { gameId: privateId }),
  ]);
  assert.ok(privateInviteAcks.every((result) => result.ok));
  assert.equal((await privatePlayerOnline).kind, 'system', 'a real offline-to-online transition is announced in table chat');
  await new Promise((resolve) => setTimeout(resolve, 100));
  privateHostSocket.off('okey:chat', countPrivateOnlineNotice);
  assert.equal(privateOnlineNoticeCount, 1, 'simultaneous account sockets announce one online transition');
  const privateChat = waitForEvent(privateHostSocket, 'okey:chat', (event) => event.text === `Private ${tag}`);
  assert.equal((await socketAck(privateInviteSocket, 'okey:chat:send', {
    gameId: privateId, text: `Private ${tag}`,
  })).ok, true);
  assert.equal((await privateChat).userId, userIds[1]);
  const privateCleared = waitForEvent(privateHostSocket, 'okey:chat:clear', (event) => event.gameId === privateId);
  const privatePlayerLeft = waitForEvent(privateHostSocket, 'okey:chat',
    (event) => event.kind === 'system' && event.userId === userIds[1] && event.text.includes('masadan ayrıldı'));
  await api(`/okey/tables/${privateId}/leave`, inviteeToken, 'POST');
  await privateCleared;
  assert.equal((await privatePlayerLeft).kind, 'system', 'table departures are also announced in table chat');
  assert.equal((await socketAck(privateInviteSocket, 'okey:chat:send', {
    gameId: privateId, text: 'should not arrive',
  })).ok, false);
  const canceled = await api(`/okey/tables/${privateId}/leave`, ownerToken, 'POST');
  assert.equal(canceled.status, 'cancelled');
  await api(`/okey/tables/${privateId}/join`, outsiderToken, 'POST', {
    inviteToken: privateTable.inviteToken,
  }, 409);
  checks += 5;

  const publicCreatedNotice = waitForEvent(lobbyReconnectSocket, 'okey:lobby:changed');
  const publicTable = await api('/okey/tables', tokens[5], 'POST', {
    mode: 'single', visibility: 'public',
  }, 201);
  await publicCreatedNotice;
  const publicId = publicTable.state.id;
  const preview = await api(`/okey/tables/${publicId}`, outsiderToken);
  assert.equal(preview.status, 'waiting');
  assert.deepEqual(preview.myHand, []);
  assert.ok(preview.players.every((player) => player.isCurrentUser === false));
  const publicSummary = (await api('/okey/tables', ownerToken)).items.find((item) => item.id === publicId);
  assert.equal(publicSummary.mode, 'single');
  assert.equal(publicSummary.playerCount, 1);
  assert.equal(publicSummary.players.length, 1);
  assert.deepEqual(
    { userId: publicSummary.players[0].userId, seat: publicSummary.players[0].seat, isOnline: publicSummary.players[0].isOnline },
    { userId: userIds[5], seat: 0, isOnline: true },
    'open table cards include the real seated player and live status',
  );
  assert.equal(publicSummary.players[0].nickname, `OkeyTest5${tag.slice(0, 5)}`);
  const pairedLobbyTable = await api('/okey/tables', ownerToken, 'POST', {
    mode: 'pairs', visibility: 'public',
  }, 201);
  const modeSeparatedTables = (await api('/okey/tables', ownerToken)).items;
  assert.ok(modeSeparatedTables.some((item) => item.id === publicId && item.mode === 'single'));
  assert.ok(modeSeparatedTables.some((item) => item.id === pairedLobbyTable.state.id && item.mode === 'pairs'));
  const publicJoin = await api(`/okey/tables/${publicId}/join`, outsiderToken, 'POST', {});
  assert.equal(publicJoin.players.find((player) => player.isCurrentUser).userId, userIds[4]);
  const publicHostSocket = await connect(tokens[5]);
  const publicJoinSocket = await connect(outsiderToken);
  assert.equal((await socketAck(publicHostSocket, 'okey:join', { gameId: publicId })).ok, true);
  assert.equal((await socketAck(publicJoinSocket, 'okey:join', { gameId: publicId })).ok, true);
  const playerLeftNotice = waitForEvent(publicHostSocket, 'okey:playerLeft',
    (event) => event.gameId === publicId && event.userId === userIds[4]);
  const lobbyAfterPlayerLeft = waitForEvent(lobbyReconnectSocket, 'okey:lobby:changed');
  await api(`/okey/tables/${publicId}/leave`, outsiderToken, 'POST');
  await playerLeftNotice;
  await lobbyAfterPlayerLeft;
  await waitForOnlinePresence(outsiderToken, userIds[4], false);
  assert.equal((await api(`/okey/tables/${publicId}`, ownerToken)).players.length, 1);
  const lobbyAfterCancel = waitForEvent(lobbyReconnectSocket, 'okey:lobby:changed');
  assert.equal((await api(`/okey/tables/${publicId}/leave`, tokens[5], 'POST')).status, 'cancelled');
  await lobbyAfterCancel;
  assert.equal((await api('/okey/tables', ownerToken)).items.some((item) => item.id === publicId), false);
  assert.equal((await api(`/okey/tables/${pairedLobbyTable.state.id}/leave`, ownerToken, 'POST')).status, 'cancelled');
  checks += 12;

  const concurrentJoins = await Promise.all([
    api('/okey/tables/quick-join', ownerToken, 'POST', { mode: 'pairs' }),
    api('/okey/tables/quick-join', inviteeToken, 'POST', { mode: 'pairs' }),
    api('/okey/tables/quick-join', playerTokenA, 'POST', { mode: 'pairs' }),
    api('/okey/tables/quick-join', playerTokenB, 'POST', { mode: 'pairs' }),
  ]);
  const pairId = concurrentJoins[0].state.id;
  assert.ok(concurrentJoins.every((item) => item.state.id === pairId), 'concurrent matchmaking should fill one table');
  assert.equal(concurrentJoins.filter((item) => item.created).length, 1);
  const pairStates = await Promise.all(tokens.slice(0, 4).map((token) => api(`/okey/tables/${pairId}`, token)));
  const pairState = pairStates[0];
  assert.equal(pairState.mode, 'pairs');
  assert.equal(pairState.status, 'playing');
  assert.equal(pairState.players.length, 4);
  assert.equal(pairState.players.reduce((sum, player) => sum + player.tileCount, 0), 57);
  for (let index = 0; index < 4; index += 1) {
    const own = pairStates[index].players.find((player) => player.isCurrentUser);
    assert.equal(pairStates[index].myHand.length, own.tileCount);
    assert.ok(pairStates[index].players.every((player) => !Object.hasOwn(player, 'hand')));
  }
  checks += 9;

  const socketsForGame = await Promise.all(tokens.slice(0, 4).map((token) => connect(token)));
  for (const socket of socketsForGame) {
    assert.equal((await socketAck(socket, 'okey:join', { gameId: pairId })).ok, true);
  }
  const secondSession = await connect(ownerToken);
  assert.equal((await socketAck(secondSession, 'okey:join', { gameId: pairId })).ok, true);
  const outsideSocket = await connect(outsiderToken);
  assert.equal((await socketAck(outsideSocket, 'okey:join', { gameId: pairId })).ok, false);

  const chatEventMain = waitForEvent(socketsForGame[1], 'okey:chat', (event) => event.text === `Hello ${tag}`);
  const chatEventSecondSession = waitForEvent(secondSession, 'okey:chat', (event) => event.text === `Hello ${tag}`);
  assert.equal((await socketAck(socketsForGame[0], 'okey:chat:send', {
    gameId: pairId, text: `Hello ${tag}`,
  })).ok, true);
  assert.equal((await chatEventMain).userId, userIds[0]);
  assert.equal((await chatEventSecondSession).userId, userIds[0]);
  const playerOfflineNotice = waitForEvent(socketsForGame[1], 'okey:chat',
    (event) => event.kind === 'system' && event.userId === userIds[2] && event.text.includes('çevrimdışı oldu'));
  socketsForGame[2].disconnect();
  assert.equal((await playerOfflineNotice).kind, 'system', 'last active table disconnect is announced in table chat');
  const chatTable = await pool.query(`SELECT to_regclass('public.okey_chat_messages') AS table_name`);
  assert.equal(chatTable.rows[0].table_name, null, 'ephemeral chat must not have a database message table');
  checks += 3;

  const beforeReconnect = await api(`/okey/tables/${pairId}`, ownerToken);
  socketsForGame[0].disconnect();
  const rejoinSocket = await connect(ownerToken);
  assert.equal((await socketAck(rejoinSocket, 'okey:join', { gameId: pairId })).ok, true);
  const restoredAfterReconnect = await api(`/okey/tables/${pairId}`, ownerToken);
  assert.equal(restoredAfterReconnect.version, beforeReconnect.version);
  assert.equal(restoredAfterReconnect.turnSeat, beforeReconnect.turnSeat);
  assert.deepEqual(restoredAfterReconnect.myHand, beforeReconnect.myHand);
  checks += 4;
  const turn = pairState.players.find((player) => player.seat === pairState.turnSeat);
  const turnIndex = userIds.indexOf(turn.userId);
  const turnToken = tokens[turnIndex];
  const turnState = pairStates[turnIndex];
  await api(`/okey/tables/${pairId}/draw`, turnToken, 'POST', {
    expectedVersion: turnState.version, source: 'wall',
  }, 409);
  const staleDiscard = waitForEvent(rejoinSocket, 'okey:changed', (event) => event.gameId === pairId);
  const firstDiscard = await api(`/okey/tables/${pairId}/discard`, turnToken, 'POST', {
    expectedVersion: turnState.version,
    tileId: turnState.myHand[0].id,
  });
  await staleDiscard;
  assert.equal(firstDiscard.phase, 'draw');
  const nextSeat = firstDiscard.turnSeat;
  const nextPlayer = firstDiscard.players.find((player) => player.seat === nextSeat);
  const nextToken = tokens[userIds.indexOf(nextPlayer.userId)];
  await api(`/okey/tables/${pairId}/discard`, nextToken, 'POST', {
    expectedVersion: firstDiscard.version, tileId: randomUUID(),
  }, 409);
  const concurrentDraws = await Promise.all([
    raceApi(`/okey/tables/${pairId}/draw`, nextToken, {
      expectedVersion: firstDiscard.version, source: 'wall',
    }),
    raceApi(`/okey/tables/${pairId}/draw`, nextToken, {
      expectedVersion: firstDiscard.version, source: 'wall',
    }),
  ]);
  const successfulDraw = concurrentDraws.find((result) => result.status === 200);
  assert.ok(successfulDraw, 'one draw must win the concurrent request race');
  assert.equal(concurrentDraws.filter((result) => result.status === 409).length, 1);
  assert.equal(successfulDraw.body.phase, 'discard');
  assert.equal(successfulDraw.body.players.find((player) => player.isCurrentUser).tileCount, 15);
  const noChats = await pool.query(`SELECT count(*)::int AS count FROM information_schema.tables
    WHERE table_schema='public' AND table_name LIKE 'okey_chat%'`);
  assert.equal(noChats.rows[0].count, 0);
  checks += 8;

  const pairWinnerId = pairState.players.find((player) => player.seat === 0).userId;
  const pairWinnerToken = tokens[userIds.indexOf(pairWinnerId)];
  const lobbyScoreChanged = waitForEvent(outsideSocket, 'okey:scores:changed');
  const pairWinner = await forceWinningHand(pairId, pairWinnerToken, 0);
  assert.equal(await lobbyScoreChanged, undefined,
    'an authenticated Okey socket outside the game room receives a score-only notification with no private game id');
  const pairMembers = pairWinner.players;
  const pairScores = await Promise.all(tokens.slice(0, 4).map((token) => api('/okey/scores', token)));
  const seatZero = pairMembers.find((player) => player.seat === 0).userId;
  const seatTwo = pairMembers.find((player) => player.seat === 2).userId;
  const pairWinEntry = pairScores[0].items.find((entry) => entry.userId === seatZero);
  const pairMateEntry = pairScores[2].items.find((entry) => entry.userId === seatTwo);
  assert.equal(pairWinEntry.points, 100);
  assert.equal(pairMateEntry.points, 100);
  assert.equal(pairWinEntry.teamWins, 1);
  assert.equal(pairMateEntry.teamWins, 1);
  const oldVersion = pairWinner.version - 1;
  await api(`/okey/tables/${pairId}/discard`, pairWinnerToken, 'POST', {
    expectedVersion: oldVersion, tileId: randomUUID(),
  }, 409);
  const stableScore = await api('/okey/scores', pairWinnerToken);
  assert.equal(stableScore.mine.points, 100, 'a repeated or stale final action must not settle points twice');
  checks += 6;

  const singleScoreObserver = await connect(outsiderToken);
  const singleRankingTableId = await createFilledInviteTable(base, tokens, 'single');
  assert.equal((await socketAck(singleScoreObserver, 'okey:join', {
    gameId: singleRankingTableId,
  })).ok, false, 'the score observer must not join the single-mode game');
  const singleRankingState = await api(`/okey/tables/${singleRankingTableId}`, tokens[0]);
  const singleRankingWinnerSeat = 1;
  const singleRankingWinner = singleRankingState.players
    .find((player) => player.seat === singleRankingWinnerSeat);
  assert.ok(singleRankingWinner, 'the single-mode winner must occupy the expected seat');
  const singleRankingWinnerToken = tokens[userIds.indexOf(singleRankingWinner.userId)];
  const singleRankingScoresBefore = await Promise.all(tokens.slice(0, 4).map((token) =>
    api('/okey/scores', token)));

  await assertNoEvent(singleScoreObserver, 'okey:scores:changed',
    'an unfinished single-mode hand must not notify score views');
  const { finishIntent } = await prepareWinningHand(singleRankingTableId,
    singleRankingWinnerToken, singleRankingWinnerSeat);
  await assertNoEvent(singleScoreObserver, 'okey:scores:changed',
    'preparing but not finishing a winning hand must not notify score views');
  const singleScoreChanged = waitForEvent(singleScoreObserver, 'okey:scores:changed');
  const finishedSingleRanking = await api(`/okey/tables/${singleRankingTableId}/discard`,
    singleRankingWinnerToken, 'POST', finishIntent);
  await singleScoreChanged;
  assert.equal(finishedSingleRanking.status, 'finished');
  assert.equal(finishedSingleRanking.winnerUserId, singleRankingWinner.userId);
  const singleRankingScoresAfter = await Promise.all(tokens.slice(0, 4).map((token) =>
    api('/okey/scores', token)));
  assertScoreAward('single', singleRankingWinnerSeat, finishedSingleRanking.players,
    singleRankingScoresBefore, singleRankingScoresAfter);
  checks += 3;

  const abandonedSingleId = await createFilledInviteTable(base, tokens, 'single');
  const abandonedSingleScoresBefore = await api('/okey/scores', tokens[0]);
  const abandonedSingleStatus = await api(`/okey/tables/${abandonedSingleId}/leave`,
    tokens[0], 'POST');
  assert.equal(abandonedSingleStatus.status, 'abandoned');
  await assertNoEvent(singleScoreObserver, 'okey:scores:changed',
    'abandoning an unfinished single-mode hand must not notify score views');
  const abandonedSingleScoresAfter = await api('/okey/scores', tokens[0]);
  assert.deepEqual(abandonedSingleScoresAfter.mine, abandonedSingleScoresBefore.mine,
    'abandoning a single-mode hand must not change persisted scores');
  checks += 2;

  const pairRematchRequest = await api(`/okey/tables/${pairId}/rematch`, pairWinnerToken, 'POST');
  const pairNextId = pairRematchRequest.rematch.nextGameId;
  assert.notEqual(pairNextId, pairId);
  assert.equal(pairRematchRequest.rematch.status, 'pending');
  assert.equal(pairRematchRequest.rematch.responses.find((entry) => entry.userId === pairWinnerId).decision, 'accepted');
  assert.ok(pairRematchRequest.rematch.responses.filter((entry) => entry.userId !== pairWinnerId)
    .every((entry) => entry.decision === 'pending'));
  await api(`/okey/tables/${pairNextId}`, outsiderToken, 'GET', undefined, 404);
  await api(`/okey/tables/${pairId}/rematch-response`, outsiderToken, 'POST', { decision: 'accept' }, 404);
  const pairPartner = pairMembers.find((player) => player.seat === 2);
  const pairPartnerToken = tokens[userIds.indexOf(pairPartner.userId)];
  const acceptedPair = await api(`/okey/tables/${pairId}/rematch-response`, pairPartnerToken, 'POST', {
    decision: 'accept',
  });
  assert.equal(acceptedPair.rematch.responses.find((entry) => entry.userId === pairPartner.userId).decision, 'accepted');
  for (const declinedSeat of [1, 3]) {
    const declinedPlayer = pairMembers.find((player) => player.seat === declinedSeat);
    const declinedToken = tokens[userIds.indexOf(declinedPlayer.userId)];
    await api(`/okey/tables/${pairId}/rematch-response`, declinedToken, 'POST', { decision: 'decline' });
  }
  const declinedSeatOne = pairMembers.find((player) => player.seat === 1);
  const declinedToken = tokens[userIds.indexOf(declinedSeatOne.userId)];
  await api(`/okey/tables/${pairId}/rematch-response`, declinedToken, 'POST', { decision: 'decline' });
  await api(`/okey/tables/${pairId}/rematch-response`, declinedToken, 'POST', { decision: 'accept' }, 409);
  const readyPairRematch = await api(`/okey/tables/${pairId}`, pairWinnerToken);
  assert.equal(readyPairRematch.status, 'finished', 'the original result remains available');
  assert.equal(readyPairRematch.rematch.status, 'ready');
  const pairNextStates = await Promise.all([
    api(`/okey/tables/${pairNextId}`, pairWinnerToken),
    api(`/okey/tables/${pairNextId}`, pairPartnerToken),
  ]);
  const nextPair = pairNextStates[0];
  assert.equal(nextPair.mode, 'pairs');
  assert.equal(nextPair.status, 'waiting', 'declined players leave open seats rather than starting a partial hand');
  assert.deepEqual(nextPair.players.map((player) => player.seat), [0, 2]);
  assert.ok(nextPair.players.every((player) => player.tileCount === 0));
  assert.ok(pairNextStates.every((state) => state.myHand.length === 0));
  assert.ok((await api('/okey/tables', outsiderToken)).items.some((item) => item.id === pairNextId),
    'the ready rematch with vacant seats becomes joinable');
  assert.equal((await api('/okey/scores', pairWinnerToken)).mine.points, 100,
    'starting a separate rematch does not settle the old score again');
  checks += 12;

  const soloJoins = await Promise.all(tokens.slice(0, 4).map((token) =>
    api('/okey/tables/quick-join', token, 'POST', { mode: 'single' })));
  const soloId = soloJoins[0].state.id;
  assert.ok(soloJoins.every((item) => item.state.id === soloId));
  const soloState = await api(`/okey/tables/${soloId}`, tokens[0]);
  assert.equal(soloState.mode, 'single');
  assert.equal(soloState.status, 'playing');
  const soloWinnerId = soloState.players.find((player) => player.seat === 1).userId;
  const soloWinnerToken = tokens[userIds.indexOf(soloWinnerId)];
  const beforeSoloScore = (await api('/okey/scores', soloWinnerToken)).mine;
  const soloWinner = await forceWinningHand(soloId, soloWinnerToken, 1);
  const soloUserId = soloWinner.players.find((player) => player.seat === 1).userId;
  const soloScores = await api('/okey/scores', soloWinnerToken);
  assert.equal(soloScores.mine.userId, soloUserId);
  assert.equal(soloScores.mine.points, beforeSoloScore.points + 100);
  assert.equal(soloScores.mine.wins, beforeSoloScore.wins + 1);
  const soloRematch = await api(`/okey/tables/${soloId}/rematch`, soloWinnerToken, 'POST');
  const soloNextId = soloRematch.rematch.nextGameId;
  assert.equal(soloRematch.status, 'finished');
  assert.notEqual(soloNextId, soloId);
  const soloOtherPlayers = soloWinner.players.filter((player) => player.userId !== soloUserId);
  await Promise.all(soloOtherPlayers.map((player) => api(`/okey/tables/${soloId}/rematch-response`,
    tokens[userIds.indexOf(player.userId)], 'POST', { decision: 'accept' })));
  const readySoloRematch = await api(`/okey/tables/${soloId}`, soloWinnerToken);
  assert.equal(readySoloRematch.rematch.status, 'ready');
  assert.ok(readySoloRematch.rematch.responses.every((entry) => entry.decision === 'accepted'));
  const nextSolo = await api(`/okey/tables/${soloNextId}`, soloWinnerToken);
  assert.equal(nextSolo.mode, 'single');
  assert.equal(nextSolo.status, 'playing');
  assert.equal(nextSolo.players.length, 4);
  assert.equal(nextSolo.players.reduce((sum, player) => sum + player.tileCount, 0), 57);
  assert.equal(nextSolo.myHand.length, nextSolo.players.find((player) => player.isCurrentUser).tileCount);
  assert.ok(nextSolo.myHand.every((tile) => !soloState.myHand.some((oldTile) => oldTile.id === tile.id)),
    'the server deals fresh tile identifiers for the new round');
  assert.equal((await api(`/okey/tables/${soloId}`, soloWinnerToken)).status, 'finished');
  assert.deepEqual((await api('/okey/scores', soloWinnerToken)).mine, soloScores.mine,
    'the second round does not change scores until it finishes');
  checks += 15;

  const abandonedTable = await api('/okey/tables', tokens[0], 'POST', {
    mode: 'pairs', visibility: 'invite',
  }, 201);
  const abandonedId = abandonedTable.state.id;
  for (const token of tokens.slice(1, 4)) {
    await api(`/okey/tables/${abandonedId}/join`, token, 'POST', {
      inviteToken: abandonedTable.inviteToken,
    });
  }
  const beforeAbandon = await api('/okey/scores', tokens[0]);
  const abandoned = await api(`/okey/tables/${abandonedId}/leave`, tokens[0], 'POST');
  assert.equal(abandoned.status, 'abandoned');
  const afterAbandon = await api('/okey/scores', tokens[0]);
  assert.deepEqual(afterAbandon.mine, beforeAbandon.mine, 'abandoned rounds do not change persistent scores');
  checks += 3;

  const firstOkeyProcess = startOkeyRestartServer();
  restartProcesses.push(firstOkeyProcess);
  const firstProcessBase = await firstOkeyProcess.ready;
  const restartTable = await apiAt(firstProcessBase, '/okey/tables', tokens[0], 'POST', {
    mode: 'pairs', visibility: 'invite',
  }, 201);
  const restartTableId = restartTable.state.id;
  let restartState = restartTable.state;
  for (const token of tokens.slice(1, 4)) {
    restartState = await apiAt(firstProcessBase, `/okey/tables/${restartTableId}/join`,
      token, 'POST', { inviteToken: restartTable.inviteToken });
  }
  assert.equal(restartState.status, 'playing');
  assert.equal(restartState.players.length, 4);
  let beforeRestart = await Promise.all(tokens.slice(0, 4).map((token) =>
    apiAt(firstProcessBase, `/okey/tables/${restartTableId}`, token)));
  let raceTurn = beforeRestart[0];
  if (raceTurn.phase === 'discard') {
    const startingPlayer = raceTurn.players.find((player) => player.seat === raceTurn.turnSeat);
    assert.ok(startingPlayer, 'the initial discard turn must belong to a seated player');
    const startingPlayerIndex = userIds.indexOf(startingPlayer.userId);
    assert.ok(startingPlayerIndex >= 0 && startingPlayerIndex < 4);
    const startingPlayerState = beforeRestart[startingPlayerIndex];
    const setupDiscard = await apiAt(firstProcessBase, `/okey/tables/${restartTableId}/discard`,
      tokens[startingPlayerIndex], 'POST', {
        expectedVersion: raceTurn.version,
        tileId: startingPlayerState.myHand[0].id,
      });
    assert.equal(setupDiscard.phase, 'draw');
    beforeRestart = await Promise.all(tokens.slice(0, 4).map((token) =>
      apiAt(firstProcessBase, `/okey/tables/${restartTableId}`, token)));
    raceTurn = beforeRestart[0];
    checks += 3;
  }
  const persistedRestartState = await pool.query('SELECT state FROM okey_games WHERE id=$1', [restartTableId]);
  const extendedRestartRound = typeof persistedRestartState.rows[0].state === 'string'
    ? JSON.parse(persistedRestartState.rows[0].state) : persistedRestartState.rows[0].state;
  extendedRestartRound.turnDeadlineAt = new Date(Date.now() + 5 * 60_000).toISOString();
  await pool.query('UPDATE okey_games SET state=$2::jsonb WHERE id=$1',
    [restartTableId, JSON.stringify(extendedRestartRound)]);
  beforeRestart = await Promise.all(tokens.slice(0, 4).map((token) =>
    apiAt(firstProcessBase, `/okey/tables/${restartTableId}`, token)));
  raceTurn = beforeRestart[0];
  const competingOkeyProcess = startOkeyRestartServer();
  restartProcesses.push(competingOkeyProcess);
  const competingProcessBase = await competingOkeyProcess.ready;
  assert.notEqual(firstOkeyProcess.child.pid, competingOkeyProcess.child.pid,
    'the competing requests must reach distinct API operating-system processes');
  const timeoutTableId = await createFilledInviteTable(firstProcessBase, tokens, 'single');
  const timeoutTurnPlayer = await apiAt(firstProcessBase, `/okey/tables/${timeoutTableId}`, tokens[0]);
  const timeoutTurn = timeoutTurnPlayer.players.find((player) => player.seat === timeoutTurnPlayer.turnSeat);
  assert.ok(timeoutTurn, 'the timed turn belongs to a seated player');
  const timeoutTurnToken = tokens[userIds.indexOf(timeoutTurn.userId)];
  const timeoutTurnBefore = await apiAt(firstProcessBase, `/okey/tables/${timeoutTableId}`, timeoutTurnToken);
  assert.equal(timeoutTurnBefore.phase, 'discard');
  assert.equal(timeoutTurnBefore.myHand.length, 15);
  assert.ok(Date.parse(timeoutTurnBefore.turnDeadlineAt) > Date.now(),
    'a new turn exposes its persisted server deadline');
  await apiAt(firstProcessBase, `/okey/tables/${timeoutTableId}/auto-play`, timeoutTurnToken, 'POST', {}, 409);
  const savedTimeoutState = await pool.query('SELECT state FROM okey_games WHERE id=$1', [timeoutTableId]);
  const expiredRound = typeof savedTimeoutState.rows[0].state === 'string'
    ? JSON.parse(savedTimeoutState.rows[0].state) : savedTimeoutState.rows[0].state;
  expiredRound.turnDeadlineAt = new Date(Date.now() - 1000).toISOString();
  await pool.query('UPDATE okey_games SET state=$2::jsonb WHERE id=$1', [timeoutTableId, JSON.stringify(expiredRound)]);
  const timedOutRaces = await Promise.all([
    raceApiAt(firstProcessBase, `/okey/tables/${timeoutTableId}/auto-play`, timeoutTurnToken, {}),
    raceApiAt(competingProcessBase, `/okey/tables/${timeoutTableId}/auto-play`, timeoutTurnToken, {}),
  ]);
  assert.deepEqual(timedOutRaces.map((result) => result.status).sort((a, b) => a - b), [200, 409],
    'two API processes cannot auto-play the same expired turn twice');
  const timeoutTurnAfter = await apiAt(firstProcessBase, `/okey/tables/${timeoutTableId}`, timeoutTurnToken);
  assert.equal(timeoutTurnAfter.version, timeoutTurnBefore.version + 1);
  assert.equal(timeoutTurnAfter.myHand.length, 14);
  assert.equal(timeoutTurnAfter.discards.length, timeoutTurnBefore.discards.length + 1);
  assert.ok(timeoutTurnAfter.status === 'finished' || timeoutTurnAfter.turnSeat !== timeoutTurn.seat,
    'the timed-out player loses the turn after the automatic discard');
  assert.equal(timeoutTurnAfter.status === 'playing'
    ? Date.parse(timeoutTurnAfter.turnDeadlineAt) > Date.now()
    : timeoutTurnAfter.turnDeadlineAt === null, true);
  checks += 9;
  const crossProcessScoreTableId = await createFilledInviteTable(firstProcessBase, tokens, 'single');
  const crossProcessScoreState = await apiAt(firstProcessBase,
    `/okey/tables/${crossProcessScoreTableId}`, tokens[0]);
  const crossProcessScoreWinnerSeat = 0;
  const crossProcessScoreWinner = crossProcessScoreState.players
    .find((player) => player.seat === crossProcessScoreWinnerSeat);
  assert.ok(crossProcessScoreWinner, 'the cross-process score winner must occupy the expected seat');
  const crossProcessScoreWinnerToken = tokens[userIds.indexOf(crossProcessScoreWinner.userId)];
  const crossProcessScoreObserver = await connect(tokens[0], competingProcessBase);
  assert.deepEqual(await socketAck(crossProcessScoreObserver, 'okey:join', {
    gameId: crossProcessScoreTableId,
  }), { ok: true }, 'the score-view socket must subscribe on the second API process');
  const crossProcessScoresBefore = await Promise.all(tokens.slice(0, 4).map((token) =>
    apiAt(competingProcessBase, '/okey/scores', token)));
  const crossProcessScoreChanged = waitForEvent(crossProcessScoreObserver, 'okey:scores:changed');
  const crossProcessFinishedHand = await forceWinningHand(crossProcessScoreTableId,
    crossProcessScoreWinnerToken, crossProcessScoreWinnerSeat, firstProcessBase);
  assert.equal(await crossProcessScoreChanged, undefined,
    'a hand finished through the first API process must notify the score socket on the second process');
  const crossProcessScoresAfter = await Promise.all(tokens.slice(0, 4).map((token) =>
    apiAt(competingProcessBase, '/okey/scores', token)));
  assertScoreAward('single', crossProcessScoreWinnerSeat, crossProcessFinishedHand.players,
    crossProcessScoresBefore, crossProcessScoresAfter);
  checks += 2;
  const racePlayer = raceTurn.players.find((player) => player.seat === raceTurn.turnSeat);
  assert.ok(racePlayer, 'the active turn must belong to a seated player');
  const racePlayerIndex = userIds.indexOf(racePlayer.userId);
  assert.ok(racePlayerIndex >= 0 && racePlayerIndex < 4);
  const raceToken = tokens[racePlayerIndex];
  const expectedRaceVersion = raceTurn.version;
  assert.equal(raceTurn.phase, 'draw');
  const crossProcessDraws = await Promise.all([
    raceApiAt(firstProcessBase, `/okey/tables/${restartTableId}/draw`, raceToken, {
      expectedVersion: expectedRaceVersion, source: 'wall',
    }),
    raceApiAt(competingProcessBase, `/okey/tables/${restartTableId}/draw`, raceToken, {
      expectedVersion: expectedRaceVersion, source: 'wall',
    }),
  ]);
  assert.deepEqual(crossProcessDraws.map((result) => result.status).sort((a, b) => a - b), [200, 409],
    'across API processes, one same-version draw succeeds and the competing request conflicts');
  const winningCrossProcessDraw = crossProcessDraws.find((result) => result.status === 200);
  assert.equal(winningCrossProcessDraw.body.version, expectedRaceVersion + 1);
  assert.equal(winningCrossProcessDraw.body.phase, 'discard');
  assert.equal(winningCrossProcessDraw.body.players.find((player) => player.isCurrentUser).tileCount, 15);
  const stateFromFirstProcess = await apiAt(firstProcessBase, `/okey/tables/${restartTableId}`, raceToken);
  const stateFromCompetingProcess = await apiAt(competingProcessBase, `/okey/tables/${restartTableId}`, raceToken);
  assert.equal(stateFromFirstProcess.version, expectedRaceVersion + 1);
  assert.equal(stateFromCompetingProcess.version, expectedRaceVersion + 1);
  assert.deepEqual(stateFromFirstProcess.myHand, stateFromCompetingProcess.myHand,
    'both API processes must read the same committed hand');
  await raceWinningFinish(firstProcessBase, competingProcessBase, tokens, 'pairs', 0);
  await raceWinningFinish(firstProcessBase, competingProcessBase, tokens, 'single', 1);
  const independentFinishes = await raceIndependentGameFinishes(firstProcessBase, competingProcessBase, tokens);
  const persistedRace = await pool.query('SELECT version FROM okey_games WHERE id=$1', [restartTableId]);
  assert.equal(Number(persistedRace.rows[0]?.version), expectedRaceVersion + 1,
    'the shared database version advances exactly once');
  const competingProcessStop = await stopOkeyRestartServer(competingOkeyProcess);
  assert.equal(competingProcessStop.code, 0);
  restartProcesses.splice(restartProcesses.indexOf(competingOkeyProcess), 1);
  const combinedScoreRestartProcess = startOkeyRestartServer();
  restartProcesses.push(combinedScoreRestartProcess);
  const combinedScoreRestartBase = await combinedScoreRestartProcess.ready;
  assert.notEqual(combinedScoreRestartProcess.child.pid, competingOkeyProcess.child.pid,
    'combined-score recovery must be checked in a newly started API process');
  const recoveredPlayerScores = await Promise.all(tokens.slice(0, 4).map((token) =>
    apiAt(combinedScoreRestartBase, '/okey/scores', token)));
  assert.deepEqual(recoveredPlayerScores.map((score) => score.mine), independentFinishes.playerScores,
    'the new API process must return the same combined totals for all four players');
  for (let index = 0; index < independentFinishes.tableIds.length; index += 1) {
    const tableId = independentFinishes.tableIds[index];
    const expectedResult = independentFinishes.finishedResults[index];
    const recoveredViews = await Promise.all(tokens.slice(0, 4).map((token) =>
      apiAt(combinedScoreRestartBase, `/okey/tables/${tableId}`, token)));
    assert.deepEqual(recoveredViews.map(finishedResultSnapshot),
      Array.from({ length: 4 }, () => expectedResult),
      `all four players must recover the same finished table result ${tableId} after process restart`);
  }
  checks += 3;
  const combinedScoreRestartStop = await stopOkeyRestartServer(combinedScoreRestartProcess);
  assert.equal(combinedScoreRestartStop.code, 0);
  restartProcesses.splice(restartProcesses.indexOf(combinedScoreRestartProcess), 1);
  const snapshotOf = (state) => ({
    id: state.id,
    mode: state.mode,
    visibility: state.visibility,
    status: state.status,
    phase: state.phase,
    version: state.version,
    players: state.players,
    myHand: state.myHand,
    indicator: state.indicator,
    okeyFace: state.okeyFace,
    discards: state.discards,
    drawCount: state.drawCount,
    turnSeat: state.turnSeat,
    turnDeadlineAt: state.turnDeadlineAt,
    winnerUserId: state.winnerUserId,
    scores: state.scores,
    createdAt: state.createdAt,
    expiresAt: state.expiresAt,
  });
  const postRaceBeforeRestart = await Promise.all(tokens.slice(0, 4).map((token) =>
    apiAt(firstProcessBase, `/okey/tables/${restartTableId}`, token)));
  const savedRound = postRaceBeforeRestart.map(snapshotOf);
  assert.equal(savedRound.every((state) => state.status === 'playing'), true);
  assert.equal(savedRound.every((state) => state.version === savedRound[0].version), true);
  assert.equal(savedRound[0].version, expectedRaceVersion + 1,
    'the restart snapshot includes exactly one committed cross-process move');
  assert.equal(savedRound.reduce((sum, state) => sum + state.myHand.length, 0), 57);
  checks += 17;
  const firstProcessStop = await stopOkeyRestartServer(firstOkeyProcess);
  assert.equal(firstProcessStop.code, 0);

  const restartedOkeyProcess = startOkeyRestartServer();
  restartProcesses.push(restartedOkeyProcess);
  const restartedBase = await restartedOkeyProcess.ready;
  const afterRestart = await Promise.all(tokens.slice(0, 4).map((token) =>
    apiAt(restartedBase, `/okey/tables/${restartTableId}`, token)));
  assert.deepEqual(afterRestart.map(snapshotOf), savedRound,
    'all four players must receive the same persisted hand, turn, version, and table state after process restart');
  const restartSockets = await Promise.all(tokens.slice(0, 4).map((token) => connect(token, restartedBase)));
  for (const socket of restartSockets) {
    assert.deepEqual(await socketAck(socket, 'okey:join', { gameId: restartTableId }), { ok: true });
  }
  checks += 3;

  const turnSeat = afterRestart[0].turnSeat;
  const turnPlayer = afterRestart[0].players.find((player) => player.seat === turnSeat);
  assert.ok(turnPlayer, 'persisted turn seat must still belong to a player');
  const turnIndexAfterRestart = userIds.indexOf(turnPlayer.userId);
  assert.ok(turnIndexAfterRestart >= 0 && turnIndexAfterRestart < 4);
  let activeTurn = afterRestart[turnIndexAfterRestart];
  if (activeTurn.phase === 'draw') {
    activeTurn = await apiAt(restartedBase, `/okey/tables/${restartTableId}/draw`,
      tokens[turnIndexAfterRestart], 'POST',
      { expectedVersion: activeTurn.version, source: 'wall' });
  }
  assert.equal(activeTurn.phase, 'discard');
  const changedAfterRestart = waitForEvent(
    restartSockets[0], 'okey:changed', (event) => event.gameId === restartTableId,
  );
  const continuedRound = await apiAt(restartedBase, `/okey/tables/${restartTableId}/discard`,
    tokens[turnIndexAfterRestart], 'POST', {
      expectedVersion: activeTurn.version,
      tileId: activeTurn.myHand[0].id,
    });
  await changedAfterRestart;
  assert.equal(continuedRound.phase, 'draw');
  assert.equal(continuedRound.version, activeTurn.version + 1);
  checks += 6;

  const finishedPairId = await createFilledInviteTable(restartedBase, tokens, 'pairs');
  const pairWinnerSeat = 0;
  const pairStateBeforeFinish = await apiAt(restartedBase, `/okey/tables/${finishedPairId}`, tokens[0]);
  const pairWinnerIdForFinish = pairStateBeforeFinish.players
    .find((player) => player.seat === pairWinnerSeat).userId;
  const pairScoresBefore = await Promise.all(tokens.slice(0, 4).map((token) =>
    apiAt(restartedBase, '/okey/scores', token)));
  const finishedPairResult = await forceWinningHand(finishedPairId,
    tokens[userIds.indexOf(pairWinnerIdForFinish)], pairWinnerSeat, restartedBase);
  const pairScoresAfter = await Promise.all(tokens.slice(0, 4).map((token) =>
    apiAt(restartedBase, '/okey/scores', token)));
  assertScoreAward('pairs', pairWinnerSeat, finishedPairResult.players, pairScoresBefore, pairScoresAfter);

  const finishedSoloId = await createFilledInviteTable(restartedBase, tokens, 'single');
  const soloWinnerSeat = 1;
  const soloStateBeforeFinish = await apiAt(restartedBase, `/okey/tables/${finishedSoloId}`, tokens[0]);
  const soloWinnerIdForFinish = soloStateBeforeFinish.players.find((player) => player.seat === soloWinnerSeat).userId;
  const soloScoresBefore = await Promise.all(tokens.slice(0, 4).map((token) =>
    apiAt(restartedBase, '/okey/scores', token)));
  const finishedSoloResult = await forceWinningHand(finishedSoloId, tokens[userIds.indexOf(soloWinnerIdForFinish)],
    soloWinnerSeat, restartedBase);
  const soloScoresAfter = await Promise.all(tokens.slice(0, 4).map((token) =>
    apiAt(restartedBase, '/okey/scores', token)));
  assertScoreAward('single', soloWinnerSeat, finishedSoloResult.players, soloScoresBefore, soloScoresAfter);
  const finishedCases = [
    { id: finishedPairId, mode: 'pairs', winnerSeat: pairWinnerSeat, result: finishedPairResult },
    { id: finishedSoloId, mode: 'single', winnerSeat: soloWinnerSeat, result: finishedSoloResult },
  ];
  for (const finishedCase of finishedCases) {
    assert.equal(finishedCase.result.status, 'finished');
    assert.equal(finishedCase.result.phase, 'finished');
    assert.equal(finishedCase.result.winnerUserId,
      finishedCase.result.players.find((player) => player.seat === finishedCase.winnerSeat).userId);
  }

  const finishedSnapshotOf = finishedResultSnapshot;
  for (const finishedCase of finishedCases) {
    const views = await Promise.all(tokens.slice(0, 4).map((token) =>
      apiAt(restartedBase, `/okey/tables/${finishedCase.id}`, token)));
    assert.ok(views.every((view) => view.status === 'finished' && view.phase === 'finished'));
    const sharedResult = JSON.stringify(finishedSnapshotOf(views[0]));
    assert.ok(views.every((view) => JSON.stringify(finishedSnapshotOf(view)) === sharedResult),
      `all four players must see the same finished ${finishedCase.mode} result and score table`);
    finishedCase.beforeRestart = views.map(snapshotOf);
  }

  const completedProcessStop = await stopOkeyRestartServer(restartedOkeyProcess);
  assert.equal(completedProcessStop.code, 0);
  restartProcesses.splice(restartProcesses.indexOf(restartedOkeyProcess), 1);
  const finishedRestartProcess = startOkeyRestartServer();
  restartProcesses.push(finishedRestartProcess);
  const finishedRestartBase = await finishedRestartProcess.ready;
  assert.notEqual(finishedRestartProcess.child.pid, restartedOkeyProcess.child.pid,
    'the finished-result checks must use a new API process');

  for (const finishedCase of finishedCases) {
    const afterRestartViews = await Promise.all(tokens.slice(0, 4).map((token) =>
      apiAt(finishedRestartBase, `/okey/tables/${finishedCase.id}`, token)));
    assert.deepEqual(afterRestartViews.map(snapshotOf), finishedCase.beforeRestart,
      `all four players must recover the saved ${finishedCase.mode} winner and points after restart`);
    assert.ok(afterRestartViews.every((view) =>
      JSON.stringify(finishedSnapshotOf(view)) === JSON.stringify(finishedSnapshotOf(afterRestartViews[0]))));
  }

  const finishedRestartSockets = await Promise.all(tokens.slice(0, 4).map((token) =>
    connect(token, finishedRestartBase)));
  for (const finishedCase of finishedCases) {
    const changeEvents = finishedRestartSockets.map((socket) =>
      waitForEvent(socket, 'okey:changed', (event) => event.gameId === finishedCase.id));
    const joined = await Promise.all(finishedRestartSockets.map((socket) =>
      socketAck(socket, 'okey:join', { gameId: finishedCase.id })));
    assert.ok(joined.every((result) => result.ok),
      `all four reconnected players must join the finished ${finishedCase.mode} table`);
    const notifications = await Promise.all(changeEvents);
    assert.equal(notifications.length, 4);
    assert.ok(notifications.every((event) => event.gameId === finishedCase.id));

    const socketRestoredViews = await Promise.all(tokens.slice(0, 4).map((token) =>
      apiAt(finishedRestartBase, `/okey/tables/${finishedCase.id}`, token)));
    assert.deepEqual(socketRestoredViews.map(snapshotOf), finishedCase.beforeRestart,
      `all four reconnected ${finishedCase.mode} players must reload the finished result`);
    const sharedResult = JSON.stringify(finishedSnapshotOf(socketRestoredViews[0]));
    assert.ok(socketRestoredViews.every((view) =>
      JSON.stringify(finishedSnapshotOf(view)) === sharedResult),
    `all four reconnected ${finishedCase.mode} players must see the same score table`);
    checks += 3;
  }

  const scoresBeforeDuplicateFinishes = await Promise.all(tokens.slice(0, 4).map((token) =>
    apiAt(finishedRestartBase, '/okey/scores', token)));
  for (const finishedCase of finishedCases) {
    const winnerId = finishedCase.result.winnerUserId;
    const winnerToken = tokens[userIds.indexOf(winnerId)];
    await apiAt(finishedRestartBase, `/okey/tables/${finishedCase.id}/discard`, winnerToken,
      'POST', finishedCase.result.finishIntent, 409);
  }
  const scoresAfterDuplicateFinishes = await Promise.all(tokens.slice(0, 4).map((token) =>
    apiAt(finishedRestartBase, '/okey/scores', token)));
  assert.deepEqual(scoresAfterDuplicateFinishes.map((score) => score.mine),
    scoresBeforeDuplicateFinishes.map((score) => score.mine),
  'old finishing requests after restart cannot award points a second time');

} finally {
  for (const socket of sockets) socket.disconnect();
  for (const process of restartProcesses) await stopOkeyRestartServer(process).catch(() => {
    if (process.child.exitCode === null && process.child.signalCode === null) process.child.kill('SIGKILL');
  });
  await pool.query(`DELETE FROM okey_games WHERE owner_id=ANY($1::text[])
    OR id IN (SELECT game_id FROM okey_game_players WHERE user_id=ANY($1::text[]))`, [userIds]).catch(() => {});
  await pool.query('DELETE FROM okey_live_connections WHERE user_id=ANY($1::text[])', [userIds]).catch(() => {});
  await pool.query('DELETE FROM okey_player_scores WHERE user_id=ANY($1::text[])', [userIds]).catch(() => {});
  await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [userIds]).catch(() => {});
  await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [userIds]).catch(() => {});
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [userIds]).catch(() => {});
  try {
    if (cleanupSchemaReady) {
      const leftovers = await pool.query(`SELECT
        (SELECT count(*)::int FROM okey_games WHERE owner_id=ANY($1::text[])
          OR id IN (SELECT game_id FROM okey_game_players WHERE user_id=ANY($1::text[]))) AS games,
        (SELECT count(*)::int FROM okey_live_connections WHERE user_id=ANY($1::text[])) AS live_connections,
        (SELECT count(*)::int FROM okey_player_scores WHERE user_id=ANY($1::text[])) AS scores,
        (SELECT count(*)::int FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])) AS sessions,
        (SELECT count(*)::int FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])) AS accounts,
        (SELECT count(*)::int FROM community_users WHERE id=ANY($1::text[])) AS users`, [userIds]);
      assert.deepEqual(leftovers.rows[0], { games: 0, live_connections: 0, scores: 0, sessions: 0, accounts: 0, users: 0 },
        'synthetic games, presence, scores, sessions, accounts, and users must be removed after the test');
      checks += 1;
    }
  } finally {
    await pool.end();
  }
}

console.log(`Synthetic Okey API, game, score, authorization, socket, restart recovery, ephemeral-chat, and cleanup checks passed: ${checks}`);
