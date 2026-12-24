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
const SCORES_ROOM = 'okey:scores';
const chatSchema = z.object({
  gameId: z.uuid(),
  text: z.string().max(400).transform((value) =>
    value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()).pipe(z.string().min(1).max(240)),
});

export type OkeyChatMessage = {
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
  | { gameId: string; kind: 'member_removed'; userId: string }
  | { gameId: string; kind: 'chat'; message: OkeyChatMessage };

type OkeySocketData = { userId: string; sessionHash: string; chatLastAt?: number; chatWindowAt?: number; chatCount?: number };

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
    if (!value || typeof value.gameId !== 'string' || !/^[0-9a-f-]{36}$/i.test(value.gameId)) return null;
    if (value.kind === 'changed' || value.kind === 'scores_changed' || value.kind === 'chat_clear') return value;
    if (value.kind === 'member_removed' && typeof value.userId === 'string') return value;
    if (value.kind === 'chat' && value.message && typeof value.message.text === 'string') return value;
    return null;
  } catch {
    return null;
  }
}

function handleEvent(io: SocketServer, payload: string) {
  const event = parseEvent(payload);
  if (!event) return;
  if (event.kind === 'scores_changed') {
    io.to(SCORES_ROOM).emit('okey:scores:changed');
    return;
  }
  const targetRoom = room(event.gameId);
  if (event.kind === 'changed') {
    io.to(targetRoom).emit('okey:changed', { gameId: event.gameId });
    return;
  }
  if (event.kind === 'chat_clear') {
    io.to(targetRoom).emit('okey:chat:clear', { gameId: event.gameId });
    return;
  }
  if (event.kind === 'member_removed') {
    for (const socket of io.sockets.sockets.values()) {
      if ((socket.data as OkeySocketData).userId === event.userId) void socket.leave(targetRoom);
    }
    io.to(targetRoom).emit('okey:changed', { gameId: event.gameId });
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
        await socket.join(room(gameId));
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
      void publishOkeyEvent(pool, { gameId, kind: 'chat_clear' }).catch(() => undefined);
      acknowledge?.({ ok: true });
    });

    socket.on('disconnecting', () => {
      const games = [...socket.rooms].filter((entry) => entry.startsWith(GAME_ROOM_PREFIX))
        .map((entry) => entry.slice(GAME_ROOM_PREFIX.length));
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

