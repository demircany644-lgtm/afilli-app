import type { Request, Response } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { pool, COMMUNITY_CHAT_SHARED_ROOM_ID, type PoolClient } from '@workspace/db';
import { AFILLI_BOT_ID, afilliBotWelcomeMessage } from './afilli-bot-identity';
import { authorizeAfilliBotCapability } from './afilli-bot-policy';
import { digest } from './auth-crypto';
import { requestToken } from './auth-session';
import { CommunityError, fail, transaction, uuid, type Transaction } from './community';
import { requireRoomAccess } from './chat-room-access';
import { logger } from './logger';
import { isWriterChatGuestRequest, requireWriterChatPerson, WRITER_CHAT_GUEST_HEADER } from './writer-chat-guest-auth';

type CommunityChatEvent = 'sync' | 'settings' | 'state' | 'rooms' | 'appearance' | 'private' | 'presence' | 'room_closed' | 'room_archived' | 'room_deleted';
type MemberPresenceKind = 'member_joined' | 'member_left';
type MemberPresenceNotice = {
  kind: MemberPresenceKind;
  eventId: string;
  roomId: string;
  userId: string;
  nickname: string;
};
type EventListener = (event: string | null, notice?: MemberPresenceNotice) => void;
const subscribers = new Map<string, Set<EventListener>>();
let listening: PoolClient | null = null;
let connecting: Promise<void> | null = null;
let presenceSweepTimer: ReturnType<typeof setInterval> | null = null;
let presenceSweepRunning = false;
const channel = 'afilli_community_chat_v1';
const presenceKey = (roomId: string, userId: string) => `community-chat-presence:${roomId}:${userId}`;
const validUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const messageHash = (value: string) => createHash('sha256').update(value).digest('hex');

export async function notifyCommunityChat(db: Transaction, kind: CommunityChatEvent = 'sync', roomId?: string) {
  await db.query('SELECT pg_notify($1,$2)', [channel, JSON.stringify({ kind, roomId })]);
}

async function notifyMemberPresence(
  db: Transaction, kind: MemberPresenceKind, roomId: string, userId: string, nickname: string,
) {
  const notice: MemberPresenceNotice = {
    kind, eventId: randomUUID(), roomId, userId, nickname: nickname.slice(0, 80),
  };
  await db.query('SELECT pg_notify($1,$2)', [channel, JSON.stringify(notice)]);
}

export async function notifyCommunityChatKick(db: Transaction, targetUserId: string, roomId: string) {
  await db.query('SELECT pg_notify($1,$2)', [channel, JSON.stringify({ kind: 'kick', targetUserId, roomId })]);
}

async function sweepExpiredPresence() {
  if (presenceSweepRunning) return;
  presenceSweepRunning = true;
  try {
    const candidates = await pool.query<{ roomId: string; userId: string }>(`SELECT room_id::text AS "roomId",user_id AS "userId"
      FROM chat_room_presence WHERE expires_at<=clock_timestamp()
      GROUP BY room_id,user_id ORDER BY min(expires_at) LIMIT 100`);
    if (!candidates.rowCount) return;
    await transaction(async db => {
      const lock = await db.query<{ locked: boolean }>(
        `SELECT pg_try_advisory_xact_lock(hashtextextended('community-chat-presence-expiry-sweep',0)) AS locked`,
      );
      if (!lock.rows[0]?.locked) return;
      for (const { roomId, userId } of candidates.rows) {
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [presenceKey(roomId, userId)]);
        const expired = await db.query(`DELETE FROM chat_room_presence
          WHERE room_id=$1 AND user_id=$2 AND expires_at<=clock_timestamp() RETURNING connection_id`,
        [roomId, userId]);
        if (!expired.rowCount) continue;
        const active = await db.query(`SELECT 1 FROM chat_room_presence
          WHERE room_id=$1 AND user_id=$2 AND expires_at>clock_timestamp() LIMIT 1`, [roomId, userId]);
        if (active.rowCount) continue;
        const person = (await db.query<{ nickname: string; onlineVisible: boolean }>(
          'SELECT nickname,online_visible AS "onlineVisible" FROM community_users WHERE id=$1', [userId],
        )).rows[0];
        if (person?.onlineVisible) await notifyMemberPresence(db, 'member_left', roomId, userId, person.nickname);
        await notifyCommunityChat(db, 'presence', roomId);
      }
    });
  } catch (error) {
    logger.warn({ err: error }, 'Sohbet odası çevrimiçi çıkışları zamanında temizlenemedi');
  } finally {
    presenceSweepRunning = false;
  }
}

