import { createHash } from 'node:crypto';
import { pool, type PoolClient } from '@workspace/db';
import { fail, transaction } from './community';
import { isPlatformOwner } from './platform-owner';
import { publishOkeyEvent } from './okey-realtime';
import {
  DEFAULT_LEAGUE_THRESHOLDS,
  isOkeyLeagueUnlocked,
  isOkeyLeagueThresholdsValid,
  leagueForPoints,
  OKEY_LEAGUES,
  type LeagueThresholds,
  type OkeyLeagueId,
} from './okey-league-policy';

const OKEY_TEST_OWNER_PREFIX = 'afilli-okey-test-owner-v1:';

export function okeyTestOwnerIdentifierHash(userId: string) {
  return createHash('sha256').update(`${OKEY_TEST_OWNER_PREFIX}${userId}`).digest('hex');
}

async function isOkeyPlatformOwner(userId: string) {
  if (await isPlatformOwner(pool, userId)) return true;
  if (process.env.NODE_ENV !== 'development' || process.env.REPLIT_DEPLOYMENT === '1') return false;

  const testGrant = await pool.query(
    `SELECT 1 FROM admin_bootstrap_grants WHERE identifier_hash=$1 AND user_id=$2`,
    [okeyTestOwnerIdentifierHash(userId), userId],
  );
  return Boolean(testGrant.rows[0]);
}

export async function getOkeyAccess(userId: string) {
  const [score, settings, vip, owner] = await Promise.all([
    pool.query<{ points: number }>(
      'SELECT points FROM okey_player_scores WHERE user_id=$1',
      [userId],
    ),
    pool.query<LeagueThresholds>(
      `SELECT novice_max AS "noviceMax",rookie_max AS "rookieMax",master_max AS "masterMax"
       FROM okey_league_settings WHERE id=1`,
    ),
    pool.query<{ expiresAt: Date | null }>(
      `SELECT expires_at AS "expiresAt" FROM okey_vip_memberships
       WHERE user_id=$1 AND starts_at<=now() AND (expires_at IS NULL OR expires_at>now())`,
      [userId],
    ),
    isOkeyPlatformOwner(userId),
  ]);
  const points = score.rows[0]?.points ?? 0;
  const thresholds = settings.rows[0] ?? DEFAULT_LEAGUE_THRESHOLDS;
  const currentLeague = leagueForPoints(points, thresholds);
  const vipExpiresAt = vip.rows[0]?.expiresAt ?? null;
  const isVip = vip.rows.length > 0;

  return {
    points,
    currentLeague,
    isVip,
    vipExpiresAt: vipExpiresAt?.toISOString() ?? null,
    isPlatformOwner: owner,
    thresholds,
    leagues: OKEY_LEAGUES.map((league) => ({
      ...league,
      unlocked: isOkeyLeagueUnlocked(currentLeague, league.id, isVip),
    })),
  };
}

export async function getOkeyLeagueRanking(userId: string, leagueId: string) {
  if (!OKEY_LEAGUES.some((league) => league.id === leagueId)) {
    return fail(404, 'Okey ligi bulunamadı.');
  }
  const access = await getOkeyAccess(userId);
  const league = access.leagues.find((item) => item.id === leagueId);
  if (!league?.unlocked) {
    return fail(403, 'Bu lige erişmek için puanını yükselt veya Okey VIP üyeliği al.');
  }

  const bounds: Record<OkeyLeagueId, [number, number | null]> = {
    acemiler: [0, access.thresholds.noviceMax],
    caylaklar: [access.thresholds.noviceMax + 1, access.thresholds.rookieMax],
    ustalar: [access.thresholds.rookieMax + 1, access.thresholds.masterMax],
    profesyoneller: [access.thresholds.masterMax + 1, null],
  };
  const [minimum, maximum] = bounds[leagueId as OkeyLeagueId];
  const result = await pool.query<{
    userId: string;
    nickname: string;
    avatar: string | null;
    points: number;
    wins: number;
    losses: number;
    teamWins: number;
  }>(
    `SELECT s.user_id AS "userId",u.nickname,u.avatar,s.points,s.wins,s.losses,
            s.team_wins AS "teamWins"
     FROM okey_player_scores s
     JOIN community_users u ON u.id=s.user_id
     WHERE s.points >= $1 AND ($2::int IS NULL OR s.points <= $2)
     ORDER BY s.points DESC,s.wins DESC,s.updated_at ASC,u.nickname ASC
     LIMIT 100`,
    [minimum, maximum],
  );
  return { league, items: result.rows, access };
}

