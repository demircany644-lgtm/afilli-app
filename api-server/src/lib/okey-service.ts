import { randomBytes, randomUUID } from 'node:crypto';
import { pool, type PoolClient } from '@workspace/db';
import {
  CreateOkeyTableBody,
  CreateOkeyTableResponse,
  GetOkeyScoresResponse,
  GetOkeyTableResponse,
  GetOkeyTablesResponse,
  JoinOkeyTableResponse,
  LeaveOkeyTableResponse,
  QuickJoinOkeyTableResponse,
  RespondToOkeyRematchBody,
} from '@workspace/api-zod';
import type { z } from 'zod/v4';
import { digest } from './auth-crypto';
import { fail, transaction } from './community';
import { PLATFORM_OWNER_IDENTIFIER_HASH } from './platform-owner';
import {
  autoPlayOkeyTurn,
  createOkeyRound,
  discardOkeyTile,
  drawOkeyTile,
  OKEY_TURN_DURATION_MS,
  OkeyRuleError,
  type OkeyRoundState,
} from './okey-game';
import { publishOkeyEvent } from './okey-realtime';

type OkeyMode = z.output<typeof CreateOkeyTableBody>['mode'];
type OkeyVisibility = z.output<typeof CreateOkeyTableBody>['visibility'];
type OkeyTableState = z.output<typeof GetOkeyTableResponse>;
type OkeyRematchDecision = z.output<typeof RespondToOkeyRematchBody>['decision'];

type GameRow = {
  id: string;
  mode: OkeyMode;
  visibility: OkeyVisibility;
  status: 'waiting' | 'playing' | 'finished' | 'abandoned' | 'cancelled';
  ownerId: string;
  state: OkeyRoundState | null;
  version: number;
  winnerUserId: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  expiresAt: Date | string;
  finishedAt: Date | string | null;
};

type GamePlayerRow = {
  seat: number;
  userId: string;
  nickname: string;
  avatar: string | null;
  isOnline: boolean;
  points: number | null;
  wins: number | null;
  losses: number | null;
  teamWins: number | null;
};

const GAME_COLUMNS = `id,mode,visibility,status,owner_id AS "ownerId",state,version,
  winner_user_id AS "winnerUserId",created_at AS "createdAt",updated_at AS "updatedAt",
  expires_at AS "expiresAt",finished_at AS "finishedAt"`;
const QUALIFIED_GAME_COLUMNS = `g.id,g.mode,g.visibility,g.status,g.owner_id AS "ownerId",g.state,g.version,
  g.winner_user_id AS "winnerUserId",g.created_at AS "createdAt",g.updated_at AS "updatedAt",
  g.expires_at AS "expiresAt",g.finished_at AS "finishedAt"`;
const WAITING_TTL_HOURS = 24;

function activeOkeyPresenceSql(userIdSql: string, tableScopeSql: string | null, ownerHashParameter: string) {
  const scopeFilter = tableScopeSql
    ? `AND (presence.scope='lobby' OR presence.scope=${tableScopeSql})`
    : '';
  return `EXISTS (
    SELECT 1 FROM okey_live_connections presence
    JOIN afilli_auth_sessions session
      ON session.token_hash=presence.session_hash AND session.user_id=presence.user_id
    JOIN afilli_auth_accounts account ON account.user_id=session.user_id
    WHERE presence.user_id=${userIdSql}
      AND presence.last_seen_at>now()-interval '45 seconds'
      ${scopeFilter}
      AND session.revoked_at IS NULL AND session.expires_at>now()
      AND session.access_mode='normal' AND account.disabled=false
      AND (account.email_verified OR account.email_verification_skipped)
      AND (session.parent_session_hash IS NULL OR EXISTS (
        SELECT 1 FROM afilli_auth_sessions parent
        WHERE parent.token_hash=session.parent_session_hash AND parent.user_id=session.user_id
          AND parent.revoked_at IS NULL AND parent.expires_at>now()
      ))
      AND NOT EXISTS (
        SELECT 1 FROM afilli_account_restrictions restriction
        WHERE restriction.user_id=presence.user_id AND restriction.restriction_type='ban'
          AND restriction.ended_at IS NULL
          AND (restriction.expires_at IS NULL OR restriction.expires_at>clock_timestamp())
          AND NOT EXISTS (
            SELECT 1 FROM admin_bootstrap_grants owner
            WHERE owner.identifier_hash=${ownerHashParameter} AND owner.user_id=presence.user_id
          )
      )
  )`;
}

