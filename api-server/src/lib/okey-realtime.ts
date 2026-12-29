import type { Server as HttpServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { Server as SocketServer, type Socket } from 'socket.io';
import { z } from 'zod/v4';
import { pool, type PoolClient } from '@workspace/db';
import { allowedOrigin } from './auth-session';
import { digest } from './auth-crypto';
import { PLATFORM_OWNER_IDENTIFIER_HASH } from './platform-owner';
import { logger } from './logger';

const CHANNEL = 'afilli_okey_events';
const GAME_ROOM_PREFIX = 'okey:';
const LOBBY_ROOM = 'okey:lobby';
const SCORES_ROOM = 'okey:scores';
const chatSchema = z.object({
  gameId: z.uuid(),
  text: z.string().max(400).transform((value) =>
    value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()).pipe(z.string().min(1).max(240)),
});

export type OkeyChatMessage = {
  kind?: 'user' | 'system';
  id: string;
  userId: string;
  nickname: string;
  avatar: string | null;
  text: string;
  sentAt: string;
};

export type OkeyRealtimeEvent =
  | { gameId: string; kind: 'changed' }
  | { gameId: string; kind: 'scores_changed' }
  | { gameId: string; kind: 'chat_clear' }
  | { gameId: string; kind: 'player_left'; userId: string }
  | { kind: 'presence_changed'; gameIds?: string[] }
  | { gameId: string; kind: 'chat'; message: OkeyChatMessage };

type OkeySocketData = {
  userId: string;
  sessionHash: string;
  presenceId?: string;
  presenceScope?: string;
  presenceHeartbeat?: NodeJS.Timeout;
  chatLastAt?: number;
  chatWindowAt?: number;
  chatCount?: number;
};

function sessionToken(socket: Socket): string | null {
  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === 'string' && /^[A-Za-z0-9_-]{43}$/.test(authToken)) return authToken;
  const cookie = socket.handshake.headers.cookie?.split(';').map((value) => value.trim())
    .find((value) => value.startsWith('afilli_session='));
  const token = cookie?.slice('afilli_session='.length);
  if (!token) return null;
  try {
    const decoded = decodeURIComponent(token);
    return /^[A-Za-z0-9_-]{43}$/.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

function room(gameId: string) {
  return `${GAME_ROOM_PREFIX}${gameId}`;
}

export async function publishOkeyEvent(client: PoolClient | typeof pool, event: OkeyRealtimeEvent) {
  const payload = JSON.stringify(event);
  if (Buffer.byteLength(payload, 'utf8') > 7000) throw new Error('Okey event is too large.');
  await client.query('SELECT pg_notify($1,$2)', [CHANNEL, payload]);
}

async function presenceGameIds(userId: string, client: PoolClient | typeof pool = pool) {
  const result = await client.query<{ gameId: string }>(`SELECT DISTINCT g.id AS "gameId"
    FROM okey_game_players p
    JOIN okey_games g ON g.id=p.game_id
    WHERE p.user_id=$1 AND g.status IN ('waiting','playing') AND g.expires_at>now()
    ORDER BY g.id`, [userId]);
  return result.rows.map((row) => row.gameId);
}

async function isOnlineInGame(userId: string, gameId: string, client: PoolClient | typeof pool = pool) {
  const result = await client.query<{ online: boolean }>(`SELECT EXISTS (
    SELECT 1 FROM okey_live_connections presence
    JOIN afilli_auth_sessions session
      ON session.token_hash=presence.session_hash AND session.user_id=presence.user_id
    JOIN afilli_auth_accounts account ON account.user_id=session.user_id
    WHERE presence.user_id=$1 AND (presence.scope='lobby' OR presence.scope=$2)
      AND presence.last_seen_at>now()-interval '45 seconds'
      AND session.revoked_at IS NULL AND session.expires_at>now() AND session.access_mode='normal'
      AND account.disabled=false AND (account.email_verified OR account.email_verification_skipped)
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
            WHERE owner.identifier_hash=$3 AND owner.user_id=presence.user_id
          )
      )
  ) AS online`, [userId, gameId, PLATFORM_OWNER_IDENTIFIER_HASH]);
  return result.rows[0]?.online === true;
}

async function publishPresenceChat(client: PoolClient | typeof pool, gameId: string, userId: string, online: boolean) {
  const result = await client.query<{ nickname: string }>(
    'SELECT nickname FROM community_users WHERE id=$1', [userId],
  );
  const nickname = result.rows[0]?.nickname;
  if (!nickname) return;
  await publishOkeyEvent(client, {
    gameId,
    kind: 'chat',
    message: {
      kind: 'system',
      id: randomUUID(),
      userId,
      nickname: '',
      avatar: null,
      text: `${nickname} ${online ? 'çevrimiçi oldu.' : 'çevrimdışı oldu.'}`,
      sentAt: new Date().toISOString(),
    },
  });
}

async function publishPresenceTransitions(client: PoolClient | typeof pool, gameIds: string[], before: Map<string, boolean>, userId: string) {
  const changedGames: string[] = [];
  for (const gameId of gameIds) {
    const wasOnline = before.get(gameId) ?? false;
    const isOnline = await isOnlineInGame(userId, gameId, client);
    if (wasOnline === isOnline) continue;
    changedGames.push(gameId);
    await publishPresenceChat(client, gameId, userId, isOnline);
  }
  await publishOkeyEvent(client, { kind: 'presence_changed', gameIds: changedGames });
}

async function clearPresence(socket: Socket) {
  const data = socket.data as OkeySocketData;
  const presenceId = data.presenceId;
  if (data.presenceHeartbeat) clearInterval(data.presenceHeartbeat);
  data.presenceHeartbeat = undefined;
  data.presenceId = undefined;
  data.presenceScope = undefined;
  if (!presenceId) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`okey-presence:${data.userId}`]);
    const gameIds = await presenceGameIds(data.userId, client);
    const before = new Map<string, boolean>();
    for (const gameId of gameIds) before.set(gameId, await isOnlineInGame(data.userId, gameId, client));
    const removed = await client.query('DELETE FROM okey_live_connections WHERE socket_id=$1', [presenceId]);
    if (removed.rowCount) await publishPresenceTransitions(client, gameIds, before, data.userId);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function setPresenceScope(socket: Socket, scope: string) {
  const data = socket.data as OkeySocketData;
  if (data.presenceScope === scope && data.presenceId) {
    await pool.query(`UPDATE okey_live_connections SET last_seen_at=now()
      WHERE socket_id=$1 AND session_hash=$2`, [data.presenceId, data.sessionHash]);
    return;
  }
  const presenceId = `${process.pid}:${socket.id}`;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`okey-presence:${data.userId}`]);
    const gameIds = await presenceGameIds(data.userId, client);
    const before = new Map<string, boolean>();
    for (const gameId of gameIds) before.set(gameId, await isOnlineInGame(data.userId, gameId, client));
    if (data.presenceId) {
      await client.query('DELETE FROM okey_live_connections WHERE socket_id=$1', [data.presenceId]);
    }
    await client.query(`INSERT INTO okey_live_connections(socket_id,user_id,session_hash,scope,last_seen_at)
      VALUES($1,$2,$3,$4,now())
      ON CONFLICT(socket_id) DO UPDATE SET
        user_id=EXCLUDED.user_id,session_hash=EXCLUDED.session_hash,scope=EXCLUDED.scope,last_seen_at=now()`,
    [presenceId, data.userId, data.sessionHash, scope]);
    await publishPresenceTransitions(client, gameIds, before, data.userId);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  if (data.presenceHeartbeat) clearInterval(data.presenceHeartbeat);
  data.presenceId = presenceId;
  data.presenceScope = scope;
  data.presenceHeartbeat = setInterval(() => {
    void pool.query(`UPDATE okey_live_connections SET last_seen_at=now()
      WHERE socket_id=$1 AND session_hash=$2`, [presenceId, data.sessionHash]).catch(() => undefined);
  }, 15_000);
  data.presenceHeartbeat.unref();
}

