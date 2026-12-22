import { Router } from 'express';
import { pool } from '@workspace/db';
import { authenticatedDisabledUserId } from '../lib/auth-session';
import {
  ActChatRoomWorkspaceBody, GetChatRoomWorkspaceResponse, GetChatRoomWorkspaceQueryParams,
  SendChatRoomPrivateMessageBody, GetChatRoomPrivateMessagesQueryParams,
  GetChatRoomPrivateMessagesResponse, SendChatRoomPrivateMessageResponse,
  GetChatRoomPrivateUnreadResponse, ReadChatRoomPrivateMessagesBody, ReadChatRoomPrivateMessagesResponse,
  GetChatRoomHistoryQueryParams, GetChatRoomHistoryResponse,
} from '@workspace/api-zod';
import { requirePerson, route, transaction, uuid, parse, fail } from '../lib/community';
import { isWriterChatGuestRequest, requireWriterChatPerson } from '../lib/writer-chat-guest-auth';
import {
  getRoomWorkspace, roomAction, roomJson, assertRoomPrivateSend,
  assertRoomPrivateConversationAccess,
} from '../lib/chat-room-workspace';
import { requireRoomAccess } from '../lib/chat-room-access';
import { assertCanCommunicate } from '../lib/account-restrictions';
import { notifyCommunityChat } from '../lib/community-chat-events';
import { getRoomHistory } from '../lib/chat-room-history';
import { AFILLI_BOT_ID } from '../lib/afilli-bot-identity';
import {
  checkAndRecordUserTextViolation, communityChatModerationFailure,
  getCommunityChatTermViolationReplay, isCommunityChatModerationResult, moderationPayloadHash,
} from '../lib/community-chat-term-moderation';
const router = Router();
const columns = `m.id,m.sequence::text,m.room_id AS "roomId",m.sender_id AS "senderId",m.recipient_id AS "recipientId",
  m.body,m.reply_to_id AS "replyToId",
  CASE WHEN reply_target.id IS NULL THEN NULL ELSE json_build_object(
    'id',reply_target.id,'senderId',reply_target.sender_id,'senderNickname',reply_sender.nickname,'body',reply_target.body
  ) END AS reply,
  m.created_at AS "createdAt"`;
const messageJoins = `FROM chat_room_private_messages m
  LEFT JOIN chat_room_private_messages reply_target ON reply_target.id=m.reply_to_id
  LEFT JOIN community_users reply_sender ON reply_sender.id=reply_target.sender_id`;