function iso(value: Date | string) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function roundState(value: OkeyRoundState | string | null) {
  if (!value) return null;
  return typeof value === 'string' ? JSON.parse(value) as OkeyRoundState : value;
}

async function ensureTurnDeadline(client: PoolClient, game: GameRow) {
  const state = roundState(game.state);
  if (game.status !== 'playing' || !state || state.turnSeat === null || state.turnDeadlineAt) return game;
  state.turnDeadlineAt = new Date(Date.now() + OKEY_TURN_DURATION_MS).toISOString();
  const updated = await client.query<GameRow>(`UPDATE okey_games
    SET state=$2::jsonb,version=version+1,updated_at=now()
    WHERE id=$1 RETURNING ${GAME_COLUMNS}`, [game.id, JSON.stringify(state)]);
  await publishOkeyEvent(client, { gameId: game.id, kind: 'changed' });
  return updated.rows[0]!;
}

async function expireWaitingGames(client: PoolClient) {
  await client.query(`UPDATE okey_games SET status='cancelled',version=version+1,updated_at=now()
    WHERE status='waiting' AND expires_at<=now()`);
}

async function findGame(client: PoolClient, gameId: string, lock = false) {
  const result = await client.query<GameRow>(
    `SELECT ${GAME_COLUMNS} FROM okey_games WHERE id=$1${lock ? ' FOR UPDATE' : ''}`,
    [gameId],
  );
  return result.rows[0] ?? null;
}

async function tablePlayers(client: PoolClient, gameId: string): Promise<GamePlayerRow[]> {
  const result = await client.query<GamePlayerRow>(`SELECT p.seat,p.user_id AS "userId",u.nickname,u.avatar,
      ${activeOkeyPresenceSql('p.user_id', 'p.game_id::text', '$2')} AS "isOnline",
      s.points,s.wins,s.losses,s.team_wins AS "teamWins"
    FROM okey_game_players p
    JOIN community_users u ON u.id=p.user_id
    LEFT JOIN okey_player_scores s ON s.user_id=p.user_id
    WHERE p.game_id=$1 ORDER BY p.seat`, [gameId, PLATFORM_OWNER_IDENTIFIER_HASH]);
  return result.rows;
}

async function rematchState(client: PoolClient, gameId: string) {
  const rematch = await client.query<{
    requesterUserId: string;
    nextGameId: string;
    status: 'pending' | 'ready';
  }>(`SELECT requester_id AS "requesterUserId",next_game_id AS "nextGameId",status
    FROM okey_game_rematches WHERE original_game_id=$1`, [gameId]);
  const current = rematch.rows[0];
  if (!current) return null;
  const responses = await client.query<{
    userId: string;
    nickname: string;
    decision: 'pending' | 'accepted' | 'declined';
  }>(`SELECT r.user_id AS "userId",u.nickname,r.decision
    FROM okey_game_rematch_responses r
    JOIN community_users u ON u.id=r.user_id
    JOIN okey_game_players p ON p.game_id=r.original_game_id AND p.user_id=r.user_id
    WHERE r.original_game_id=$1 ORDER BY p.seat`, [gameId]);
  return { ...current, responses: responses.rows };
}

function scoreEntry(player: GamePlayerRow) {
  return {
    userId: player.userId,
    nickname: player.nickname,
    points: player.points ?? 0,
    wins: player.wins ?? 0,
    losses: player.losses ?? 0,
    teamWins: player.teamWins ?? 0,
  };
}