async function joinPresenceScope(socket: Socket, scope: string) {
  const targetRoom = scope === 'lobby' ? LOBBY_ROOM : room(scope);
  for (const joined of [...socket.rooms]) {
    if ((joined === LOBBY_ROOM || joined.startsWith(GAME_ROOM_PREFIX)) && joined !== targetRoom) {
      await socket.leave(joined);
    }
  }
  await socket.join(targetRoom);
  await setPresenceScope(socket, scope);
}

async function isAllowedSocketSession(socket: Socket, gameId: string, chatOnly = false) {
  const data = socket.data as OkeySocketData;
  const result = await pool.query<{ nickname: string; avatar: string | null }>(`SELECT u.nickname,u.avatar
    FROM okey_game_players p
    JOIN okey_games g ON g.id=p.game_id
    JOIN community_users u ON u.id=p.user_id
    JOIN afilli_auth_accounts a ON a.user_id=p.user_id
    JOIN afilli_auth_sessions s ON s.user_id=p.user_id
    WHERE p.game_id=$1 AND p.user_id=$2 AND s.token_hash=$3 AND s.revoked_at IS NULL
      AND s.expires_at>now() AND s.access_mode='normal' AND a.disabled=false
      AND (a.email_verified OR a.email_verification_skipped)
      AND (NOT $4 OR g.status IN ('waiting','playing'))
      AND (s.parent_session_hash IS NULL OR EXISTS (
        SELECT 1 FROM afilli_auth_sessions parent
        WHERE parent.token_hash=s.parent_session_hash AND parent.user_id=s.user_id
          AND parent.revoked_at IS NULL AND parent.expires_at>now()
      ))
      AND NOT EXISTS (
        SELECT 1 FROM afilli_account_restrictions r
        WHERE r.user_id=p.user_id AND r.restriction_type='ban' AND r.ended_at IS NULL
          AND (r.expires_at IS NULL OR r.expires_at>clock_timestamp())
          AND NOT EXISTS(SELECT 1 FROM admin_bootstrap_grants owner
            WHERE owner.identifier_hash=$5 AND owner.user_id=p.user_id)
      )
    LIMIT 1`, [gameId, data.userId, data.sessionHash, chatOnly, PLATFORM_OWNER_IDENTIFIER_HASH]);
  return result.rows[0] ?? null;
}