router.get('/community-chat/rooms/:roomId/history', route(async (req, res) => {
  if (authenticatedDisabledUserId(req)) return fail(403, 'Devre dışı hesap oda geçmişine erişemez.');
  const actor = await requirePerson(req), roomId = uuid(req.params.roomId);
  const input = parse(GetChatRoomHistoryQueryParams, req.query);
  res.json(GetChatRoomHistoryResponse.parse(await transaction(db => getRoomHistory(db, roomId, actor.id, input))));
}));
router.get('/community-chat/rooms/:roomId/workspace', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req), roomId = uuid(req.params.roomId);
  const params = parse(GetChatRoomWorkspaceQueryParams, req.query);
  res.json(GetChatRoomWorkspaceResponse.parse(await getRoomWorkspace(actor.id, roomId, params.memberId, isWriterChatGuestRequest(req))));
}));
router.post('/community-chat/rooms/:roomId/workspace', route(async (req, res) => {
  const actor = await requirePerson(req), roomId = uuid(req.params.roomId), input = parse(ActChatRoomWorkspaceBody, req.body);
  res.json(await transaction(db => roomAction(db, roomId, actor.id, input)));
}));
router.get('/community-chat/rooms/:roomId/private-unread', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req), roomId = uuid(req.params.roomId);
  const guest = isWriterChatGuestRequest(req);
  if (guest) {
    await requireRoomAccess(pool, roomId, actor.id, true);
    res.json(GetChatRoomPrivateUnreadResponse.parse({ totalUnreadCount: 0, items: [] }));
    return;
  }
  if (!(await pool.query('SELECT 1 FROM community_chat_rooms WHERE id=$1', [roomId])).rowCount) {
    return fail(404, 'Bu konuşma artık yok.', 'ROOM_PRIVATE_CONVERSATION_GONE');
  }
  const rows = (await pool.query(`SELECT m.sender_id AS "peerId",u.nickname,u.avatar,
      count(*)::int AS "unreadCount",max(m.sequence)::text AS "throughSequence"
    FROM chat_room_private_messages m JOIN community_users u ON u.id=m.sender_id
    WHERE m.room_id=$1 AND m.recipient_id=$2 AND m.sender_id<>$3 AND m.read_at IS NULL
    GROUP BY m.sender_id,u.nickname,u.avatar
    ORDER BY max(m.sequence) DESC,m.sender_id`, [roomId, actor.id, AFILLI_BOT_ID])).rows;
  const items = rows.map(row => ({ ...row, unreadCount: Number(row.unreadCount) }));
  const totalUnreadCount = items.reduce((total, item) => total + item.unreadCount, 0);
  res.json(GetChatRoomPrivateUnreadResponse.parse({ totalUnreadCount, items }));
}));
router.get('/community-chat/rooms/:roomId/private-messages', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req), roomId = uuid(req.params.roomId);
  const input = parse(GetChatRoomPrivateMessagesQueryParams, req.query);
  await assertRoomPrivateConversationAccess(pool, roomId, actor.id, input.peerId, {
    allowNew: true, guest: isWriterChatGuestRequest(req),
  });
  if (input.before && BigInt(input.before) > 9223372036854775807n) return fail(400, 'Geçersiz mesaj sayfası.');
  const rows = (await pool.query(`SELECT ${columns} ${messageJoins}
    WHERE m.room_id=$1 AND ((m.sender_id=$2 AND m.recipient_id=$3) OR (m.sender_id=$3 AND m.recipient_id=$2))
    AND ($4::bigint IS NULL OR m.sequence<$4::bigint) ORDER BY m.sequence DESC LIMIT 51`,
  [roomId, actor.id, input.peerId, input.before ?? null])).rows;
  const items = rows.slice(0, 50);
  res.json(GetChatRoomPrivateMessagesResponse.parse(roomJson({ items: items.reverse(),
    nextBefore: rows.length > 50 ? rows[49].sequence : null })));
}));
router.post('/community-chat/rooms/:roomId/private-messages', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req), roomId = uuid(req.params.roomId);
  const input = parse(SendChatRoomPrivateMessageBody, req.body);
  const result = await transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-room-content:${roomId}`]);
    await assertRoomPrivateConversationAccess(db, roomId, actor.id, input.peerId, {
      allowNew: true, guest: isWriterChatGuestRequest(req),
    });
    await assertRoomPrivateSend(db, roomId, actor.id, input.peerId);
    const body = input.body.trim();
    if (!body) return fail(400, 'Mesaj boş olamaz.');
    const replyToId = input.replyToId ?? null;
    if (replyToId) {
      const target = await db.query(`SELECT id FROM chat_room_private_messages
        WHERE id=$1 AND room_id=$2
          AND ((sender_id=$3 AND recipient_id=$4) OR (sender_id=$4 AND recipient_id=$3))
        FOR KEY SHARE`, [replyToId, roomId, actor.id, input.peerId]);
      if (!target.rowCount) return fail(422, 'Yanıtlanan mesaj bu oda özel sohbetinde bulunamadı.', 'REPLY_UNAVAILABLE');
    }
    const previous = (await db.query(`SELECT ${columns} ${messageJoins}
      WHERE m.room_id=$1 AND m.sender_id=$2 AND m.client_id=$3`, [roomId, actor.id, input.clientId])).rows[0];
    if (previous) {
      if (previous.recipientId !== input.peerId || previous.body !== body || (previous.replyToId ?? null) !== replyToId)
        return fail(409, 'Mesaj kimliği farklı içerikle tekrar kullanılamaz.');
      return previous;
    }
    const moderationPayload = moderationPayloadHash('room_private_message', `${roomId}:${input.peerId}`, body);
    const moderationReplay = await getCommunityChatTermViolationReplay(db, actor.id, input.clientId, moderationPayload);
    if (moderationReplay) return moderationReplay;
    await assertCanCommunicate(db, actor.id, input.peerId);
    if ((await db.query(`SELECT count(*)::int AS n FROM chat_room_private_messages WHERE room_id=$1
      AND sender_id=$2 AND created_at>clock_timestamp()-interval '1 minute'`, [roomId, actor.id])).rows[0].n >= 60)
      return fail(429, 'Biraz bekleyip tekrar yaz.');
    const moderation = await checkAndRecordUserTextViolation(db, actor.id, input, {
      source: 'room_private_message',
      targetId: `${roomId}:${input.peerId}`,
      payloadHash: moderationPayload,
    });
    if (moderation) return moderation;
    const inserted = (await db.query(`INSERT INTO chat_room_private_messages(room_id,sender_id,recipient_id,client_id,body,reply_to_id,read_at)
      VALUES($1,$2,$3,$4,$5,$6,NULL) RETURNING id`,
    [roomId, actor.id, input.peerId, input.clientId, body, replyToId])).rows[0];
    const row = (await db.query(`SELECT ${columns} ${messageJoins} WHERE m.id=$1`, [inserted.id])).rows[0];
    await notifyCommunityChat(db, 'private', roomId);
    return row;
  });
  if (isCommunityChatModerationResult(result)) return communityChatModerationFailure(result);
  res.status(201).json(SendChatRoomPrivateMessageResponse.parse(roomJson(result)));
}));
router.post('/community-chat/rooms/:roomId/private-messages/read', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req), roomId = uuid(req.params.roomId);
  if (isWriterChatGuestRequest(req)) return fail(403, 'Misafirler özel mesaj okuyamaz.');
  const input = parse(ReadChatRoomPrivateMessagesBody, req.body);
  if (input.peerId === actor.id) return fail(400, 'Kendine ait mesajları bu işlemle okuyamazsın.');
  if (!/^(0|[1-9][0-9]{0,18})$/.test(input.throughSequence)
    || BigInt(input.throughSequence) > 9223372036854775807n) return fail(400, 'Geçersiz mesaj sırası.');
  const result = await transaction(async db => {
    await assertRoomPrivateConversationAccess(db, roomId, actor.id, input.peerId, { allowNew: false });
    const latest = (await db.query<{ sequence: string | null }>(`SELECT max(sequence)::text AS sequence
      FROM chat_room_private_messages WHERE room_id=$1 AND sender_id=$2 AND recipient_id=$3`,
    [roomId, input.peerId, actor.id])).rows[0]?.sequence;
    if (!latest) return { readCount: 0, throughSequence: '0' };
    const through = BigInt(input.throughSequence) > BigInt(latest) ? latest : input.throughSequence;
    const updated = await db.query(`UPDATE chat_room_private_messages SET read_at=clock_timestamp()
      WHERE room_id=$1 AND sender_id=$2 AND recipient_id=$3 AND read_at IS NULL AND sequence<=$4::bigint`,
    [roomId, input.peerId, actor.id, through]);
    if (updated.rowCount) await notifyCommunityChat(db, 'private', roomId);
    return { readCount: updated.rowCount ?? 0, throughSequence: through };
  });
  res.json(ReadChatRoomPrivateMessagesResponse.parse(result));
}));
export default router;