async function tableState(
  client: PoolClient,
  game: GameRow,
  viewerId: string,
  allowPublicPreview = false,
): Promise<OkeyTableState> {
  const players = await tablePlayers(client, game.id);
  const ownPlayer = players.find((player) => player.userId === viewerId);
  const publicWaitingPreview = !ownPlayer && allowPublicPreview
    && game.visibility === 'public' && game.status === 'waiting';
  if (!ownPlayer && !publicWaitingPreview) return fail(404, 'Bu Okey masasında yer almıyorsun.');
  const round = roundState(game.state);
  const phase = game.status === 'waiting' ? 'lobby' : round?.phase ?? 'finished';
  const rematch = await rematchState(client, game.id);
  return GetOkeyTableResponse.parse({
    id: game.id,
    mode: game.mode,
    visibility: game.visibility,
    status: game.status,
    phase,
    version: game.version,
    players: players.map((player) => ({
      userId: player.userId,
      nickname: player.nickname,
      avatar: player.avatar,
      seat: player.seat,
      team: game.mode === 'pairs' ? player.seat % 2 : player.seat,
      tileCount: round?.hands[String(player.seat)]?.length ?? 0,
      score: player.points ?? 0,
      isCurrentUser: player.userId === viewerId,
      isOnline: player.isOnline,
    })),
    myHand: ownPlayer ? round?.hands[String(ownPlayer.seat)] ?? [] : [],
    indicator: round?.indicator ?? null,
    okeyFace: round?.okeyFace ?? null,
    discards: round?.discards ?? [],
    drawCount: round?.drawPile.length ?? 0,
    turnSeat: round?.turnSeat ?? null,
    turnDeadlineAt: round?.turnDeadlineAt ?? null,
    winnerUserId: game.winnerUserId,
    scores: players.map(scoreEntry),
    rematch,
    createdAt: iso(game.createdAt),
    expiresAt: iso(game.expiresAt),
  });
}

async function createWaitingGame(
  client: PoolClient,
  ownerId: string,
  mode: OkeyMode,
  visibility: OkeyVisibility,
  ownerSeat = 0,
) {
  const id = randomUUID();
  const inviteToken = randomBytes(32).toString('base64url');
  const inserted = await client.query<GameRow>(`INSERT INTO okey_games
      (id,mode,visibility,status,owner_id,invite_token_hash,expires_at)
    VALUES ($1,$2,$3,'waiting',$4,$5,now()+($6::int * interval '1 hour'))
    RETURNING ${GAME_COLUMNS}`,
  [id, mode, visibility, ownerId, digest(inviteToken), WAITING_TTL_HOURS]);
  await client.query('INSERT INTO okey_game_players(game_id,seat,user_id) VALUES ($1,$2,$3)', [id, ownerSeat, ownerId]);
  return { game: inserted.rows[0]!, inviteToken };
}

async function publishStateChange(client: PoolClient, gameId: string) {
  await publishOkeyEvent(client, { gameId, kind: 'changed' });
}

async function startIfFull(client: PoolClient, game: GameRow) {
  const seats = await client.query<{ seat: number }>(
    'SELECT seat FROM okey_game_players WHERE game_id=$1 ORDER BY seat', [game.id],
  );
  if (seats.rows.length !== 4) return game;
  const state = createOkeyRound(seats.rows.map((row) => row.seat));
  const result = await client.query<GameRow>(`UPDATE okey_games
    SET status='playing',state=$2::jsonb,version=version+1,updated_at=now()
    WHERE id=$1 RETURNING ${GAME_COLUMNS}`, [game.id, JSON.stringify(state)]);
  return result.rows[0]!;
}

export async function getOkeyTables() {
  return transaction(async (client) => {
    await expireWaitingGames(client);
    const found = await client.query(`SELECT g.id,g.mode,count(p.seat)::int AS "playerCount",
        json_agg(json_build_object(
          'userId',p.user_id,'nickname',u.nickname,'avatar',u.avatar,'seat',p.seat,
          'isOnline',${activeOkeyPresenceSql('p.user_id', 'g.id::text', '$1')}
        ) ORDER BY p.seat) AS players,
        g.created_at AS "createdAt",g.expires_at AS "expiresAt"
      FROM okey_games g
      JOIN okey_game_players p ON p.game_id=g.id
      JOIN community_users u ON u.id=p.user_id
      WHERE g.status='waiting' AND g.visibility='public' AND g.expires_at>now()
      GROUP BY g.id ORDER BY g.created_at ASC LIMIT 40`, [PLATFORM_OWNER_IDENTIFIER_HASH]);
    return GetOkeyTablesResponse.parse({
      items: found.rows.map((row) => ({
        ...row,
        createdAt: iso(row.createdAt),
        expiresAt: iso(row.expiresAt),
      })),
    });
  });
}