function parseEvent(payload: string): OkeyRealtimeEvent | null {
  try {
    const value = JSON.parse(payload) as OkeyRealtimeEvent;
    if (value && value.kind === 'presence_changed') {
      if (value.gameIds !== undefined
        && (!Array.isArray(value.gameIds) || value.gameIds.some((gameId) =>
          typeof gameId !== 'string' || !/^[0-9a-f-]{36}$/i.test(gameId)))) return null;
      return value;
    }
    if (!value || typeof value.gameId !== 'string' || !/^[0-9a-f-]{36}$/i.test(value.gameId)) return null;
    if (value.kind === 'changed' || value.kind === 'scores_changed' || value.kind === 'chat_clear') return value;
    if (value.kind === 'player_left' && typeof value.userId === 'string') return value;
    if (value.kind === 'chat' && value.message && typeof value.message.text === 'string') return value;
    return null;
  } catch {
    return null;
  }
}

function handleEvent(io: SocketServer, payload: string) {
  const event = parseEvent(payload);
  if (!event) return;
  if (event.kind === 'presence_changed') {
    io.to(SCORES_ROOM).emit('okey:presence:changed');
    io.to(LOBBY_ROOM).emit('okey:lobby:changed');
    for (const gameId of event.gameIds ?? []) {
      io.to(room(gameId)).emit('okey:presence:changed', { gameId });
    }
    return;
  }
  if (event.kind === 'scores_changed') {
    io.to(SCORES_ROOM).emit('okey:scores:changed');
    return;
  }
  const targetRoom = room(event.gameId);
  if (event.kind === 'changed') {
    io.to(targetRoom).emit('okey:changed', { gameId: event.gameId });
    io.to(LOBBY_ROOM).emit('okey:lobby:changed');
    return;
  }
  if (event.kind === 'chat_clear') {
    io.to(targetRoom).emit('okey:chat:clear', { gameId: event.gameId });
    return;
  }
  if (event.kind === 'player_left') {
    for (const socket of io.sockets.sockets.values()) {
      const data = socket.data as OkeySocketData;
      if (data.userId === event.userId && socket.rooms.has(targetRoom)) {
        void socket.leave(targetRoom);
        if (data.presenceScope === event.gameId) void clearPresence(socket).catch(() => undefined);
      }
    }
    io.to(targetRoom).emit('okey:playerLeft', { gameId: event.gameId, userId: event.userId });
    io.to(targetRoom).emit('okey:changed', { gameId: event.gameId });
    io.to(LOBBY_ROOM).emit('okey:lobby:changed');
    void pool.query<{ nickname: string }>('SELECT nickname FROM community_users WHERE id=$1', [event.userId])
      .then((result) => {
        const nickname = result.rows[0]?.nickname;
        if (!nickname) return;
        io.to(targetRoom).emit('okey:chat', {
          kind: 'system',
          id: randomUUID(),
          userId: event.userId,
          nickname: '',
          avatar: null,
          text: `${nickname} masadan ayrıldı.`,
          sentAt: new Date().toISOString(),
        } satisfies OkeyChatMessage);
      }).catch(() => undefined);
    return;
  }
  io.to(targetRoom).emit('okey:chat', event.message);
}