export async function getOkeyAdminOverview(actorId: string) {
  if (!(await isOkeyPlatformOwner(actorId))) {
    return fail(403, 'Okey yönetimi yalnızca platform sahibine açıktır.');
  }
  const [stats, settings, vip, audit] = await Promise.all([
    pool.query<{ players: number; activeTables: number; gamesToday: number }>(
      `SELECT
        (SELECT count(*)::int FROM okey_player_scores) AS players,
        (SELECT count(*)::int FROM okey_games WHERE status IN ('waiting','playing')) AS "activeTables",
        (SELECT count(*)::int FROM okey_games WHERE created_at>=date_trunc('day',now())) AS "gamesToday"`,
    ),
    pool.query<LeagueThresholds>(
      `SELECT novice_max AS "noviceMax",rookie_max AS "rookieMax",master_max AS "masterMax"
       FROM okey_league_settings WHERE id=1`,
    ),
    pool.query<{ userId: string; nickname: string; startsAt: Date; expiresAt: Date | null }>(
      `SELECT v.user_id AS "userId",u.nickname,v.starts_at AS "startsAt",v.expires_at AS "expiresAt"
       FROM okey_vip_memberships v
       JOIN community_users u ON u.id=v.user_id
       WHERE v.starts_at<=now() AND (v.expires_at IS NULL OR v.expires_at>now())
       ORDER BY v.created_at DESC LIMIT 100`,
    ),
    pool.query<{
      id: string;
      action: string;
      actorId: string;
      actorNickname: string | null;
      targetUserId: string | null;
      targetNickname: string | null;
      details: Record<string, unknown>;
      createdAt: Date;
    }>(
      `SELECT a.id,a.action,a.actor_id AS "actorId",actor.nickname AS "actorNickname",
              a.target_user_id AS "targetUserId",u.nickname AS "targetNickname",
              a.details,a.created_at AS "createdAt"
       FROM okey_admin_audit a
       LEFT JOIN community_users actor ON actor.id=a.actor_id
       LEFT JOIN community_users u ON u.id=a.target_user_id
       ORDER BY a.created_at DESC LIMIT 30`,
    ),
  ]);
  return {
    stats: stats.rows[0] ?? { players: 0, activeTables: 0, gamesToday: 0 },
    thresholds: settings.rows[0] ?? DEFAULT_LEAGUE_THRESHOLDS,
    vipMembers: vip.rows,
    audit: audit.rows,
  };
}

export async function updateOkeyLeagueThresholds(
  actorId: string,
  noviceMax: number,
  rookieMax: number,
  masterMax: number,
) {
  if (!(await isOkeyPlatformOwner(actorId))) {
    return fail(403, 'Bu işlem için platform sahibi yetkisi gerekir.');
  }
  if (!isOkeyLeagueThresholdsValid({ noviceMax, rookieMax, masterMax })) {
    return fail(400, 'Lig puan sınırları geçerli ve artan sırada olmalıdır.');
  }
  await transaction(async (client) => {
    await client.query(
      `INSERT INTO okey_league_settings(id,novice_max,rookie_max,master_max,updated_by,updated_at)
       VALUES (1,$1,$2,$3,$4,now())
       ON CONFLICT (id) DO UPDATE SET
         novice_max=EXCLUDED.novice_max,rookie_max=EXCLUDED.rookie_max,
         master_max=EXCLUDED.master_max,updated_by=EXCLUDED.updated_by,updated_at=now()`,
      [noviceMax, rookieMax, masterMax, actorId],
    );
    await client.query(
      `INSERT INTO okey_admin_audit(actor_id,action,details)
       VALUES ($1,'league_thresholds_updated',$2::jsonb)`,
      [actorId, JSON.stringify({ noviceMax, rookieMax, masterMax })],
    );
  });
  return { noviceMax, rookieMax, masterMax };
}