export async function getOkeyOnlinePlayers() {
  const found = await pool.query(`SELECT u.id AS "userId",u.nickname,u.avatar
    FROM community_users u
    WHERE ${activeOkeyPresenceSql('u.id', null, '$1')}
    ORDER BY u.nickname,u.id LIMIT 100`, [PLATFORM_OWNER_IDENTIFIER_HASH]);
  return { items: found.rows };
}

export async function createOkeyTable(userId: string, mode: OkeyMode, visibility: OkeyVisibility) {
  return transaction(async (client) => {
    const { game, inviteToken } = await createWaitingGame(client, userId, mode, visibility);
    await publishStateChange(client, game.id);
    return CreateOkeyTableResponse.parse({
      state: await tableState(client, game, userId),
      inviteToken,
    });
  });
}

export async function quickJoinOkeyTable(userId: string, mode: OkeyMode) {
  return transaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`okey-quick-join:${mode}`]);
    await expireWaitingGames(client);
    const waiting = await client.query<{ id: string }>(`SELECT g.id FROM okey_games g
      WHERE g.status='waiting' AND g.visibility='public' AND g.mode=$1 AND g.expires_at>now()
        AND NOT EXISTS (SELECT 1 FROM okey_game_players mine WHERE mine.game_id=g.id AND mine.user_id=$2)
        AND (SELECT count(*) FROM okey_game_players occupied WHERE occupied.game_id=g.id)<4
      ORDER BY g.created_at,g.id FOR UPDATE SKIP LOCKED LIMIT 1`, [mode, userId]);
    let game: GameRow | null = null;
    let created = false;
    if (waiting.rows[0]) {
      game = await findGame(client, waiting.rows[0].id, true);
      if (!game || game.status !== 'waiting') return fail(409, 'Masa artık eşleşmeye açık değil.', 'okey_conflict');
    } else {
      const fresh = await createWaitingGame(client, userId, mode, 'public');
      game = fresh.game;
      created = true;
    }

    if (!created) {
      const current = await client.query<{ seat: number }>(
        'SELECT seat FROM okey_game_players WHERE game_id=$1', [game.id],
      );
      const occupied = new Set(current.rows.map((row) => row.seat));
      const seat = [0, 1, 2, 3].find((candidate) => !occupied.has(candidate));
      if (seat === undefined) return fail(409, 'Masa doldu. Başka bir masa seç.', 'okey_conflict');
      await client.query('INSERT INTO okey_game_players(game_id,seat,user_id) VALUES ($1,$2,$3)',
        [game.id, seat, userId]);
      const updated = await client.query<GameRow>(`UPDATE okey_games
        SET version=version+1,updated_at=now() WHERE id=$1 RETURNING ${GAME_COLUMNS}`, [game.id]);
      game = await startIfFull(client, updated.rows[0]!);
    }
    await publishStateChange(client, game.id);
    return QuickJoinOkeyTableResponse.parse({
      state: await tableState(client, game, userId),
      created,
    });
  });
}

export async function joinOkeyTable(gameId: string, userId: string, inviteToken?: string) {
  return transaction(async (client) => {
    await expireWaitingGames(client);
    let game = await findGame(client, gameId, true);
    if (!game) return fail(404, 'Okey masası bulunamadı.');
    const ownSeat = await client.query<{ seat: number }>(
      'SELECT seat FROM okey_game_players WHERE game_id=$1 AND user_id=$2', [gameId, userId],
    );
    if (ownSeat.rows[0]) return JoinOkeyTableResponse.parse(await tableState(client, game, userId));
    if (game.status !== 'waiting' || new Date(game.expiresAt).getTime() <= Date.now()) {
      return fail(409, 'Bu masa artık yeni oyuncu almıyor.', 'okey_conflict');
    }
    if (game.visibility === 'invite' && (!inviteToken || digest(inviteToken) !== (
      await client.query<{ inviteTokenHash: string }>(
        'SELECT invite_token_hash AS "inviteTokenHash" FROM okey_games WHERE id=$1', [gameId],
      )
    ).rows[0]?.inviteTokenHash)) {
      return fail(403, 'Bu masaya katılmak için geçerli davet bağlantısı gerekli.');
    }
    const seats = await client.query<{ seat: number }>(
      'SELECT seat FROM okey_game_players WHERE game_id=$1 ORDER BY seat', [gameId],
    );
    const occupied = new Set(seats.rows.map((row) => row.seat));
    const seat = [0, 1, 2, 3].find((candidate) => !occupied.has(candidate));
    if (seat === undefined) return fail(409, 'Masa dolu.', 'okey_conflict');
    await client.query('INSERT INTO okey_game_players(game_id,seat,user_id) VALUES ($1,$2,$3)',
      [gameId, seat, userId]);
    const changed = await client.query<GameRow>(`UPDATE okey_games
      SET version=version+1,updated_at=now() WHERE id=$1 RETURNING ${GAME_COLUMNS}`, [gameId]);
    game = await startIfFull(client, changed.rows[0]!);
    await publishStateChange(client, game.id);
    return JoinOkeyTableResponse.parse(await tableState(client, game, userId));
  });
}

