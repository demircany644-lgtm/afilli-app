import { Router } from 'express';
import { pool } from '@workspace/db';
import { authenticatedDisabledUserId } from '../lib/auth-session';
import {
  ActChatRoomWorkspaceBody, GetChatRoomWorkspaceResponse, GetChatRoomWorkspaceQueryParams,
  SendChatRoomPrivateMessageBody, GetChatRoomPrivateMessagesQueryParams,
  GetChatRoomPrivateMessagesResponse, SendChatRoomPrivateMessageResponse,
  GetChatRoomHistoryQueryParams, GetChatRoomHistoryResponse,
} from '@workspace/api-zod';
import { requirePerson, route, transaction, uuid, parse, fail } from '../lib/community';
import { isWriterChatGuestRequest, requireWriterChatPerson } from '../lib/writer-chat-guest-auth';
import { getRoomWorkspace, roomAction, roomJson, assertRoomPrivateSend } from '../lib/chat-room-workspace';
import { requireRoomAccess } from '../lib/chat-room-access';
import { assertCanCommunicate } from '../lib/account-restrictions';
import { notifyCommunityChat } from '../lib/community-chat-events';
import { getRoomHistory } from '../lib/chat-room-history';
const router = Router();
const columns = `id,sequence::text,room_id AS "roomId",sender_id AS "senderId",recipient_id AS "recipientId",body,created_at AS "createdAt"`;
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
router.get('/community-chat/rooms/:roomId/private-messages', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req), roomId = uuid(req.params.roomId);
  const input = parse(GetChatRoomPrivateMessagesQueryParams, req.query);
  await requireRoomAccess(pool, roomId, actor.id, isWriterChatGuestRequest(req));
  if (input.before && BigInt(input.before) > 9223372036854775807n) return fail(400, 'Geçersiz mesaj sayfası.');
  const rows = (await pool.query(`SELECT ${columns} FROM chat_room_private_messages
    WHERE room_id=$1 AND ((sender_id=$2 AND recipient_id=$3) OR (sender_id=$3 AND recipient_id=$2))
    AND ($4::bigint IS NULL OR sequence<$4::bigint) ORDER BY sequence DESC LIMIT 51`,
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
    await requireRoomAccess(db, roomId, actor.id, isWriterChatGuestRequest(req), true);
    await assertCanCommunicate(db, actor.id, input.peerId);
    await assertRoomPrivateSend(db, roomId, actor.id, input.peerId);
    const body = input.body.trim();
    if (!body) return fail(400, 'Mesaj boş olamaz.');
    const previous = (await db.query(`SELECT ${columns} FROM chat_room_private_messages
      WHERE room_id=$1 AND sender_id=$2 AND client_id=$3`, [roomId, actor.id, input.clientId])).rows[0];
    if (previous) {
      if (previous.recipientId !== input.peerId || previous.body !== body) return fail(409, 'Mesaj kimliği farklı içerikle tekrar kullanılamaz.');
      return previous;
    }
    if ((await db.query(`SELECT count(*)::int AS n FROM chat_room_private_messages WHERE room_id=$1
      AND sender_id=$2 AND created_at>clock_timestamp()-interval '1 minute'`, [roomId, actor.id])).rows[0].n >= 60)
      return fail(429, 'Biraz bekleyip tekrar yaz.');
    const row = (await db.query(`INSERT INTO chat_room_private_messages(room_id,sender_id,recipient_id,client_id,body)
      VALUES($1,$2,$3,$4,$5) RETURNING ${columns}`, [roomId, actor.id, input.peerId, input.clientId, body])).rows[0];
    await notifyCommunityChat(db, 'private', roomId);
    return row;
  });
  res.status(201).json(SendChatRoomPrivateMessageResponse.parse(roomJson(result)));
}));
export default router;