export async function grantOkeyVip(actorId: string, userId: string, days: number | null) {
  if (!(await isOkeyPlatformOwner(actorId))) {
    return fail(403, 'Bu işlem için platform sahibi yetkisi gerekir.');
  }
  if (days !== null && (!Number.isSafeInteger(days) || days < 1 || days > 3650)) {
    return fail(400, 'VIP süresi 1–3650 gün arasında olmalıdır.');
  }

  return transaction(async (client) => {
    const target = await client.query('SELECT id FROM community_users WHERE id=$1', [userId]);
    if (!target.rows[0]) return fail(404, 'Kullanıcı bulunamadı.');
    const result = await client.query<{ userId: string; expiresAt: Date | null }>(
      `INSERT INTO okey_vip_memberships(user_id,starts_at,expires_at,source,created_by)
       VALUES ($1,now(),CASE WHEN $2::int IS NULL THEN NULL ELSE now()+($2::int*interval '1 day') END,'admin',$3)
       ON CONFLICT(user_id) DO UPDATE SET
         starts_at=now(),expires_at=EXCLUDED.expires_at,source='admin',
         created_by=EXCLUDED.created_by,created_at=now()
       RETURNING user_id AS "userId",expires_at AS "expiresAt"`,
      [userId, days, actorId],
    );
    const member = result.rows[0];
    if (!member) return fail(404, 'Kullanıcı bulunamadı.');
    await client.query(
      `INSERT INTO okey_admin_audit(actor_id,action,target_user_id,details)
       VALUES ($1,'vip_granted',$2,$3::jsonb)`,
      [actorId, userId, JSON.stringify({ days })],
    );
    return { userId: member.userId, expiresAt: member.expiresAt?.toISOString() ?? null };
  });
}

export async function kickOkeyTablePlayer(actorId: string, gameId: string, targetUserId: string) {
  return transaction(async (client: PoolClient) => {
    const game = await client.query<{ ownerId: string; status: string }>(
      'SELECT owner_id AS "ownerId",status FROM okey_games WHERE id=$1 FOR UPDATE',
      [gameId],
    );
    const row = game.rows[0];
    if (!row) return fail(404, 'Okey masası bulunamadı.');
    if (row.ownerId !== actorId) return fail(403, 'Yalnızca masayı açan kişi oyuncu çıkarabilir.');
    if (row.status !== 'waiting') {
      return fail(409, 'Oyuncu yalnızca oyun başlamadan önce masadan çıkarılabilir.');
    }
    if (targetUserId === actorId) {
      return fail(400, 'Masa sahibi kendisini çıkaramaz; masadan ayrılmalıdır.');
    }
    const removed = await client.query(
      'DELETE FROM okey_game_players WHERE game_id=$1 AND user_id=$2 RETURNING user_id',
      [gameId, targetUserId],
    );
    if (!removed.rowCount) return fail(404, 'Bu oyuncu masada bulunmuyor.');
    await client.query(
      'UPDATE okey_games SET version=version+1,updated_at=now() WHERE id=$1',
      [gameId],
    );
    await client.query(
      `INSERT INTO okey_admin_audit(actor_id,action,target_user_id,game_id,details)
       VALUES ($1,'table_player_kicked',$2,$3,$4::jsonb)`,
      [actorId, targetUserId, gameId, JSON.stringify({ source: 'table_owner' })],
    );
    await publishOkeyEvent(client, { gameId, kind: 'player_left', userId: targetUserId });
    await publishOkeyEvent(client, { gameId, kind: 'changed' });
    return { tableId: gameId, removedUserId: targetUserId };
  });
}
