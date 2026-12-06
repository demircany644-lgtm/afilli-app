import type { Request } from 'express';
import { pool } from '@workspace/db';
import { authenticatedUserId } from './auth-session';
import { digest } from './auth-crypto';
import { fail, requirePerson } from './community';

export const WRITER_CHAT_GUEST_HEADER = 'X-Afilli-Chat-Guest';

export function isWriterChatGuestRequest(req: Request) {
  return !authenticatedUserId(req) && !!req.header(WRITER_CHAT_GUEST_HEADER);
}

export function isWriterChatGuestRouteAllowed(req: Pick<Request, 'method' | 'path'>) {
  if (req.method === 'GET' && [
    '/community-chat/state', '/community-chat/rooms', '/community-chat/settings',
    '/community-chat/preferences', '/community-chat/room-payment-settings',
    '/community-chat/online', '/community-chat/messages', '/community-chat/changes', '/community-chat-events',
    '/conversations',
  ].includes(req.path)) return true;
  if (req.method === 'POST' && [
    '/community-chat/messages', '/community-chat/uploads', '/conversations',
  ].includes(req.path)) return true;
  if (req.method === 'PUT' && req.path === '/community-chat/preferences') return true;
  if (req.method === 'POST' && /^\/community-chat\/uploads\/[0-9a-f-]{36}\/complete$/.test(req.path)) return true;
  if (req.method === 'GET' && /^\/community-chat\/media\/[0-9a-f-]{36}$/.test(req.path)) return true;
  return /^\/conversations\/[0-9a-f-]{36}(?:\/(?:messages|changes|sync|block|read|typing))?(?:\/messages\/[0-9a-f-]{36})?$/.test(req.path)
    && (
      req.method === 'GET'
        && /^\/conversations\/[0-9a-f-]{36}(?:\/(?:messages|changes|sync))?$/.test(req.path)
      || req.method === 'DELETE'
        && /^\/conversations\/[0-9a-f-]{36}(?:\/messages\/[0-9a-f-]{36})?$/.test(req.path)
      || req.method === 'PUT'
        && /^\/conversations\/[0-9a-f-]{36}\/(?:block|read|typing)$/.test(req.path)
      || req.method === 'POST'
        && /^\/conversations\/[0-9a-f-]{36}\/messages$/.test(req.path)
    );
}

export async function requireWriterChatPerson(req: Request) {
  const accountId = authenticatedUserId(req);
  const token = req.header(WRITER_CHAT_GUEST_HEADER);
  if (accountId || !token) return requirePerson(req);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return fail(401, 'Misafir sohbet oturumu geçersiz.');
  if (!isWriterChatGuestRouteAllowed(req)) return fail(403, 'Misafir oturumu bu işlem için kullanılamaz.');
  const found = await pool.query<{ id: string; nickname: string; avatar: string | null }>(
    `SELECT u.id,u.nickname,u.avatar FROM community_chat_guest_sessions s
     JOIN community_users u ON u.id=s.user_id
     WHERE s.token_hash=$1 AND s.expires_at>now()`,
    [digest(token)],
  );
  const person = found.rows[0];
  if (!person) return fail(401, 'Misafir sohbet oturumu sona erdi. Yazar Sohbeti’ni yeniden aç.');
  const assertedActor = req.header('X-Afilli-Actor');
  if (assertedActor && assertedActor !== person.id) return fail(401, 'Misafir oturumu bu kullanıcıya ait değil.');
  await pool.query('UPDATE community_users SET presence_active=true,last_seen=clock_timestamp() WHERE id=$1', [person.id]);
  return person;
}