export function attachOkeySocketServer(server: HttpServer) {
  const io = new SocketServer(server, {
    path: '/api/okey-socket.io',
    cors: {
      credentials: true,
      origin(origin, callback) {
        callback(null, !origin || allowedOrigin(origin));
      },
    },
    serveClient: false,
    transports: ['websocket', 'polling'],
  });
  let listener: PoolClient | null = null;
  let connectionPromise: Promise<void> | null = null;
  let closed = false;
  let retryTimer: NodeJS.Timeout | null = null;

  const scheduleListener = () => {
    if (closed || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void startListener();
    }, 1500);
    retryTimer.unref();
  };

  const startListener = async (): Promise<void> => {
    if (closed || listener) return;
    if (connectionPromise) return connectionPromise;
    connectionPromise = (async () => {
      let client: PoolClient | null = null;
      try {
        client = await pool.connect();
        await client.query(`LISTEN ${CHANNEL}`);
        if (closed) {
          await client.query(`UNLISTEN ${CHANNEL}`).catch(() => undefined);
          client.release();
          client = null;
          return;
        }
        listener = client;
        client.on('notification', (notification) => {
          if (notification.channel === CHANNEL && notification.payload) handleEvent(io, notification.payload);
        });
        client.on('error', (error) => {
          logger.warn({ errorType: error.name }, 'Okey realtime listener connection closed');
          if (listener === client) {
            listener = null;
            client?.release(true);
            scheduleListener();
          }
        });
        client.on('end', () => {
          if (listener === client) {
            listener = null;
            scheduleListener();
          }
        });
      } catch (error) {
        if (client) client.release(true);
        logger.warn({ errorType: error instanceof Error ? error.name : 'Unknown' }, 'Okey realtime listener could not start');
        scheduleListener();
      }
    })();
    try {
      await connectionPromise;
    } finally {
      connectionPromise = null;
    }
  };
  void startListener();

  io.use(async (socket, next) => {
    const origin = socket.handshake.headers.origin;
    if (origin && !allowedOrigin(origin)) return next(new Error('origin_not_allowed'));
    const token = sessionToken(socket);
    if (!token) return next(new Error('unauthorized'));
    try {
      const session = await pool.query<{ userId: string }>(`SELECT s.user_id AS "userId"
        FROM afilli_auth_sessions s
        JOIN afilli_auth_accounts a ON a.user_id=s.user_id
        WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now()
          AND s.access_mode='normal' AND a.disabled=false
          AND (a.email_verified OR a.email_verification_skipped)
          AND (s.parent_session_hash IS NULL OR EXISTS (
            SELECT 1 FROM afilli_auth_sessions parent
            WHERE parent.token_hash=s.parent_session_hash AND parent.user_id=s.user_id
              AND parent.revoked_at IS NULL AND parent.expires_at>now()
          ))
          AND NOT EXISTS (
            SELECT 1 FROM afilli_account_restrictions r
            WHERE r.user_id=s.user_id AND r.restriction_type='ban' AND r.ended_at IS NULL
              AND (r.expires_at IS NULL OR r.expires_at>clock_timestamp())
              AND NOT EXISTS(SELECT 1 FROM admin_bootstrap_grants owner
                WHERE owner.identifier_hash=$2 AND owner.user_id=s.user_id)
          )
        LIMIT 1`, [digest(token), PLATFORM_OWNER_IDENTIFIER_HASH]);
      const userId = session.rows[0]?.userId;
      if (!userId) return next(new Error('unauthorized'));
      const data = socket.data as OkeySocketData;
      data.userId = userId;
      data.sessionHash = digest(token);
      next();
    } catch {
      next(new Error('authentication_unavailable'));
    }
  });

  io.on('connection', (socket) => {
    void socket.join(SCORES_ROOM);
    socket.on('okey:lobby:join', async (_input: unknown, acknowledge?: (result: { ok: boolean; error?: string }) => void) => {
      try {
        await startListener();
        if (!listener) {
          acknowledge?.({ ok: false, error: 'Anlık bağlantı kurulamadı. Yeniden dene.' });
          return;
        }
        await joinPresenceScope(socket, 'lobby');
        socket.emit('okey:lobby:changed');
        acknowledge?.({ ok: true });
      } catch {
        acknowledge?.({ ok: false, error: 'Okey salonuna bağlanılamadı. Yeniden dene.' });
      }
    });
    socket.on('okey:lobby:leave', async (_input: unknown, acknowledge?: (result: { ok: boolean }) => void) => {
      await socket.leave(LOBBY_ROOM);
      if ((socket.data as OkeySocketData).presenceScope === 'lobby') {
        await clearPresence(socket).catch(() => undefined);
      }
      acknowledge?.({ ok: true });
    });
    socket.on('okey:join', async (input: unknown, acknowledge?: (result: { ok: boolean; error?: string }) => void) => {
      const gameId = typeof input === 'object' && input !== null
        ? (input as { gameId?: unknown }).gameId : null;
      if (typeof gameId !== 'string' || !/^[0-9a-f-]{36}$/i.test(gameId)) {
        acknowledge?.({ ok: false, error: 'Geçersiz masa.' });
        return;
      }
      try {
        await startListener();
        if (!listener) {
          acknowledge?.({ ok: false, error: 'Anlık bağlantı kurulamadı. Yeniden dene.' });
          return;
        }
        if (!await isAllowedSocketSession(socket, gameId)) {
          acknowledge?.({ ok: false, error: 'Bu masaya erişimin yok.' });
          return;
        }
        await joinPresenceScope(socket, gameId);
        socket.emit('okey:changed', { gameId });
        acknowledge?.({ ok: true });
      } catch {
        acknowledge?.({ ok: false, error: 'Masaya bağlanılamadı. Yeniden dene.' });
      }
    });

    socket.on('okey:chat:send', async (input: unknown, acknowledge?: (result: { ok: boolean; error?: string }) => void) => {
      const parsed = chatSchema.safeParse(input);
      if (!parsed.success) {
        acknowledge?.({ ok: false, error: 'Mesajı 1–240 karakter arasında yaz.' });
        return;
      }
      const { gameId, text } = parsed.data;
      const targetRoom = room(gameId);
      if (!socket.rooms.has(targetRoom)) {
        acknowledge?.({ ok: false, error: 'Önce Okey masasına bağlan.' });
        return;
      }
      const data = socket.data as OkeySocketData;
      const now = Date.now();
      if (data.chatLastAt && now - data.chatLastAt < 650) {
        acknowledge?.({ ok: false, error: 'Biraz bekleyip yeniden gönder.' });
        return;
      }
      if (!data.chatWindowAt || now - data.chatWindowAt >= 15_000) {
        data.chatWindowAt = now;
        data.chatCount = 0;
      }
      if ((data.chatCount ?? 0) >= 8) {
        acknowledge?.({ ok: false, error: 'Kısa süre içinde çok mesaj gönderdin.' });
        return;
      }
      try {
        const player = await isAllowedSocketSession(socket, gameId, true);
        if (!player) {
          await socket.leave(targetRoom);
          acknowledge?.({ ok: false, error: 'Bu masaya erişimin artık yok.' });
          return;
        }
        data.chatLastAt = now;
        data.chatCount = (data.chatCount ?? 0) + 1;
        await publishOkeyEvent(pool, {
          gameId,
          kind: 'chat',
          message: {
            id: randomUUID(),
            userId: data.userId,
            nickname: player.nickname,
            avatar: player.avatar,
            text,
            sentAt: new Date().toISOString(),
          },
        });
        acknowledge?.({ ok: true });
      } catch {
        acknowledge?.({ ok: false, error: 'Mesaj gönderilemedi. Yeniden dene.' });
      }
    });

    socket.on('okey:leave', async (input: unknown, acknowledge?: (result: { ok: boolean }) => void) => {
      const gameId = typeof input === 'object' && input !== null
        ? (input as { gameId?: unknown }).gameId : null;
      if (typeof gameId !== 'string' || !socket.rooms.has(room(gameId))) {
        acknowledge?.({ ok: true });
        return;
      }
      await socket.leave(room(gameId));
      if ((socket.data as OkeySocketData).presenceScope === gameId) {
        await clearPresence(socket).catch(() => undefined);
      }
      void publishOkeyEvent(pool, { gameId, kind: 'chat_clear' }).catch(() => undefined);
      acknowledge?.({ ok: true });
    });

    socket.on('disconnecting', () => {
      const games = [...socket.rooms].filter((entry) => entry.startsWith(GAME_ROOM_PREFIX))
        .map((entry) => entry.slice(GAME_ROOM_PREFIX.length));
      void clearPresence(socket).catch(() => undefined);
      for (const gameId of games) {
        void publishOkeyEvent(pool, { gameId, kind: 'chat_clear' }).catch(() => undefined);
      }
    });
  });

  server.once('close', () => {
    closed = true;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    const current = listener;
    listener = null;
    if (current) {
      void current.query(`UNLISTEN ${CHANNEL}`).catch(() => undefined).finally(() => current.release());
    }
  });
  return io;
}

