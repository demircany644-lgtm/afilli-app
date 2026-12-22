import { pool, type PoolClient } from '@workspace/db';
import type { ChatRoomActionInput } from '@workspace/api-zod';
import { fail } from './community';
import { audit } from './admin';
import { notifyCommunityChat, notifyCommunityChatKick } from './community-chat-events';
import { requireRoomAccess, roomAdmin, activeRoomMember, requireRoomWrite } from './chat-room-access';
import { isPlatformOwner } from './platform-owner';
import { isAutomaticTermMuteExempt } from './account-restrictions';
import {
  COMMUNITY_CHAT_TERM_MUTE_MESSAGE, communityChatAutomaticMuteReason,
} from './community-chat-term-messages';
import { changeChatRoomLifecycle } from './chat-room-lifecycle';
import { AFILLI_BOT_ID } from './afilli-bot-identity';

const memberSql = `SELECT u.id,u.nickname,u.avatar,coalesce(a.role,'user') AS role,
  EXISTS(SELECT 1 FROM chat_room_presence p WHERE p.room_id=$1 AND p.user_id=u.id AND p.expires_at>clock_timestamp()) AS online,
  (SELECT muted_until FROM community_chat_room_mutes WHERE room_id=$1 AND user_id=u.id AND muted_until>clock_timestamp()) AS "mutedUntil",
  EXISTS(SELECT 1 FROM chat_room_bans b WHERE b.room_id=$1 AND b.user_id=u.id AND b.revoked_at IS NULL
    AND (b.expires_at IS NULL OR b.expires_at>clock_timestamp())) AS banned,
  (SELECT expires_at FROM chat_room_bans b WHERE b.room_id=$1 AND b.user_id=u.id AND b.revoked_at IS NULL
    AND (b.expires_at IS NULL OR b.expires_at>clock_timestamp()) LIMIT 1) AS "banUntil"
  ,EXISTS(SELECT 1 FROM direct_message_blocks b WHERE b.blocker_id=$2 AND b.blocked_id=u.id) AS "directMessageBlockedByMe"
  ,EXISTS(SELECT 1 FROM direct_message_blocks b WHERE b.blocker_id=u.id AND b.blocked_id=$2) AS "directMessageBlockedMe"
  FROM community_users u LEFT JOIN afilli_auth_accounts a ON a.user_id=u.id AND NOT a.disabled`;
export function roomJson(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(roomJson);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, roomJson(v)]));
  return value;
}
export async function getRoomWorkspace(userId: string, roomId: string, targetId?: string, guest = false) {
  const isAdmin = !guest && await roomAdmin(pool, userId);
  const isSuperAdmin = !guest && !!(await pool.query(`SELECT 1 FROM afilli_auth_accounts
    WHERE user_id=$1 AND NOT disabled AND role='superadmin'`, [userId])).rowCount;
  const room = (await pool.query(`SELECT id,title,owner_id,closed_at,archived_at,is_system FROM community_chat_rooms WHERE id=$1`, [roomId])).rows[0];
  if (!room) return fail(404, 'Oda bulunamadı.');
  if (!isSuperAdmin) await requireRoomAccess(pool, roomId, userId, guest);
  const [members, target, bans, conversations] = await Promise.all([
    pool.query(`${memberSql} WHERE u.online_visible AND EXISTS(SELECT 1 FROM chat_room_presence p WHERE p.room_id=$1
      AND p.user_id=u.id AND p.expires_at>clock_timestamp()) ORDER BY u.nickname,u.id LIMIT 200`, [roomId, userId]),
    targetId ? pool.query(`${memberSql} WHERE u.id=$3`, [roomId, userId, targetId]) : Promise.resolve({ rows: [] }),
    isAdmin ? pool.query(`SELECT b.id,b.user_id AS "userId",u.nickname,b.actor_id AS "actorId",b.actor_name AS "actorName",
      b.reason,b.expires_at AS "expiresAt",b.revoked_at AS "revokedAt",b.created_at AS "createdAt",
      (b.revoked_at IS NULL AND (b.expires_at IS NULL OR b.expires_at>clock_timestamp())) AS active
      FROM chat_room_bans b JOIN community_users u ON u.id=b.user_id WHERE b.room_id=$1
      ORDER BY b.created_at DESC,b.id DESC LIMIT 200`, [roomId]) : Promise.resolve({ rows: [] }),
    pool.query(`SELECT DISTINCT ON (peer) peer AS "peerId",u.nickname,m.body AS "lastMessage",m.created_at AS "createdAt"
      FROM (SELECT *,CASE WHEN sender_id=$2 THEN recipient_id ELSE sender_id END AS peer
        FROM chat_room_private_messages WHERE room_id=$1 AND (sender_id=$2 OR recipient_id=$2)) m
      JOIN community_users u ON u.id=m.peer WHERE m.peer<>$3 ORDER BY peer,m.sequence DESC LIMIT 200`, [roomId, userId, AFILLI_BOT_ID]),
  ]);
  return roomJson({ roomId, title: room.title, closedAt: room.closed_at, archivedAt: room.archived_at, isSystem: room.is_system,
    isAdmin, isSuperAdmin, isOperator: room.owner_id === userId, members: members.rows, target: target.rows[0] ?? null,
    bans: bans.rows, conversations: conversations.rows });
}