async function authorizedGame(client: PoolClient, gameId: string, userId: string) {
  const game = await findGame(client, gameId, true);
  if (!game) return fail(404, 'Okey masası bulunamadı.');
  const player = await client.query<{ seat: number }>(
    'SELECT seat FROM okey_game_players WHERE game_id=$1 AND user_id=$2', [gameId, userId],
  );
  if (!player.rows[0]) return fail(404, 'Bu Okey masasında yer almıyorsun.');
  return { game, seat: player.rows[0].seat };
}

export async function getOkeyTable(gameId: string, userId: string) {
  return transaction(async (client) => {
    await expireWaitingGames(client);
    let game = await findGame(client, gameId, true);
    if (!game) return fail(404, 'Okey masası bulunamadı.');
    game = await ensureTurnDeadline(client, game);
    return tableState(client, game, userId, true);
  });
}

export async function requestOkeyRematch(gameId: string, userId: string) {
  return transaction(async (client) => {
    const { game, seat } = await authorizedGame(client, gameId, userId);
    if (game.status !== 'finished') return fail(409, 'Rövanş yalnızca biten bir elden sonra istenebilir.', 'okey_conflict');
    const existing = await client.query('SELECT 1 FROM okey_game_rematches WHERE original_game_id=$1', [gameId]);
    if (existing.rowCount) return tableState(client, game, userId);

    const players = await tablePlayers(client, gameId);
    const next = await createWaitingGame(client, userId, game.mode, 'invite', seat);
    await client.query(`INSERT INTO okey_game_rematches
      (original_game_id,requester_id,next_game_id,status) VALUES ($1,$2,$3,'pending')`,
    [gameId, userId, next.game.id]);
    for (const player of players) {
      await client.query(`INSERT INTO okey_game_rematch_responses
        (original_game_id,user_id,decision,answered_at) VALUES ($1,$2,$3,$4)`,
      [gameId, player.userId, player.userId === userId ? 'accepted' : 'pending',
        player.userId === userId ? new Date() : null]);
    }
    const changed = await client.query<GameRow>(`UPDATE okey_games SET version=version+1,updated_at=now()
      WHERE id=$1 RETURNING ${GAME_COLUMNS}`, [gameId]);
    await publishStateChange(client, gameId);
    return tableState(client, changed.rows[0]!, userId);
  });
}