function startPresenceSweep() {
  if (presenceSweepTimer) return;
  presenceSweepTimer = setInterval(() => void sweepExpiredPresence(), 1_000);
  presenceSweepTimer.unref();
}

async function ensureListener() {
  if (listening) return;
  if (connecting) return connecting;
  connecting = (async () => {
    const client = await pool.connect();
    let released = false;
    const drop = () => {
      if (released) return;
      released = true;
      if (listening === client) listening = null;
      client.release(true);
      for (const listeners of subscribers.values()) for (const notify of [...listeners]) notify(null);
    };
    client.on('error', drop);
    client.on('end', drop);
    client.on('notification', notification => {
      if (notification.channel !== channel || !notification.payload) return;
      try {
        const event = JSON.parse(notification.payload) as { kind?: unknown; targetUserId?: unknown; roomId?: unknown };
        if (event.kind === 'member_joined' || event.kind === 'member_left') {
          const notice = event as Partial<MemberPresenceNotice>;
          if (typeof notice.roomId !== 'string' || !validUuid.test(notice.roomId)
            || typeof notice.eventId !== 'string' || !validUuid.test(notice.eventId)
            || typeof notice.userId !== 'string' || notice.userId.length > 160
            || typeof notice.nickname !== 'string' || !notice.nickname.trim() || notice.nickname.length > 80) return;
          const safeNotice: MemberPresenceNotice = {
            kind: event.kind, eventId: notice.eventId, roomId: notice.roomId,
            userId: notice.userId, nickname: notice.nickname,
          };
          for (const listeners of subscribers.values()) {
            for (const notify of [...listeners]) notify(`${safeNotice.kind}@${safeNotice.roomId}`, safeNotice);
          }
          return;
        }
        if (event.kind === 'kick') {
          if (typeof event.targetUserId !== 'string' || event.targetUserId.length > 160
            || typeof event.roomId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(event.roomId)) return;
          for (const notify of [...(subscribers.get(event.targetUserId) ?? [])]) notify(`kick:${event.roomId}`);
          return;
        }
        if (!['sync','settings','state','rooms','appearance','private','presence','room_closed','room_archived','room_deleted'].includes(String(event.kind))) return;
        if (event.roomId !== undefined && (typeof event.roomId !== 'string' || !/^[0-9a-f-]{36}$/i.test(event.roomId))) return;
        const name = event.roomId ? `${event.kind}@${event.roomId}` : String(event.kind);
        for (const listeners of subscribers.values()) for (const notify of [...listeners]) notify(name);
      } catch { /* Unvalidated notifications never reach clients. */ }
    });
    try {
      await client.query(`LISTEN ${channel}`);
      if (released) throw new Error('Community chat event connection closed.');
      listening = client;
    } catch (error) { drop(); throw error; }
  })();
  try { await connecting; } finally { connecting = null; }
}

