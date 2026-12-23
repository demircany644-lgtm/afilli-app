import type { Server as HttpServer } from 'node:http';
import { Server as SocketServer, type Socket } from 'socket.io';
import { pool } from '@workspace/db';
import { allowedOrigin } from './auth-session';
import { digest } from './auth-crypto';
import { PLATFORM_OWNER_IDENTIFIER_HASH } from './platform-owner';
import type { AccountThemeSettings } from '@workspace/afilli-theme';

type ThemeSocketData = { userId: string };
let io: SocketServer | null = null;

function sessionToken(socket: Socket): string | null {
  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === 'string' && /^[A-Za-z0-9_-]{43}$/.test(authToken)) return authToken;
  const cookie = socket.handshake.headers.cookie?.split(';').map(value => value.trim())
    .find(value => value.startsWith('afilli_session='));
  const token = cookie?.slice('afilli_session='.length);
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? decodeURIComponent(token) : null;
}

export function attachThemeSocketServer(server: HttpServer) {
  io = new SocketServer(server, {
    path: '/api/theme-socket.io',
    cors: {
      credentials: true,
      origin(origin, callback) {
        callback(null, !origin || allowedOrigin(origin));
      },
    },
    serveClient: false,
    transports: ['websocket', 'polling'],
  });

  io.use(async (socket, next) => {
    const origin = socket.handshake.headers.origin;
    if (origin && !allowedOrigin(origin)) return next(new Error('origin_not_allowed'));
    const token = sessionToken(socket);
    if (!token) return next(new Error('unauthorized'));
    try {
      const result = await pool.query<{ user_id: string }>(`SELECT s.user_id
        FROM afilli_auth_sessions s
        JOIN afilli_auth_accounts a ON a.user_id=s.user_id
        WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now()
          AND s.access_mode='normal' AND a.disabled=false
          AND (a.email_verified OR a.email_verification_skipped)
          AND NOT EXISTS (
            SELECT 1 FROM afilli_account_restrictions r
            WHERE r.user_id=s.user_id AND r.restriction_type='ban' AND r.ended_at IS NULL
              AND (r.expires_at IS NULL OR r.expires_at>clock_timestamp())
              AND NOT EXISTS(SELECT 1 FROM admin_bootstrap_grants owner
                WHERE owner.identifier_hash=$2 AND owner.user_id=s.user_id)
          )
          AND (s.parent_session_hash IS NULL OR EXISTS (
            SELECT 1 FROM afilli_auth_sessions parent
            WHERE parent.token_hash=s.parent_session_hash AND parent.user_id=s.user_id
              AND parent.revoked_at IS NULL AND parent.expires_at>now()
          ))
        LIMIT 1`, [digest(token), PLATFORM_OWNER_IDENTIFIER_HASH]);
      const userId = result.rows[0]?.user_id;
      if (!userId) return next(new Error('unauthorized'));
      (socket.data as ThemeSocketData).userId = userId;
      next();
    } catch {
      next(new Error('authentication_unavailable'));
    }
  });

  io.on('connection', socket => {
    const userId = (socket.data as ThemeSocketData).userId;
    void socket.join(`theme:${userId}`);
  });
  return io;
}

export function emitUserThemeUpdated(userId: string, themeSettings: AccountThemeSettings) {
  io?.to(`theme:${userId}`).emit('theme:updated', {
    userId,
    themeSettings,
    updatedAt: themeSettings.updatedAt,
  });
}