const ranks: Record<string, number> = { user: 0, vip: 1, master: 2, operator: 3, admin: 4, management: 5, superadmin: 6 };
export async function roomAction(db: PoolClient, roomId: string, actorId: string, input: ChatRoomActionInput) {
  if (input.action === 'close' || input.action === 'reopen' || input.action === 'archive') {
    await changeChatRoomLifecycle(db, roomId, actorId, { action: input.action, clientId: input.clientId, reason: input.reason });
    return { ok: true };
  }
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-room-content:${roomId}`]);
  const room = (await db.query(`SELECT * FROM community_chat_rooms WHERE id=$1 FOR UPDATE`, [roomId])).rows[0];
  if (!room) return fail(404, 'Oda bulunamadı.');
  const isAdmin = await roomAdmin(db, actorId);
  if (!isAdmin && !(room.owner_id === actorId && ['mute','unmute'].includes(input.action)))
    return fail(403, 'Bu işlem yalnızca yöneticilere açık.');
  const actor = (await db.query(`SELECT u.nickname,coalesce(a.role,'user') AS role FROM community_users u
    LEFT JOIN afilli_auth_accounts a ON a.user_id=u.id AND NOT a.disabled WHERE u.id=$1`, [actorId])).rows[0];
  if (!actor) return fail(403, 'Hesap bulunamadı.');
  await requireRoomAccess(db, roomId, actorId);
  const targetId = input.userId ?? fail(400, 'Kullanıcı seçin.');
  if (targetId === actorId || await isPlatformOwner(db, targetId)) return fail(403, 'Bu kullanıcıya kısıtlama uygulanamaz.');
  const target = (await db.query(`SELECT u.nickname,coalesce(a.role,'user') AS role FROM community_users u
    LEFT JOIN afilli_auth_accounts a ON a.user_id=u.id AND NOT a.disabled WHERE u.id=$1`, [targetId])).rows[0];
  if (!target) return fail(404, 'Kullanıcı bulunamadı.');
  if ((ranks[target.role] ?? 0) >= (isAdmin ? ranks[actor.role] ?? 0 : 1))
    return fail(403, 'Eşit veya üst yetkili bir kullanıcı yönetilemez.');
  let until: Date | null = null;
  if (input.durationValue !== undefined) {
    const unit = input.durationUnit ?? fail(400, 'Dakika, saat veya gün seçin.');
    const ms = input.durationValue * ({ minute: 60000, hour: 3600000, day: 86400000 }[unit]);
    if (ms > 365 * 86400000) return fail(400, 'Süre en fazla 365 gün olabilir.');
    until = new Date(Date.now() + ms);
  }
  if (['ban','mute'].includes(input.action) && (input.reason?.trim().length ?? 0) < 3) return fail(400, 'En az 3 karakterlik işlem nedeni yazın.');
  if (input.action === 'ban') {
    await db.query(`UPDATE chat_room_bans SET revoked_at=clock_timestamp(),revoked_by=$3 WHERE room_id=$1 AND user_id=$2 AND revoked_at IS NULL`,
      [roomId, targetId, actorId]);
    await db.query(`INSERT INTO chat_room_bans(room_id,user_id,actor_id,actor_name,reason,expires_at) VALUES($1,$2,$3,$4,$5,$6)`,
      [roomId, targetId, actorId, actor.nickname, input.reason!.trim(), until]);
    await db.query(`UPDATE chat_room_presence SET expires_at=clock_timestamp() WHERE room_id=$1 AND user_id=$2`, [roomId, targetId]);
    await notifyCommunityChatKick(db, targetId, roomId);
  } else if (input.action === 'unban') {
    await db.query(`UPDATE chat_room_bans SET revoked_at=clock_timestamp(),revoked_by=$3 WHERE room_id=$1 AND user_id=$2 AND revoked_at IS NULL`,
      [roomId, targetId, actorId]);
  } else if (input.action === 'mute') {
    await db.query(`INSERT INTO community_chat_room_mutes(room_id,user_id,muted_until,reason,muted_by)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(room_id,user_id) DO UPDATE SET muted_until=excluded.muted_until,reason=excluded.reason,
      muted_by=excluded.muted_by,created_at=clock_timestamp()`,
    [roomId, targetId, until ?? new Date('9999-12-31T00:00:00.000Z'), input.reason!.trim(), actorId]);
  } else {
    await db.query(`UPDATE community_chat_room_mutes SET muted_until=clock_timestamp() WHERE room_id=$1 AND user_id=$2`, [roomId, targetId]);
  }
  await audit(db, actorId, `community_chat.room_${input.action}`, 'community_chat_room_user', targetId,
    input.reason ?? 'Oda kısıtlaması kaldırıldı.', { roomId, until: until?.toISOString() ?? null });
  await notifyCommunityChat(db, 'state', roomId);
  return { ok: true };
}

export async function assertRoomPrivateSend(db: PoolClient, roomId: string, sender: string, recipient: string) {
  if (sender === recipient) return fail(400, 'Kendine özel mesaj gönderemezsin.');
  const established = await roomPrivateConversationExists(db, roomId, sender, recipient);
  if (established) {
    // A private DM that already exists belongs to its two participants, not to
    // the room's current online roster or moderation state. Preserve account
    // restrictions and global chat mutes, but do not re-check room membership.
    await requirePrivateMessageAccount(db, sender);
    await requirePrivateMessageAccount(db, recipient);
    const globalMute = (await db.query<{ reason: string; muted_until: Date }>(
      'SELECT reason,muted_until FROM community_chat_mutes WHERE user_id=$1 AND muted_until>clock_timestamp()',
      [sender],
    )).rows[0];
    if (globalMute?.reason === communityChatAutomaticMuteReason
      && !await isAutomaticTermMuteExempt(db, sender)) {
      return fail(403, COMMUNITY_CHAT_TERM_MUTE_MESSAGE, 'COMMUNITY_CHAT_AUTO_MUTED', {
        mutedUntil: new Date(globalMute.muted_until).toISOString(),
      });
    }
    if (globalMute && !await isPlatformOwner(db, sender)
      && !(globalMute.reason === communityChatAutomaticMuteReason && await isAutomaticTermMuteExempt(db, sender))) {
      return fail(403, 'Genel sohbet kısıtlaman sürerken özel mesaj gönderemezsin.');
    }
  } else {
    await requireRoomWrite(db, roomId, sender);
    await requireRoomWrite(db, roomId, recipient);
  }
  if ((await db.query(`SELECT 1 FROM direct_message_blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1)
    UNION ALL SELECT 1 FROM afilli_auth_accounts WHERE user_id=$2 AND disabled LIMIT 1`, [sender, recipient])).rowCount)
    return fail(403, 'Bu kullanıcıyla özel mesajlaşma izni yok.');
  if (!established && (!await activeRoomMember(db, roomId, sender) || !await activeRoomMember(db, roomId, recipient)))
    return fail(403, 'Özel mesaj için iki kullanıcı da aynı odada çevrimiçi olmalı.');
}

async function requirePrivateMessageAccount(db: PoolClient | typeof pool, userId: string) {
  const account = await db.query(`SELECT 1 FROM community_users u
    JOIN afilli_auth_accounts a ON a.user_id=u.id AND NOT a.disabled WHERE u.id=$1`, [userId]);
  if (!account.rowCount) return fail(404, 'Bu konuşma artık yok.', 'ROOM_PRIVATE_CONVERSATION_GONE');
}

export async function roomPrivateConversationExists(db: PoolClient | typeof pool, roomId: string, actorId: string, peerId: string) {
  return !!(await db.query(`SELECT 1 FROM chat_room_private_messages
    WHERE room_id=$1 AND ((sender_id=$2 AND recipient_id=$3) OR (sender_id=$3 AND recipient_id=$2))
    LIMIT 1`, [roomId, actorId, peerId])).rowCount;
}

export async function assertRoomPrivateConversationAccess(
  db: PoolClient | typeof pool, roomId: string, actorId: string, peerId: string,
  options: { allowNew: boolean; guest?: boolean },
) {
  if (options.guest) return fail(403, 'Misafirler özel mesajlara erişemez.');
  if (peerId === AFILLI_BOT_ID) return fail(410, 'Afilli Bot ile özel sohbet kapalı. Bot yalnızca herkese açık odada karşılar ve yasaklı kelimeleri denetler.', 'AFILLI_BOT_PRIVATE_DISABLED');
  if (actorId === peerId) return fail(400, 'Kendine özel mesaj gönderemezsin.');
  await requirePrivateMessageAccount(db, actorId);
  await requirePrivateMessageAccount(db, peerId);
  const room = await db.query('SELECT id FROM community_chat_rooms WHERE id=$1', [roomId]);
  if (!room.rowCount) return fail(404, 'Bu konuşma artık yok.', 'ROOM_PRIVATE_CONVERSATION_GONE');
  if (await roomPrivateConversationExists(db, roomId, actorId, peerId)) return;
  if (!options.allowNew) return fail(404, 'Bu konuşma artık yok.', 'ROOM_PRIVATE_CONVERSATION_GONE');
  if (!await activeRoomMember(db, roomId, actorId) || !await activeRoomMember(db, roomId, peerId)) {
    return fail(404, 'Bu konuşma artık yok.', 'ROOM_PRIVATE_CONVERSATION_GONE');
  }
  await requireRoomAccess(db, roomId, actorId);
}
