import { pool, type PoolClient, COMMUNITY_CHAT_SHARED_ROOM_ID, COMMUNITY_CHAT_WRITER_ROOM_ID } from '@workspace/db';
import { fail } from './community';
import { isPlatformOwner } from './platform-owner';
import { AFILLI_BOT_ID } from './afilli-bot-identity';
import {
  COMMUNITY_CHAT_TERM_MUTE_MESSAGE, communityChatAutomaticMuteReason,
} from './community-chat-term-messages';
type Db = typeof pool | PoolClient;
export async function roomAdmin(db: Db, userId: string) {
  return !!(await db.query(`SELECT 1 FROM afilli_auth_accounts
    WHERE user_id=$1 AND NOT disabled AND role IN ('admin','management','superadmin')`, [userId])).rowCount;
}
export async function requireRoomAccess(db: Db, roomId: string, userId?: string, guest = false, lock = false) {
  if (guest && roomId !== COMMUNITY_CHAT_SHARED_ROOM_ID && roomId !== COMMUNITY_CHAT_WRITER_ROOM_ID) {
    return fail(403, 'Misafirler yalnızca Afilli ana salonuna katılabilir.');
  }
  const room = (await db.query<{id: string; title: string; owner_id: string | null; closed_at: Date | null; archived_at: Date | null; expires_at: Date | null}>(
    `SELECT id,title,owner_id,closed_at,archived_at,expires_at FROM community_chat_rooms WHERE id=$1${lock ? ' FOR SHARE' : ''}`, [roomId])).rows[0];
  if (!room) return fail(404, 'Oda bulunamadı.');
  if (room.archived_at) return fail(410, 'Bu oda arşivlendi.', 'COMMUNITY_CHAT_ROOM_ARCHIVED');
  if (room.closed_at || (room.expires_at && room.expires_at <= new Date())) return fail(404, 'Oda kapalı veya kullanılamıyor.');
  if (userId && (await db.query(`SELECT 1 FROM chat_room_bans WHERE room_id=$1 AND user_id=$2
    AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>clock_timestamp())`, [roomId, userId])).rowCount)
    return fail(403, 'Bu odaya giriş iznin kapalı.');
  return room;
}
export async function requireRoomWrite(db: Db, roomId: string, userId: string) {
  await requireRoomAccess(db, roomId, userId);
  const platformOwner = await isPlatformOwner(db, userId);
  const mute = (await db.query<{ scope: string; reason: string; muted_until: Date }>(`SELECT scope,reason,muted_until FROM (
       SELECT 'room'::text AS scope,reason,muted_until,0 AS priority FROM community_chat_room_mutes
         WHERE room_id=$1 AND user_id=$2 AND muted_until>clock_timestamp()
       UNION ALL
       SELECT 'global'::text AS scope,reason,muted_until,1 AS priority FROM community_chat_mutes
         WHERE user_id=$2 AND muted_until>clock_timestamp()
    ) active ORDER BY priority LIMIT 1`, [roomId, userId])).rows[0];
  if (mute?.scope === 'global' && mute.reason === communityChatAutomaticMuteReason) {
    if (userId === AFILLI_BOT_ID) return;
    return fail(403, COMMUNITY_CHAT_TERM_MUTE_MESSAGE, 'COMMUNITY_CHAT_AUTO_MUTED', {
      mutedUntil: new Date(mute.muted_until).toISOString(),
    });
  }
  if (platformOwner) return;
  if (!mute) return;
  return fail(403, 'Susturulduğun odada genel veya özel mesaj gönderemezsin.');
}
export async function activeRoomMember(db: Db, roomId: string, userId: string) {
  return !!(await db.query(`SELECT 1 FROM chat_room_presence WHERE room_id=$1 AND user_id=$2
    AND expires_at>clock_timestamp() LIMIT 1`, [roomId, userId])).rowCount;
}