export async function respondToOkeyRematch(
  gameId: string,
  userId: string,
  decision: OkeyRematchDecision,
) {
  return transaction(async (client) => {
    const { game, seat } = await authorizedGame(client, gameId, userId);
    if (game.status !== 'finished') return fail(409, 'Rövanş yanıtı yalnızca biten bir el için verilebilir.', 'okey_conflict');
    const rematch = await client.query<{ nextGameId: string; status: 'pending' | 'ready' }>(
      `SELECT next_game_id AS "nextGameId",status FROM okey_game_rematches
        WHERE original_game_id=$1 FOR UPDATE`, [gameId],
    );
    if (!rematch.rows[0]) return fail(409, 'Bu el için bekleyen bir rövanş isteği yok.', 'okey_conflict');
    const response = await client.query<{ decision: 'pending' | 'accepted' | 'declined' }>(
      `SELECT decision FROM okey_game_rematch_responses
        WHERE original_game_id=$1 AND user_id=$2 FOR UPDATE`, [gameId, userId],
    );
    if (!response.rows[0]) return fail(404, 'Bu oyuncu rövanş isteğinde yer almıyor.');
    const nextDecision = decision === 'accept' ? 'accepted' : 'declined';
    if (response.rows[0].decision !== 'pending') {
      if (response.rows[0].decision !== nextDecision) {
        return fail(409, 'Rövanş yanıtın daha önce kaydedildi.', 'okey_conflict');
      }
      return tableState(client, game, userId);
    }

    if (decision === 'accept') {
      const nextGame = await findGame(client, rematch.rows[0].nextGameId, true);
      if (!nextGame || nextGame.status !== 'waiting') {
        return fail(409, 'Rövanş masası artık yeni oyuncu kabul etmiyor.', 'okey_conflict');
      }
      await client.query('INSERT INTO okey_game_players(game_id,seat,user_id) VALUES ($1,$2,$3)',
        [nextGame.id, seat, userId]);
      const updated = await client.query<GameRow>(`UPDATE okey_games
        SET version=version+1,updated_at=now() WHERE id=$1 RETURNING ${GAME_COLUMNS}`, [nextGame.id]);
      await startIfFull(client, updated.rows[0]!);
    }

    await client.query(`UPDATE okey_game_rematch_responses
      SET decision=$3,answered_at=now() WHERE original_game_id=$1 AND user_id=$2`,
    [gameId, userId, nextDecision]);
    const pending = await client.query<{ count: number }>(`SELECT count(*)::int AS count
      FROM okey_game_rematch_responses WHERE original_game_id=$1 AND decision='pending'`, [gameId]);
    if (pending.rows[0]!.count === 0) {
      await client.query(`UPDATE okey_game_rematches SET status='ready' WHERE original_game_id=$1`, [gameId]);
      await client.query(`UPDATE okey_games SET visibility='public'
        WHERE id=$1 AND status='waiting'
          AND (SELECT count(*) FROM okey_game_players WHERE game_id=$1)<4`, [rematch.rows[0].nextGameId]);
    }
    const changed = await client.query<GameRow>(`UPDATE okey_games SET version=version+1,updated_at=now()
      WHERE id=$1 RETURNING ${GAME_COLUMNS}`, [gameId]);
    await publishStateChange(client, gameId);
    await publishStateChange(client, rematch.rows[0].nextGameId);
    return tableState(client, changed.rows[0]!, userId);
  });
}

function scoreOutcome(mode: OkeyMode, playerSeat: number, winnerSeat: number) {
  const won = mode === 'pairs' ? playerSeat % 2 === winnerSeat % 2 : playerSeat === winnerSeat;
  return { won, points: won ? 100 : 0, teamWin: won && mode === 'pairs' };
}

async function settleScores(client: PoolClient, game: GameRow, winnerSeat: number) {
  const players = await client.query<{ seat: number; userId: string }>(
    'SELECT seat,user_id AS "userId" FROM okey_game_players WHERE game_id=$1 ORDER BY seat', [game.id],
  );
  for (const player of players.rows) {
    const outcome = scoreOutcome(game.mode, player.seat, winnerSeat);
    await client.query(`INSERT INTO okey_player_scores(user_id,points,wins,losses,team_wins)
      VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT(user_id) DO UPDATE SET
        points=okey_player_scores.points+EXCLUDED.points,
        wins=okey_player_scores.wins+EXCLUDED.wins,
        losses=okey_player_scores.losses+EXCLUDED.losses,
        team_wins=okey_player_scores.team_wins+EXCLUDED.team_wins,
        updated_at=now()`,
    [player.userId, outcome.points, outcome.won ? 1 : 0, outcome.won ? 0 : 1, outcome.teamWin ? 1 : 0]);
  }
  return players.rows.find((player) => player.seat === winnerSeat)?.userId ?? null;
}

