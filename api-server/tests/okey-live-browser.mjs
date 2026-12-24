import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { chromium } from 'playwright';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1') {
  throw new Error('Synthetic Okey browser tests are development-only.');
}
if (!process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('The Okey live browser test requires the Replit development domain.');
}

const appOrigin = new URL(`https://${process.env.REPLIT_DEV_DOMAIN}`).origin;
const apiBase = new URL('/api', appOrigin).toString().replace(/\/$/, '');
const tag = randomUUID().replaceAll('-', '');
const userIds = Array.from({ length: 4 }, (_, index) => `af_okey_live_${tag}_${index}`);
const emails = userIds.map((_, index) => `okey-live-${tag}-${index}@example.com`);
const password = `Okey-Live-${randomUUID()}-7f`;
const initialPoints = 1_000_000;
const secondAccountPoints = 2_000_000;
const winnerSeat = 1;
let browser;
let context;
let mateContext;
let loserContext;
let cleanupSchemaReady = false;

async function api(path, token, method = 'GET', body, expected = 200) {
  const response = await fetch(`${apiBase}${path}`, {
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
  return text ? JSON.parse(text) : null;
}

async function createFilledTable(tokens, mode = 'single') {
  const created = await api('/okey/tables', tokens[0], 'POST', {
    mode,
    visibility: 'invite',
  }, 201);
  let state = created.state;
  for (const token of tokens.slice(1, 4)) {
    state = await api(`/okey/tables/${state.id}/join`, token, 'POST', {
      inviteToken: created.inviteToken,
    });
  }
  assert.equal(state.status, 'playing');
  assert.equal(state.players.length, 4);
  return state.id;
}

async function prepareWinningHand(tableId, winnerToken) {
  const game = await pool.query('SELECT state FROM okey_games WHERE id=$1', [tableId]);
  assert.ok(game.rows[0]?.state, 'the synthetic game must have a server-owned round state');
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
  state.winnerSeat = null;
  state.drawReason = null;
  state.okeyFace = { color: 'yellow', number: 13 };
  state.indicator = tile('yellow', 12);
  state.discards = [];
  state.hands[String(winnerSeat)] = [...winningTiles, discardTile];
  const changed = await pool.query(`UPDATE okey_games SET state=$2::jsonb,status='playing',
      winner_user_id=NULL,finished_at=NULL,version=version+1,updated_at=now()
    WHERE id=$1 RETURNING version`, [tableId, JSON.stringify(state)]);
  const before = await api(`/okey/tables/${tableId}`, winnerToken);
  assert.equal(before.phase, 'discard');
  assert.equal(before.myHand.length, 15);
  assert.equal(before.version, changed.rows[0].version);
  return { expectedVersion: before.version, tileId: discardTile.id };
}

try {
  const database = await pool.query('SELECT current_database() AS name');
  const databaseName = String(database.rows[0]?.name ?? '');
  if (!databaseName || /(^|[_-])prod(?:uction)?($|[_-])/i.test(databaseName)) {
    throw new Error('Synthetic Okey browser tests refuse a production or unidentified database.');
  }
  const schema = await pool.query(`SELECT to_regclass('public.okey_games') AS games,
      to_regclass('public.okey_game_players') AS players,
      to_regclass('public.okey_player_scores') AS scores`);
  if (!schema.rows[0]?.games || !schema.rows[0]?.players || !schema.rows[0]?.scores) {
    throw new Error('Development Okey tables are missing; apply the additive development schema first.');
  }
  cleanupSchemaReady = true;

  const passwordHash = await hashPassword(password);
  for (let index = 0; index < userIds.length; index += 1) {
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)',
      [userIds[index], `OkeyLive${index}${tag.slice(0, 5)}`]);
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified)
      VALUES($1,$2,$3,true)`, [userIds[index], emails[index], passwordHash]);
  }
  const tokens = [];
  for (const email of emails) tokens.push((await api('/auth/login', null, 'POST', { email, password })).token);

  const tableId = await createFilledTable(tokens, 'single');
  const winnerId = userIds[winnerSeat];
  const secondAccountId = userIds[0];
  await pool.query(`INSERT INTO okey_player_scores(user_id,points,wins,losses,team_wins)
    VALUES($1,$2,10,0,0)`, [winnerId, initialPoints]);
  await pool.query(`INSERT INTO okey_player_scores(user_id,points,wins,losses,team_wins)
    VALUES($1,$2,20,0,0)`, [secondAccountId, secondAccountPoints]);
  const scoresBefore = await api('/okey/scores', tokens[winnerSeat]);
  assert.equal(scoresBefore.mine.points, initialPoints);
  assert.ok(scoresBefore.items.some((score) => score.userId === winnerId),
    'the synthetic winner must be visible in the public score list before the hand finishes');
  const secondAccountScores = await api('/okey/scores', tokens[0]);
  assert.equal(secondAccountScores.mine.points, secondAccountPoints);
  const finishIntent = await prepareWinningHand(tableId, tokens[winnerSeat]);

  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    ?? (process.platform === 'linux' ? '/repl/tools/bin/chromium' : undefined);
  browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  context = await browser.newContext({ viewport: { width: 402, height: 874 } });
  await context.addCookies([{
    name: 'afilli_session',
    value: tokens[winnerSeat],
    url: `${appOrigin}/api`,
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
  }]);
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.sessionStorage.setItem('afilli_welcome_seen', '1');
  });
  let scoreRequests = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/okey/scores') scoreRequests += 1;
  });

  await page.goto(`${appOrigin}/okey`, { waitUntil: 'domcontentloaded' });
  const session = await page.evaluate(async () => {
    const response = await fetch('/api/auth/session');
    const data = await response.json();
    return { status: response.status, userId: data.user?.id };
  });
  assert.deepEqual(session, { status: 200, userId: winnerId },
    'the browser must be authenticated as the synthetic single-mode winner');
  await page.getByTestId('tab-scores').click();
  const scoreRow = page.getByTestId(`row-okey-score-${winnerId}`);
  await scoreRow.getByText(String(initialPoints)).waitFor({ timeout: 20_000 });
  await page.waitForTimeout(300);
  const requestsBeforeFinish = scoreRequests;

  const expectedPoints = initialPoints + 100;
  const finishStartedAt = Date.now();
  const finished = await api(`/okey/tables/${tableId}/discard`, tokens[winnerSeat], 'POST', finishIntent);
  assert.equal(finished.status, 'finished');
  assert.equal(finished.winnerUserId, winnerId);
  await scoreRow.getByText(String(expectedPoints)).waitFor({ timeout: 5_000 });
  assert.ok(Date.now() - finishStartedAt < 5_000,
    'the finished-hand update must reach the browser before the ten-second polling fallback');
  assert.ok(scoreRequests > requestsBeforeFinish,
    'the open browser score screen must request the real result without a reload');

  const scoresAfter = await api('/okey/scores', tokens[winnerSeat]);
  assert.equal(scoresAfter.mine.points, expectedPoints);
  const persistedScoresResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/okey/scores' && response.ok(),
  );
  await page.reload({ waitUntil: 'domcontentloaded' });
  const reloadedScoresResponse = await persistedScoresResponse;
  const scoresAfterReload = await reloadedScoresResponse.json();
  assert.equal(scoresAfterReload.mine.points, expectedPoints,
    'the score API must return the finished hand total after a browser reload');
  assert.ok(scoresAfterReload.items.some((score) =>
    score.userId === winnerId && score.points === expectedPoints),
  'the reloaded score list must contain this synthetic winner and their updated total');
  assert.equal(scoresAfterReload.mine.teamWins, 0,
    'a single-mode win must not increment the paired-team win count');
  const reloadedSession = await page.evaluate(async () => {
    const response = await fetch('/api/auth/session');
    const data = await response.json();
    return { status: response.status, userId: data.user?.id };
  });
  assert.deepEqual(reloadedSession, { status: 200, userId: winnerId },
    'the reloaded browser must remain authenticated as the synthetic winner');
  await page.getByTestId('tab-scores').click();
  await scoreRow.getByText(String(expectedPoints)).waitFor({ timeout: 20_000 });
  await page.getByTestId(`score-team-wins-${winnerId}`).getByText('Eşli galibiyet: 0').waitFor();
  await page.getByTestId('summary-my-score').getByText(`${expectedPoints} puan`).waitFor();

  const pairsTableId = await createFilledTable(tokens, 'pairs');
  const pairsView = await api(`/okey/tables/${pairsTableId}`, tokens[winnerSeat]);
  assert.equal(pairsView.mode, 'pairs');
  assert.equal(pairsView.players.find((player) => player.seat === winnerSeat)?.userId, winnerId);
  const pairMateId = pairsView.players.find((player) => player.seat === 3)?.userId;
  assert.ok(pairMateId, 'the paired winner must have a seated teammate');
  const pairMateSeat = pairsView.players.find((player) => player.userId === pairMateId)?.seat;
  assert.ok(Number.isInteger(pairMateSeat), 'the paired teammate must have an API-owned seat');
  assert.equal(pairMateSeat % 2, winnerSeat % 2,
    "the score verification must use the winning player's actual teammate");
  const loserSeat = pairsView.players.find((player) => player.seat % 2 !== winnerSeat % 2)?.seat;
  assert.ok(Number.isInteger(loserSeat), 'the opposing pair must have an API-owned seat');
  const loserId = pairsView.players.find((player) => player.seat === loserSeat)?.userId;
  assert.ok(loserId, 'the opposing seat must belong to a synthetic player');
  const [winnerScoresBeforePairs, mateScoresBeforePairs, loserScoresBeforePairs] = await Promise.all([
    api('/okey/scores', tokens[winnerSeat]),
    api('/okey/scores', tokens[pairMateSeat]),
    api('/okey/scores', tokens[loserSeat]),
  ]);
  assert.ok(winnerScoresBeforePairs.mine);
  assert.ok(mateScoresBeforePairs.mine);
  assert.ok(loserScoresBeforePairs.mine);
  const pairFinishIntent = await prepareWinningHand(pairsTableId, tokens[winnerSeat]);
  const pairsFinished = await api(`/okey/tables/${pairsTableId}/discard`,
    tokens[winnerSeat], 'POST', pairFinishIntent);
  assert.equal(pairsFinished.status, 'finished');
  assert.equal(pairsFinished.winnerUserId, winnerId);
  const [winnerScoresAfterPairs, mateScoresAfterPairs, loserScoresAfterPairs] = await Promise.all([
    api('/okey/scores', tokens[winnerSeat]),
    api('/okey/scores', tokens[pairMateSeat]),
    api('/okey/scores', tokens[loserSeat]),
  ]);
  assert.equal(winnerScoresAfterPairs.mine.points, winnerScoresBeforePairs.mine.points + 100);
  assert.equal(winnerScoresAfterPairs.mine.wins, winnerScoresBeforePairs.mine.wins + 1);
  assert.equal(winnerScoresAfterPairs.mine.teamWins, winnerScoresBeforePairs.mine.teamWins + 1);
  assert.equal(mateScoresAfterPairs.mine.points, mateScoresBeforePairs.mine.points + 100);
  assert.equal(mateScoresAfterPairs.mine.wins, mateScoresBeforePairs.mine.wins + 1);
  assert.equal(mateScoresAfterPairs.mine.teamWins, mateScoresBeforePairs.mine.teamWins + 1);
  assert.equal(loserScoresAfterPairs.mine.points, loserScoresBeforePairs.mine.points,
    'a losing player must not receive points from the opposing pair win');
  assert.equal(loserScoresAfterPairs.mine.wins, loserScoresBeforePairs.mine.wins,
    'a losing player must not receive a personal win');
  assert.equal(loserScoresAfterPairs.mine.losses, loserScoresBeforePairs.mine.losses + 1,
    'the losing player must receive exactly one loss');
  assert.equal(loserScoresAfterPairs.mine.teamWins, 0,
    'a losing player must not receive a paired-team win');

  const requestsBeforePairReload = scoreRequests;
  await page.setViewportSize({ width: 320, height: 740 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByTestId('tab-scores').click();
  const pairScoreRow = page.getByTestId(`row-okey-score-${winnerId}`);
  await pairScoreRow.getByText(String(winnerScoresAfterPairs.mine.points)).waitFor({ timeout: 20_000 });
  assert.ok(scoreRequests > requestsBeforePairReload,
    'the reloaded authenticated browser must fetch the persisted paired score');
  await pairScoreRow.getByText(
    `${winnerScoresAfterPairs.mine.wins} galibiyet · ${winnerScoresAfterPairs.mine.losses} el`,
  ).waitFor();
  const teamWinsLabel = page.getByTestId(`score-team-wins-${winnerId}`);
  await teamWinsLabel.getByText(`Eşli galibiyet: ${winnerScoresAfterPairs.mine.teamWins}`).waitFor();
  const teamWinsLayout = await teamWinsLabel.evaluate((element) => {
    const row = element.closest('.okey-score-row');
    return {
      labelRight: element.getBoundingClientRect().right,
      rowRight: row?.getBoundingClientRect().right ?? 0,
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
    };
  });
  assert.ok(teamWinsLayout.labelRight <= teamWinsLayout.rowRight + 1,
    'the paired win label must stay inside its score row on a 320px screen');
  assert.ok(teamWinsLayout.scrollWidth <= teamWinsLayout.clientWidth + 1,
    'the paired win label must not clip horizontally on a 320px screen');
  await page.getByTestId('summary-my-score')
    .getByText(`${winnerScoresAfterPairs.mine.points} puan`).waitFor();

  mateContext = await browser.newContext({ viewport: { width: 360, height: 800 } });
  const matePage = await mateContext.newPage();
  await matePage.addInitScript(() => {
    window.sessionStorage.setItem('afilli_welcome_seen', '1');
  });
  let mateScoreRequests = 0;
  matePage.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/okey/scores') mateScoreRequests += 1;
  });
  await matePage.goto(`${appOrigin}/giris`, { waitUntil: 'domcontentloaded' });
  await matePage.getByTestId('input-email').fill(emails[pairMateSeat]);
  await matePage.getByTestId('input-password').fill(password);
  await matePage.getByTestId('button-login').click();
  await matePage.getByTestId('link-home-okey').waitFor({ timeout: 20_000 });
  const mateSession = await matePage.evaluate(async () => {
    const response = await fetch('/api/auth/session');
    const data = await response.json();
    return { status: response.status, userId: data.user?.id };
  });
  assert.deepEqual(mateSession, { status: 200, userId: pairMateId },
    'the second browser context must sign in as the winning teammate');
  const mateBrowserScores = await matePage.evaluate(async () => {
    const response = await fetch('/api/okey/scores');
    return { status: response.status, data: await response.json() };
  });
  assert.equal(mateBrowserScores.status, 200);
  assert.equal(mateBrowserScores.data.mine.userId, pairMateId);
  assert.equal(mateBrowserScores.data.mine.points, mateScoresAfterPairs.mine.points);
  assert.equal(mateBrowserScores.data.mine.teamWins, mateScoresAfterPairs.mine.teamWins);
  await matePage.getByTestId('link-home-okey').click();
  await matePage.getByTestId('tab-scores').click();
  const mateScoreRow = matePage.getByTestId(`row-okey-score-${pairMateId}`);
  await mateScoreRow.getByText(String(mateScoresAfterPairs.mine.points)).waitFor({ timeout: 20_000 });
  await matePage.getByTestId(`score-team-wins-${pairMateId}`)
    .getByText(`Eşli galibiyet: ${mateScoresAfterPairs.mine.teamWins}`).waitFor();
  await matePage.getByTestId('summary-my-score')
    .getByText(`${mateScoresAfterPairs.mine.points} puan`).waitFor();
  const mateRequestsBeforeReload = mateScoreRequests;
  await matePage.reload({ waitUntil: 'domcontentloaded' });
  await matePage.getByTestId('tab-scores').click();
  await mateScoreRow.getByText(String(mateScoresAfterPairs.mine.points)).waitFor({ timeout: 20_000 });
  assert.ok(mateScoreRequests > mateRequestsBeforeReload,
    'the teammate browser must fetch its persisted score after reload');
  await matePage.getByTestId(`score-team-wins-${pairMateId}`)
    .getByText(`Eşli galibiyet: ${mateScoresAfterPairs.mine.teamWins}`).waitFor();
  await matePage.getByTestId('summary-my-score')
    .getByText(`${mateScoresAfterPairs.mine.points} puan`).waitFor();

  loserContext = await browser.newContext({ viewport: { width: 360, height: 800 } });
  const loserPage = await loserContext.newPage();
  await loserPage.addInitScript(() => {
    window.sessionStorage.setItem('afilli_welcome_seen', '1');
  });
  let loserScoreRequests = 0;
  loserPage.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/okey/scores') loserScoreRequests += 1;
  });
  await loserPage.goto(`${appOrigin}/giris`, { waitUntil: 'domcontentloaded' });
  await loserPage.getByTestId('input-email').fill(emails[loserSeat]);
  await loserPage.getByTestId('input-password').fill(password);
  await loserPage.getByTestId('button-login').click();
  await loserPage.getByTestId('link-home-okey').waitFor({ timeout: 20_000 });
  const loserSession = await loserPage.evaluate(async () => {
    const response = await fetch('/api/auth/session');
    const data = await response.json();
    return { status: response.status, userId: data.user?.id };
  });
  assert.deepEqual(loserSession, { status: 200, userId: loserId },
    'a separate browser context must authenticate as a player from the losing pair');
  const loserBrowserScores = await loserPage.evaluate(async () => {
    const response = await fetch('/api/okey/scores');
    return { status: response.status, data: await response.json() };
  });
  assert.equal(loserBrowserScores.status, 200);
  assert.equal(loserBrowserScores.data.mine.userId, loserId);
  for (const field of ['points', 'wins', 'losses', 'teamWins']) {
    assert.equal(loserBrowserScores.data.mine[field], loserScoresAfterPairs.mine[field],
      `the losing player's browser API response must match persisted ${field}`);
  }
  await loserPage.getByTestId('link-home-okey').click();
  await loserPage.getByTestId('tab-scores').click();
  const loserScoreRow = loserPage.getByTestId(`row-okey-score-${loserId}`);
  await loserScoreRow.getByText(String(loserBrowserScores.data.mine.points)).waitFor({ timeout: 20_000 });
  await loserScoreRow.getByText(
    `${loserBrowserScores.data.mine.wins} galibiyet · ${loserBrowserScores.data.mine.losses} el`,
  ).waitFor();
  await loserPage.getByTestId(`score-team-wins-${loserId}`).getByText('Eşli galibiyet: 0').waitFor();
  await loserPage.getByTestId('summary-my-score')
    .getByText(`${loserBrowserScores.data.mine.points} puan`).waitFor();
  const loserRequestsBeforeReload = loserScoreRequests;
  await loserPage.reload({ waitUntil: 'domcontentloaded' });
  await loserPage.getByTestId('tab-scores').click();
  await loserScoreRow.getByText(String(loserBrowserScores.data.mine.points)).waitFor({ timeout: 20_000 });
  assert.ok(loserScoreRequests > loserRequestsBeforeReload,
    "the losing player's browser must fetch its persisted score after reload");
  await loserScoreRow.getByText(
    `${loserBrowserScores.data.mine.wins} galibiyet · ${loserBrowserScores.data.mine.losses} el`,
  ).waitFor();
  await loserPage.getByTestId(`score-team-wins-${loserId}`).getByText('Eşli galibiyet: 0').waitFor();
  await loserPage.getByTestId('summary-my-score')
    .getByText(`${loserBrowserScores.data.mine.points} puan`).waitFor();

  const previousAccountPoints = winnerScoresAfterPairs.mine.points;
  await page.getByTestId('link-tab-profile').click();
  await page.getByTestId('button-logout').click();
  await page.waitForURL((url) => url.pathname === '/', { timeout: 20_000 });
  const signedOutSession = await page.evaluate(async () => {
    const response = await fetch('/api/auth/session');
    const data = await response.json();
    return { status: response.status, userId: data.user?.id ?? null };
  });
  assert.deepEqual(signedOutSession, { status: 200, userId: null },
    'the first account must be signed out before the second account signs in');

  await page.goto(`${appOrigin}/giris`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('input-email').fill(emails[0]);
  await page.getByTestId('input-password').fill(password);
  await page.getByTestId('button-login').click();
  await page.waitForURL((url) => url.pathname === '/', { timeout: 20_000 });
  const requestsBeforeSwitch = scoreRequests;
  await page.goto(`${appOrigin}/okey`, { waitUntil: 'domcontentloaded' });
  const switchedSession = await page.evaluate(async () => {
    const response = await fetch('/api/auth/session');
    const data = await response.json();
    return { status: response.status, userId: data.user?.id };
  });
  assert.deepEqual(switchedSession, { status: 200, userId: secondAccountId },
    'the same browser must now use the second account session');

  await page.evaluate(() => {
    window.__okeyObservedSummaries = [];
    window.__okeySummaryObserver = new MutationObserver(() => {
      const summary = document.querySelector('[data-testid="summary-my-score"]');
      const text = summary?.textContent?.replace(/\s+/g, ' ').trim();
      if (text) window.__okeyObservedSummaries.push(text);
    });
    window.__okeySummaryObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await page.getByTestId('tab-scores').click();
  const secondAccountSummary = page.getByTestId('summary-my-score');
  await secondAccountSummary.getByText(`${secondAccountPoints} puan`).waitFor({ timeout: 20_000 });
  assert.equal(await secondAccountSummary.getByText(`${previousAccountPoints} puan`).count(), 0,
    'the personal summary must not reuse the first account total');
  const observedSummaries = await page.evaluate(() => {
    window.__okeySummaryObserver?.disconnect();
    return window.__okeyObservedSummaries;
  });
  assert.ok(observedSummaries.length > 0, 'the browser must observe the second account score summary');
  assert.ok(observedSummaries.every((summary) => summary.includes(`${secondAccountPoints} puan`)),
    `the prior account total must never reappear after switching; observed: ${observedSummaries.join(' | ')}`);
  assert.ok(scoreRequests > requestsBeforeSwitch,
    'the second account score screen must fetch its own API total');
  const scoresAfterSwitch = await api('/okey/scores', tokens[0]);
  assert.equal(scoresAfterSwitch.mine.points, secondAccountPoints);
  console.log('Both paired teammates and a losing player saw their persisted totals after reload in separate authenticated browser contexts.');
} finally {
  await loserContext?.close().catch(() => {});
  await mateContext?.close().catch(() => {});
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  await pool.query(`DELETE FROM okey_games WHERE owner_id=ANY($1::text[])
    OR id IN (SELECT game_id FROM okey_game_players WHERE user_id=ANY($1::text[]))`, [userIds]).catch(() => {});
  await pool.query('DELETE FROM okey_player_scores WHERE user_id=ANY($1::text[])', [userIds]).catch(() => {});
  await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [userIds]).catch(() => {});
  await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [userIds]).catch(() => {});
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [userIds]).catch(() => {});
  if (cleanupSchemaReady) {
    const leftovers = await pool.query(`SELECT
      (SELECT count(*)::int FROM okey_games WHERE owner_id=ANY($1::text[])
        OR id IN (SELECT game_id FROM okey_game_players WHERE user_id=ANY($1::text[]))) AS games,
      (SELECT count(*)::int FROM okey_player_scores WHERE user_id=ANY($1::text[])) AS scores,
      (SELECT count(*)::int FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])) AS sessions,
      (SELECT count(*)::int FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])) AS accounts,
      (SELECT count(*)::int FROM community_users WHERE id=ANY($1::text[])) AS users`, [userIds]);
    assert.deepEqual(leftovers.rows[0], { games: 0, scores: 0, sessions: 0, accounts: 0, users: 0 },
      'synthetic game and account data must be removed after the browser test');
  }
  await pool.end();
}