export async function openCommunityChatEvents(req: Request, res: Response) {
  const actor = await requireWriterChatPerson(req);
  const guest = isWriterChatGuestRequest(req);
  const roomId = req.query.roomId ? uuid(req.query.roomId) : COMMUNITY_CHAT_SHARED_ROOM_ID;
  if ((subscribers.get(actor.id)?.size ?? 0) >= 5) return fail(429, 'Çok fazla açık topluluk sohbeti bağlantısı var.');
  startPresenceSweep();
  await ensureListener();
  if (res.destroyed) return;
  const token = requestToken(req);
  const guestToken = req.header(WRITER_CHAT_GUEST_HEADER);
  if (!guest && !token) return fail(401, 'Sohbet için yeniden giriş yap.');
  const connectionId = randomUUID();
  let roomScoped = false;
  await transaction(async db => {
    try {
      await requireRoomAccess(db, roomId, actor.id, guest, true);
    } catch (error) {
      if (error instanceof CommunityError && [403, 404, 410].includes(error.status)) return;
      throw error;
    }
    roomScoped = true;
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [presenceKey(roomId, actor.id)]);
    const priorPresence = await db.query(`SELECT 1 FROM chat_room_presence
      WHERE room_id=$1 AND user_id=$2 AND expires_at>clock_timestamp() LIMIT 1`, [roomId, actor.id]);
    await db.query(`INSERT INTO chat_room_presence(room_id,user_id,connection_id,expires_at)
      VALUES($1,$2,$3,clock_timestamp()+interval '45 seconds')`, [roomId, actor.id, connectionId]);
    if (!priorPresence.rowCount) {
      const person = (await db.query<{ nickname: string; online_visible: boolean }>(
        'SELECT nickname,online_visible FROM community_users WHERE id=$1', [actor.id],
      )).rows[0];
      if (person) {
        const permitted = await authorizeAfilliBotCapability('public_room_greeting', {
          actorId: actor.id,
          roomId,
        }, db);
        if (permitted) {
          const welcome = afilliBotWelcomeMessage(person.nickname);
          await db.query(`INSERT INTO community_chat_messages(id,room_id,sender_id,client_id,payload_hash,body,type)
            VALUES($1,$2,$3,$1,$4,$5,'text')`, [
            randomUUID(), roomId, AFILLI_BOT_ID, messageHash(welcome), welcome,
          ]);
          await notifyCommunityChat(db, 'sync', roomId);
        }
      }
      if (person?.online_visible) await notifyMemberPresence(db, 'member_joined', roomId, actor.id, person.nickname);
    }
    await notifyCommunityChat(db, 'presence', roomId);
  });
  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
    Connection: 'keep-alive',
  });
  res.flushHeaders();
  let closed = false, checking = false;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (heartbeat) clearInterval(heartbeat);
    subscribers.get(actor.id)?.delete(notify);
    if (!subscribers.get(actor.id)?.size) subscribers.delete(actor.id);
    if (!roomScoped) return;
    void transaction(async db => {
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [presenceKey(roomId, actor.id)]);
      const released = await db.query(`UPDATE chat_room_presence
        SET expires_at=clock_timestamp()+interval '3 seconds',typing_until=NULL,typing_started_at=NULL
        WHERE room_id=$1 AND user_id=$2 AND connection_id=$3 AND expires_at>clock_timestamp()`,
      [roomId, actor.id, connectionId]);
      if (released.rowCount) await notifyCommunityChat(db, 'presence', roomId);
    }).catch(error => logger.error({ err: error }, 'Oda çevrimiçi çıkışı kaydedilemedi; katılım süresi dolunca kapanacak'));
  };
  const end = () => { cleanup(); if (!res.writableEnded) res.end(); };
  const write = (kind: string, detail?: Record<string, string>) => {
    if (closed || res.destroyed || res.writableEnded) return;
    try {
      res.write(`data: ${JSON.stringify({ kind, ...detail })}\n\n`);
    } catch {
      end();
    }
  };
  const validSession = async () => {
    if (guest) {
      if (!guestToken) return false;
      const row = await pool.query(`SELECT 1 FROM community_chat_guest_sessions
        WHERE token_hash=$1 AND user_id=$2 AND expires_at>now()`, [digest(guestToken), actor.id]);
      return !!row.rowCount;
    }
    if (!token) return false;
    const row = await pool.query(`SELECT 1 FROM afilli_auth_sessions s JOIN afilli_auth_accounts a ON a.user_id=s.user_id
      WHERE s.token_hash=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>now() AND NOT a.disabled`,
    [digest(token), actor.id]);
    return !!row.rowCount;
  };
  const notify: EventListener = (event, detail) => {
    if (!event) { end(); return; }
    const [kind, scope] = event.split('@');
    if (scope && scope !== roomId) return;
    if (!roomScoped && kind !== 'rooms') return;
    if (detail && (kind === 'member_joined' || kind === 'member_left')) {
      write(kind, { eventId: detail.eventId, userId: detail.userId, nickname: detail.nickname });
      return;
    }
    if (kind === 'room_deleted') { write(`room_deleted:${roomId}`); end(); return; }
    if (kind === 'room_archived') { write(`room_archived:${roomId}`); end(); return; }
    if (kind === 'room_closed') { write(`room_closed:${roomId}`); end(); return; }
    if (kind.startsWith('kick:')) {
      if (kind !== `kick:${roomId}`) return;
      write(kind); end(); return;
    }
    write(kind);
  };
  if (!subscribers.has(actor.id)) subscribers.set(actor.id, new Set());
  subscribers.get(actor.id)!.add(notify);
  res.once('close', cleanup);
  res.once('finish', cleanup);
  write('ready', { connectionId });
  heartbeat = setInterval(async () => {
    if (closed || checking) return;
    checking = true;
    try {
      if (!(await validSession())) { write('revoked'); end(); return; }
      if (closed) return;
      if (!roomScoped) { write('heartbeat'); return; }
      const renewed = await transaction(async db => {
        await requireRoomAccess(db, roomId, actor.id, guest, true);
        if (closed) return false;
        return !!(await db.query(`UPDATE chat_room_presence SET expires_at=clock_timestamp()+interval '45 seconds'
          WHERE room_id=$1 AND user_id=$2 AND connection_id=$3 AND expires_at>clock_timestamp()`,
        [roomId, actor.id, connectionId])).rowCount;
      });
      if (!renewed || closed) { end(); return; }
      write('heartbeat');
    } catch { end(); }
    finally { checking = false; }
  }, 20_000);
  heartbeat.unref();
}