async function persistTurnAction(
  client: PoolClient,
  game: GameRow,
  userId: string,
  result: { state: OkeyRoundState; won: boolean },
) {
  const finished = result.state.phase === 'finished';
  const winnerUserId = result.won && result.state.winnerSeat !== null
    ? await settleScores(client, game, result.state.winnerSeat)
    : null;
  const updated = await client.query<GameRow>(`UPDATE okey_games SET
      state=$2::jsonb,status=$3,winner_user_id=$4,version=version+1,
      updated_at=now(),finished_at=CASE WHEN $3='finished' THEN now() ELSE NULL END
    WHERE id=$1 RETURNING ${GAME_COLUMNS}`,
  [game.id, JSON.stringify(result.state), finished ? 'finished' : 'playing', winnerUserId]);
  await publishStateChange(client, game.id);
  if (winnerUserId) await publishOkeyEvent(client, { gameId: game.id, kind: 'scores_changed' });
  if (finished) await publishOkeyEvent(client, { gameId: game.id, kind: 'chat_clear' });
  return tableState(client, updated.rows[0]!, userId);
}

async function applyAction(
  gameId: string,
  userId: string,
  expectedVersion: number,
  apply: (state: OkeyRoundState, seat: number) => { state: OkeyRoundState; won: boolean } | OkeyRoundState,
) {
  return transaction(async (client) => {
    const { game, seat } = await authorizedGame(client, gameId, userId);
    if (game.status !== 'playing' || !game.state) return fail(409, 'Oyun bu hamleyi kabul etmiyor.', 'okey_conflict');
    if (game.version !== expectedVersion) return fail(409, 'Masa başka bir oyuncuda güncellendi. Son durumu yeniliyorum.', 'okey_conflict');
    let result: { state: OkeyRoundState; won: boolean };
    const state = roundState(game.state)!;
    const now = Date.now();
    if (!state.turnDeadlineAt) state.turnDeadlineAt = new Date(now + OKEY_TURN_DURATION_MS).toISOString();
    try {
      if (Date.parse(state.turnDeadlineAt) <= now) {
        result = autoPlayOkeyTurn(state, undefined, now);
      } else {
        const applied = apply(state, seat);
        result = 'state' in applied ? applied : { state: applied, won: false };
      }
    } catch (error) {
      if (error instanceof OkeyRuleError) return fail(409, error.message, 'okey_conflict');
      throw error;
    }
    return persistTurnAction(client, game, userId, result);
  });
}

export async function autoPlayTimedOkeyTurn(gameId: string, userId: string) {
  return transaction(async (client) => {
    let { game } = await authorizedGame(client, gameId, userId);
    if (game.status !== 'playing' || !game.state) return fail(409, 'Oyun bu hamleyi kabul etmiyor.', 'okey_conflict');
    game = await ensureTurnDeadline(client, game);
    const state = roundState(game.state)!;
    const deadline = state.turnDeadlineAt ? Date.parse(state.turnDeadlineAt) : Number.NaN;
    const now = Date.now();
    if (!Number.isFinite(deadline) || deadline > now) {
      return fail(409, 'Bu sıranın bir dakikalık süresi henüz dolmadı.', 'okey_conflict');
    }
    try {
      return await persistTurnAction(client, game, userId, autoPlayOkeyTurn(state, undefined, now));
    } catch (error) {
      if (error instanceof OkeyRuleError) return fail(409, error.message, 'okey_conflict');
      throw error;
    }
  });
}

export async function processExpiredOkeyTurns() {
  return transaction(async (client) => {
    const legacy = await client.query<GameRow>(`SELECT ${QUALIFIED_GAME_COLUMNS} FROM okey_games g
      WHERE g.status='playing' AND g.state IS NOT NULL
        AND g.state->>'turnSeat' IS NOT NULL AND g.state->>'turnDeadlineAt' IS NULL
      ORDER BY g.updated_at LIMIT 25 FOR UPDATE OF g SKIP LOCKED`);
    for (const game of legacy.rows) await ensureTurnDeadline(client, game);

    const expired = await client.query<GameRow & { turnUserId: string }>(`SELECT ${QUALIFIED_GAME_COLUMNS},
        p.user_id AS "turnUserId"
      FROM okey_games g
      JOIN okey_game_players p
        ON p.game_id=g.id AND p.seat=(g.state->>'turnSeat')::integer
      WHERE g.status='playing' AND g.state IS NOT NULL
        AND g.state->>'turnSeat' IS NOT NULL AND g.state->>'turnDeadlineAt' IS NOT NULL
        AND (g.state->>'turnDeadlineAt')::timestamptz<=now()
      ORDER BY (g.state->>'turnDeadlineAt')::timestamptz,g.updated_at
      LIMIT 25 FOR UPDATE OF g SKIP LOCKED`);
    let processed = 0;
    for (const game of expired.rows) {
      const state = roundState(game.state);
      if (!state || state.turnSeat === null || !state.turnDeadlineAt
        || Date.parse(state.turnDeadlineAt) > Date.now()) continue;
      const result = autoPlayOkeyTurn(state, undefined, Date.now());
      await persistTurnAction(client, game, game.turnUserId, result);
      processed += 1;
    }
    return processed;
  });
}

