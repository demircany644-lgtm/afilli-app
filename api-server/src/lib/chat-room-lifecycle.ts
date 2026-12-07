import { randomUUID } from 'node:crypto';
import { COMMUNITY_CHAT_SHARED_ROOM_ID, COMMUNITY_CHAT_WRITER_ROOM_ID, type PoolClient } from '@workspace/db';
import { fail } from './community';
import { notifyCommunityChat } from './community-chat-events';

type Action = 'close' | 'reopen' | 'archive';
type Result = { id: string; closedAt: string | null; reopenedAt: string | null; archivedAt: string | null };
type Room = {
  id: string; title: string; owner_id: string | null; is_system: boolean;
  closed_at: Date | null; reopened_at: Date | null; archived_at: Date | null; expires_at: Date | null;
};
const resultFor = (r: Room): Result => ({
  id: r.id, closedAt: r.closed_at?.toISOString() ?? null,
  reopenedAt: r.reopened_at?.toISOString() ?? null, archivedAt: r.archived_at?.toISOString() ?? null,
});

// The caller owns BEGIN/COMMIT. All entry points use this lock order and write path.
export async function changeChatRoomLifecycle(db: PoolClient, roomId: string, actorId: string,
  input: { action: Action; clientId?: string; reason?: string }): Promise<Result> {
  const reason = input.reason?.trim() ?? '';
  // Two-key request locks occupy a separate PostgreSQL namespace from existing room locks.
  if (input.clientId) await db.query('SELECT pg_advisory_xact_lock(1128813137,hashtext($1))',
    [`chat-room-lifecycle-request:${actorId}:${input.clientId}`]);
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-room-content:${roomId}`]);
  const room = (await db.query<Room>('SELECT * FROM community_chat_rooms WHERE id=$1 FOR UPDATE', [roomId])).rows[0];
  if (!room) return fail(404, 'Oda bulunamadı.');
  // Recheck after waiting for the room, including on retries of previously successful requests.
  if (!(await db.query(`SELECT 1 FROM afilli_auth_accounts
    WHERE user_id=$1 AND NOT disabled AND role='superadmin'`, [actorId])).rowCount) {
    return fail(403, 'Bu işlem yalnızca en üst yöneticiye açık.');
  }
  if (input.clientId) {
    const previous = (await db.query<{ room_id: string; action: Action; reason: string; result: Result }>(
      'SELECT room_id,action,reason,result FROM chat_room_lifecycle_requests WHERE actor_id=$1 AND client_id=$2',
      [actorId, input.clientId])).rows[0];
    if (previous) {
      if (previous.room_id !== roomId || previous.action !== input.action || previous.reason !== reason)
        return fail(409, 'İstek kimliği farklı bir oda işlemi için kullanılmış.');
      return previous.result;
    }
  }
  if (room.is_system || roomId === COMMUNITY_CHAT_SHARED_ROOM_ID || roomId === COMMUNITY_CHAT_WRITER_ROOM_ID)
    return fail(409, 'Sistem odaları bu işlemle değiştirilemez.');
  if (room.archived_at) return fail(409, 'Kalıcı arşivlenmiş oda yeniden açılamaz.');
  let result = resultFor(room);
  const changed = input.action === 'archive' || (input.action === 'close' ? !room.closed_at : !!room.closed_at);
  if (changed) {
    if (input.action === 'reopen') {
      const expired = (await db.query('SELECT $1::timestamptz<=clock_timestamp() AS expired', [room.expires_at])).rows[0].expired;
      if (expired) return fail(409, 'Odanın ücretli kullanım süresi dolmuş. Yeni ücretli oda isteği oluşturulmalı.');
    }
    const updated = (await db.query<Room>(`UPDATE community_chat_rooms SET
      closed_at=CASE WHEN $2='reopen' THEN NULL ELSE coalesce(closed_at,clock_timestamp()) END,
      reopened_at=CASE WHEN $2='reopen' THEN clock_timestamp() ELSE reopened_at END,
      archived_at=CASE WHEN $2='archive' THEN clock_timestamp() ELSE archived_at END
      WHERE id=$1 RETURNING *`, [roomId, input.action])).rows[0];
    result = resultFor(updated);
    const transitionId = randomUUID();
    await db.query(`INSERT INTO admin_audit(actor_id,action,target_type,target_id,reason,changes,created_at)
      VALUES($1,$2,'community_chat_room',$3,$4,$5::jsonb,clock_timestamp())`,
    [actorId, `community_chat.room_${input.action}`, roomId,
      reason || (input.action === 'archive' ? 'Oda veriler korunarak kalıcı arşivlendi.' : 'Oda durumu güncellendi.'),
      JSON.stringify({ ownerId: room.owner_id, transitionId, clientId: input.clientId ?? null,
        before: resultFor(room), after: result })]);
    if (room.owner_id) {
      await db.query(`INSERT INTO community_chat_room_notices(room_id,recipient_id,kind,event_key,message,created_at)
        VALUES($1,$2,$3,$4,$5,clock_timestamp())`,
      [roomId, room.owner_id, input.action === 'reopen' ? 'room_reopened' : 'room_closed',
        `room-${input.action}:${roomId}:${transitionId}`,
        input.action === 'reopen' ? `Yönetici “${room.title}” odanı yeniden açtı.`
          : input.action === 'archive' ? `Yönetici “${room.title}” odanı verileri koruyarak kalıcı arşivledi.`
            : `Yönetici “${room.title}” odanı kapattı. Oda geçmişin ve onay kaydın korunuyor.`]);
    }
    if (input.action !== 'reopen') {
      await db.query('UPDATE chat_room_presence SET expires_at=clock_timestamp() WHERE room_id=$1', [roomId]);
      await db.query('SELECT pg_notify($1,$2)', ['afilli_community_chat_v1', JSON.stringify({ kind: 'room_closed', roomId })]);
    }
    await notifyCommunityChat(db, 'rooms');
  }
  // Cache accepted no-ops too: replaying one must not undo an intervening opposite command.
  if (input.clientId) await db.query(`INSERT INTO chat_room_lifecycle_requests(actor_id,client_id,room_id,action,reason,result)
    VALUES($1,$2,$3,$4,$5,$6::jsonb)`, [actorId, input.clientId, roomId, input.action, reason, JSON.stringify(result)]);
  return result;
}