export function drawOkeyTileForPlayer(
  gameId: string,
  userId: string,
  expectedVersion: number,
  source: 'wall' | 'discard',
) {
  return applyAction(gameId, userId, expectedVersion, (state, seat) => drawOkeyTile(state, seat, source));
}

export function discardOkeyTileForPlayer(gameId: string, userId: string, expectedVersion: number, tileId: string) {
  return applyAction(gameId, userId, expectedVersion,
    (state, seat) => discardOkeyTile(state, seat, tileId));
}

export async function leaveOkeyTable(gameId: string, userId: string) {
  return transaction(async (client) => {
    const { game } = await authorizedGame(client, gameId, userId);
    if (game.status === 'waiting') {
      await client.query('DELETE FROM okey_game_players WHERE game_id=$1 AND user_id=$2', [gameId, userId]);
      const remaining = await client.query<{ userId: string }>(
        'SELECT user_id AS "userId" FROM okey_game_players WHERE game_id=$1 ORDER BY seat LIMIT 1', [gameId],
      );
      const ownerId = remaining.rows[0]?.userId ?? game.ownerId;
      const status = remaining.rows.length ? 'waiting' : 'cancelled';
      const changed = await client.query<GameRow>(`UPDATE okey_games SET owner_id=$2,status=$3,
        version=version+1,updated_at=now() WHERE id=$1 RETURNING ${GAME_COLUMNS}`,
      [gameId, ownerId, status]);
      await publishOkeyEvent(client, { gameId, kind: 'player_left', userId });
      await publishOkeyEvent(client, { gameId, kind: 'chat_clear' });
      await publishStateChange(client, gameId);
      return LeaveOkeyTableResponse.parse({ tableId: gameId, status: changed.rows[0]!.status });
    }
    if (game.status === 'playing') {
      const next = roundState(game.state);
      if (next) {
        next.phase = 'finished';
        next.turnSeat = null;
        next.winnerSeat = null;
        next.drawReason = null;
      }
      const changed = await client.query<GameRow>(`UPDATE okey_games SET status='abandoned',
        state=$2::jsonb,version=version+1,updated_at=now(),finished_at=now()
        WHERE id=$1 RETURNING ${GAME_COLUMNS}`, [gameId, next ? JSON.stringify(next) : null]);
      await publishOkeyEvent(client, { gameId, kind: 'player_left', userId });
      await publishOkeyEvent(client, { gameId, kind: 'chat_clear' });
      await publishStateChange(client, gameId);
      return LeaveOkeyTableResponse.parse({ tableId: gameId, status: changed.rows[0]!.status });
    }
    await publishOkeyEvent(client, { gameId, kind: 'chat_clear' });
    return LeaveOkeyTableResponse.parse({ tableId: gameId, status: game.status });
  });
}

export async function getOkeyScores(userId: string) {
  const found = await pool.query<GamePlayerRow>(`SELECT s.user_id AS "userId",u.nickname,u.avatar,
      s.points,s.wins,s.losses,s.team_wins AS "teamWins",0 AS seat
    FROM okey_player_scores s JOIN community_users u ON u.id=s.user_id
    ORDER BY s.points DESC,s.wins DESC,s.updated_at ASC,u.nickname ASC LIMIT 25`);
  const own = await pool.query<GamePlayerRow>(`SELECT s.user_id AS "userId",u.nickname,u.avatar,
      s.points,s.wins,s.losses,s.team_wins AS "teamWins",0 AS seat
    FROM okey_player_scores s JOIN community_users u ON u.id=s.user_id WHERE s.user_id=$1`, [userId]);
  return GetOkeyScoresResponse.parse({
    items: found.rows.map(scoreEntry),
    mine: own.rows[0] ? scoreEntry(own.rows[0]) : null,
  });
}
