import { createHash, randomInt, randomUUID } from 'node:crypto';
import { Router, type IRouter } from 'express';
import { pool, type PoolClient } from '@workspace/db';
import {
  CompleteCommunityChatUploadResponse,
  GetCommunityChatRoomMutesParams,
  GetCommunityChatRoomMutesResponse,
  GetCommunityChatRoomsResponse,
  GetCommunityChatChangesQueryParams,
  GetCommunityChatChangesResponse,
  GetCommunityChatMessagesQueryParams,
  GetCommunityChatMessagesResponse,
  GetCommunityChatOnlineQueryParams,
  GetCommunityChatOnlineResponse,
  GetCommunityChatPreferencesResponse,
  GetCommunityChatSettingsResponse,
  GetCommunityChatRoomPaymentSettingsResponse,
  RequestCommunityChatRoomReceiptUploadBody,
  RequestCommunityChatRoomReceiptUploadResponse,
  CompleteCommunityChatRoomReceiptUploadBody,
  CompleteCommunityChatRoomReceiptUploadResponse,
  GetCommunityChatStateQueryParams,
  GetCommunityChatStateResponse,
  MuteCommunityChatRoomUserBody,
  MuteCommunityChatRoomUserParams,
  MuteCommunityChatRoomUserResponse,
  RequestCommunityChatUploadBody,
  RequestCommunityChatUploadResponse,
  RequestCommunityChatRoomBody,
  RequestCommunityChatRoomResponse,
  SendCommunityChatMessageBody,
  SendCommunityChatMessageResponse,
  SetCommunityChatPreferencesBody,
  SetCommunityChatPreferencesResponse,
  SetCommunityChatMessageStylePermissionBody,
  SetCommunityChatMessageStylePermissionParams,
  SetCommunityChatMessageStylePermissionResponse,
  DeleteCommunityChatMessageResponse,
  EditCommunityChatMessageBody,
  EditCommunityChatMessageResponse,
  SetCommunityChatMessageLikeBody,
  SetCommunityChatMessageReactionBody,
  SetCommunityChatMessageHighlightBody,
  SetCommunityChatMessageHighlightResponse,
  SetCommunityChatTypingBody,
  UnmuteCommunityChatRoomUserParams,
  type AdminRole,
  type CommunityChatMessageInput,
} from '@workspace/api-zod';
import { COMMUNITY_CHAT_SHARED_ROOM_ID, COMMUNITY_CHAT_WRITER_ROOM_ID } from '@workspace/db';
import {
  fail, parse, requirePerson, route, transaction, uuid, type Transaction,
} from '../lib/community';
import { digest, sessionSecret } from '../lib/auth-crypto';
import { isWriterChatGuestRequest, requireWriterChatPerson } from '../lib/writer-chat-guest-auth';
import { limitAuth } from '../lib/accounts';
import {
  getCommunityChatChanges, getCommunityChatMessageById, getLatestCommunityChatClearEvent,
  ensureWriterChatRoom, getCommunityChatMessages, getCommunityChatOnline, getCommunityChatRooms, getCommunityChatSettings,
  getCommunityChatState, getCommunityChatRoomPaymentSettings,
} from '../lib/community-chat-read';
import { notifyCommunityChat, notifyCommunityChatKick, openCommunityChatEvents } from '../lib/community-chat-events';
import { identityEvent } from '../lib/direct-events';
import { audit, reasonText } from '../lib/admin';
import { isPlatformOwner } from '../lib/platform-owner';
import { canKickCommunityChatUser } from '../lib/community-chat-moderation';
import { canManageRole } from '../lib/role-policy';
import { communityChatObject, communityChatUploadUrl, communityChatRoomProofObject, communityChatRoomProofUploadUrl } from '../lib/bulletin-storage';
import {
  communityChatUploadLimit, completeCommunityChatUpload, isCommunityChatContentType,
} from '../lib/community-chat-media';
import { validateGif } from '../lib/direct-messages';
import { resolveLibraryGif } from '../lib/gif-library';
import { publicBook } from '../lib/book-access';
import { assertCanCommunicate, isAutomaticTermMuteExempt } from '../lib/account-restrictions';
import { completeCommunityChatRoomReceiptUpload } from '../lib/community-chat-room-payments';
import { isAccessibleStaffMessageStyle, isStaffRole } from '../lib/staff-styling';
import { requireRoomAccess, requireRoomWrite } from '../lib/chat-room-access';
import { CommunityError } from '../lib/community';
import {
  COMMUNITY_CHAT_TERM_MUTE_MESSAGE, checkAndRecordCommunityChatTermViolation, checkAndRecordUserTextViolation,
  communityChatModerationFailure, getCommunityChatTermViolationReplay,
  isCommunityChatModerationResult, moderationClientId, moderationPayloadHash,
} from '../lib/community-chat-term-moderation';
import { processAfilliBotMention } from '../lib/ai-bot-public-chat';
import { resolveChatMessageStyle, getChatMembershipFeatureLimit, isChatMembershipFeatureEnabled } from '../lib/community-chat-membership-service';

const router: IRouter = Router();
const GUEST_TOKEN_HEADER = 'X-Afilli-Chat-Guest';
const isGuestRequest = isWriterChatGuestRequest;

function assertGuestRoom(req: import('express').Request, roomId: string) {
  if (isGuestRequest(req) && roomId !== COMMUNITY_CHAT_SHARED_ROOM_ID && roomId !== COMMUNITY_CHAT_WRITER_ROOM_ID) {
    return fail(403, 'Misafir sohbeti bu odada kullanılamaz.');
  }
}

const requireChatPerson = requireWriterChatPerson;

async function communityChatPreferences(userId: string) {
  const result = await pool.query<{
    roomColor: string | null; staffTextColor: string | null; staffBubbleColor: string | null; staffNameColor: string | null;
    canCustomizeStaffStyle: boolean;
  }>(`SELECT p.room_color AS "roomColor",
      CASE WHEN NOT coalesce(a.disabled,true) AND p.staff_style_permission THEN p.staff_text_color ELSE NULL END AS "staffTextColor",
      CASE WHEN NOT coalesce(a.disabled,true) AND p.staff_style_permission THEN p.staff_bubble_color ELSE NULL END AS "staffBubbleColor",
      CASE WHEN NOT coalesce(a.disabled,true) AND p.staff_style_permission THEN p.staff_name_color ELSE NULL END AS "staffNameColor",
      coalesce(NOT a.disabled AND p.staff_style_permission,false) AS "canCustomizeStaffStyle"
    FROM (SELECT $1::text AS user_id) identity
    LEFT JOIN afilli_auth_accounts a ON a.user_id=identity.user_id
    LEFT JOIN community_chat_user_preferences p ON p.user_id=identity.user_id`, [userId]);
  return result.rows[0] ?? { roomColor: null, staffTextColor: null, staffBubbleColor: null, staffNameColor: null, canCustomizeStaffStyle: false };
}

async function adminRole(userId: string, db: typeof pool | PoolClient = pool) {
  const row = (await db.query<{ role: string }>(
    'SELECT role FROM afilli_auth_accounts WHERE user_id=$1 AND NOT disabled FOR SHARE', [userId],
  )).rows[0];
  return row?.role === 'admin' || row?.role === 'management' || row?.role === 'superadmin';
}

async function superAdminRole(userId: string, db: typeof pool | PoolClient = pool) {
  const row = (await db.query<{ role: string }>(
    'SELECT role FROM afilli_auth_accounts WHERE user_id=$1 AND NOT disabled FOR SHARE', [userId],
  )).rows[0];
  return row?.role === 'superadmin';
}

async function assertNotMuted(userId: string, db: typeof pool | PoolClient, roomId?: string) {
  if (roomId) await requireRoomWrite(db, roomId, userId);
  const platformOwner = await isPlatformOwner(db, userId);
  const row = (await db.query<{ muted_until: Date; scope: string; reason: string }>(
    `SELECT muted_until,scope,reason FROM (
       SELECT muted_until,reason,'global'::text AS scope,0 AS priority FROM community_chat_mutes
         WHERE user_id=$1 AND muted_until>now()
       UNION ALL
       SELECT muted_until,reason,'room'::text AS scope,1 AS priority FROM community_chat_room_mutes
         WHERE user_id=$1 AND room_id=$2::uuid AND muted_until>now()
     ) active ORDER BY priority LIMIT 1`, [userId, roomId ?? null],
  )).rows[0];
  if (row?.scope === 'global' && row.reason === 'Yasaklı ifade tekrarı'
    && await isAutomaticTermMuteExempt(db, userId)) return;
  if (row?.scope === 'global' && row.reason === 'Yasaklı ifade tekrarı') {
    return fail(403, COMMUNITY_CHAT_TERM_MUTE_MESSAGE, 'COMMUNITY_CHAT_AUTO_MUTED', {
      mutedUntil: new Date(row.muted_until).toISOString(),
    });
  }
  if (platformOwner && !(row?.scope === 'global' && row.reason === 'Yasaklı ifade tekrarı')) return;
  if (row) return fail(403, row.scope === 'global'
    ? `Sohbet iznin ${new Date(row.muted_until).toLocaleString('tr-TR')} tarihine kadar kapalı.`
    : `Bu odada ${new Date(row.muted_until).toLocaleString('tr-TR')} tarihine kadar sessizsin.`);
}

async function assertPublicRoom(db: typeof pool | PoolClient, roomId: string, userId?: string) {
  return requireRoomAccess(db, roomId, userId);
}

async function assertRoomOperator(db: typeof pool | PoolClient, userId: string, roomId: string) {
  const room = (await db.query<{ owner_id: string | null; is_system: boolean }>(
    'SELECT owner_id,is_system FROM community_chat_rooms WHERE id=$1 AND closed_at IS NULL AND (expires_at IS NULL OR expires_at>now()) FOR SHARE', [roomId],
  )).rows[0];
  if (!room) return fail(404, 'Bu oda bulunamadı.');
  if (room.is_system || room.owner_id !== userId) return fail(403, 'Yalnızca kendi odanın operatörü bu işlemi yapabilir.');
  await requireRoomAccess(db, roomId, userId);
  return room;
}

router.post('/community-chat/guest-session', route(async (req, res) => {
  if (req.header('X-Afilli-Client') !== 'native') return fail(403, 'Misafir sohbeti yalnızca Afilli uygulamasından açılabilir.');
  await limitAuth(req, 'community-chat-guest-session', 'shared', 100);
  await ensureWriterChatRoom();
  const existingToken = req.header(GUEST_TOKEN_HEADER);
  if (existingToken && /^[A-Za-z0-9_-]{43}$/.test(existingToken)) {
    const existing = await pool.query<{ userId: string; nickname: string; expiresAt: Date }>(
      `SELECT s.user_id AS "userId",u.nickname,s.expires_at AS "expiresAt"
       FROM community_chat_guest_sessions s JOIN community_users u ON u.id=s.user_id
       WHERE s.token_hash=$1 AND s.expires_at>now()`,
      [digest(existingToken)],
    );
    if (existing.rows[0]) {
      res.json({ userId: existing.rows[0].userId, nickname: existing.rows[0].nickname,
        token: existingToken, expiresAt: new Date(existing.rows[0].expiresAt).toISOString() });
      return;
    }
  }
  const token = sessionSecret();
  const userId = `guest_${randomUUID()}`;
  const nickname = `Afilli Misafir ${randomInt(100000, 1_000_000)}`;
  const expiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
  await transaction(async db => {
    await db.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [userId, nickname]);
    await db.query(`INSERT INTO community_chat_guest_sessions(token_hash,user_id,expires_at)
      VALUES($1,$2,$3)`, [digest(token), userId, expiresAt]);
  });
  res.status(201).json({ userId, nickname, token, expiresAt: expiresAt.toISOString() });
}));

router.get('/community-chat/state', route(async (req, res) => {
  const actor = await requireChatPerson(req);
  const params = parse(GetCommunityChatStateQueryParams, req.query);
  const roomId = params.roomId ? uuid(params.roomId) : COMMUNITY_CHAT_SHARED_ROOM_ID;
  assertGuestRoom(req, roomId);
  await assertPublicRoom(pool, roomId, actor.id);
  res.json(GetCommunityChatStateResponse.parse(await getCommunityChatState(actor.id, roomId)));
}));

router.get('/community-chat/rooms', route(async (req, res) => {
  const actor = await requireChatPerson(req);
  const rooms = await getCommunityChatRooms(actor.id);
  res.json(GetCommunityChatRoomsResponse.parse(isGuestRequest(req)
    ? { ...rooms, rooms: rooms.rooms.filter(room => room.id === COMMUNITY_CHAT_SHARED_ROOM_ID), roomNotices: [] }
    : rooms));
}));

router.get('/community-chat/room-payment-settings', route(async (req, res) => {
  await requireChatPerson(req);
  return fail(410, 'Oda talepleri ücretsizdir; ödeme bilgileri artık kullanılmıyor.');
}));

router.patch('/community-chat/room-notices/read', route(async (req, res) => {
  const actor = await requirePerson(req);
  await pool.query(`UPDATE community_chat_room_notices SET read_at=now()
    WHERE recipient_id=$1 AND read_at IS NULL`, [actor.id]);
  res.status(204).end();
}));

router.post('/community-chat/room-requests', route(async (req, res) => {
  await requirePerson(req);
  return fail(410, 'Yeni özel odalar yalnızca IBAN ödemesi ve yönetici doğrulamasıyla açılır. Sohbet abonelik ekranını kullan.');
}));

router.post('/community-chat/room-requests/:id/receipt', route(async (req, res) => {
  await requirePerson(req);
  return fail(410, 'Oda talepleri ücretsizdir; resim veya ödeme belgesi gerekmiyor.');
}));

router.post('/community-chat/room-requests/:id/receipt/complete', route(async (req, res) => {
  await requirePerson(req);
  return fail(410, 'Oda talepleri ücretsizdir; resim veya ödeme belgesi gerekmiyor.');
}));

router.get('/community-chat/room-requests/:id/receipt', route(async (req, res) => {
  const actor = await requirePerson(req);
  const requestId = uuid(req.params.id);
  const request = (await pool.query<{
    requester_id: string; receipt_client_id: string | null; receipt_ready: boolean;
  }>(`SELECT requester_id,receipt_client_id,receipt_ready FROM community_chat_room_requests WHERE id=$1`, [requestId])).rows[0];
  if (!request || !request.receipt_ready || !request.receipt_client_id) return fail(404, 'Resim bulunamadı.');
  if (request.requester_id !== actor.id) {
    const role = (await pool.query<{ role: string }>(
      'SELECT role FROM afilli_auth_accounts WHERE user_id=$1 AND NOT disabled', [actor.id],
    )).rows[0]?.role;
    if (role !== 'admin' && role !== 'management' && role !== 'superadmin') return fail(403, 'Bu resme erişim iznin yok.');
  }
  res.set({
    'Content-Type': 'image/jpeg',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private,no-store',
    Pragma: 'no-cache',
    'Content-Disposition': 'inline',
  });
  const stream = communityChatRoomProofObject(`${requestId}/${request.receipt_client_id}/receipt.jpg`).createReadStream();
  stream.once('error', () => { if (!res.headersSent) res.status(404).end(); else res.destroy(); });
  res.once('close', () => stream.destroy());
  stream.pipe(res);
}));

router.get('/community-chat/rooms/:roomId/mutes', route(async (req, res) => {
  const actor = await requirePerson(req);
  const params = parse(GetCommunityChatRoomMutesParams, req.params);
  const roomId = uuid(params.roomId);
  await assertRoomOperator(pool, actor.id, roomId);
  const rows = await pool.query(`SELECT m.user_id AS "userId",u.nickname,m.muted_until AS "mutedUntil",
      m.reason,m.muted_by AS "mutedBy",m.created_at AS "createdAt"
    FROM community_chat_room_mutes m JOIN community_users u ON u.id=m.user_id
    WHERE m.room_id=$1 AND m.muted_until>now() ORDER BY m.muted_until,m.user_id`, [roomId]);
  res.json(GetCommunityChatRoomMutesResponse.parse(rows.rows.map(row => ({
    ...row, mutedUntil: new Date(row.mutedUntil).toISOString(), createdAt: new Date(row.createdAt).toISOString(),
  }))));
}));

router.put('/community-chat/rooms/:roomId/mutes/:userId', route(async (req, res) => {
  const actor = await requirePerson(req);
  const params = parse(MuteCommunityChatRoomUserParams, req.params);
  const input = parse(MuteCommunityChatRoomUserBody, req.body);
  const roomId = uuid(params.roomId);
  const mutedUntil = new Date(input.mutedUntil);
  const now = Date.now();
  if (!Number.isFinite(mutedUntil.getTime()) || mutedUntil.getTime() < now + 60_000 || mutedUntil.getTime() > now + 30 * 24 * 60 * 60_000) {
    return fail(400, 'Sessize alma süresi 1 dakika ile 30 gün arasında olmalı.');
  }
  const reason = reasonText(input.reason);
  const result = await transaction(async db => {
    await assertRoomOperator(db, actor.id, roomId);
    if (actor.id === params.userId) return fail(409, 'Kendini bu odada sessize alamazsın.');
    if (await isPlatformOwner(db, params.userId)) return fail(403, 'Sahip hesabı odada sessize alınamaz.');
    const target = (await db.query<{ role: string | null; nickname: string }>(`SELECT a.role,u.nickname
      FROM community_users u LEFT JOIN afilli_auth_accounts a ON a.user_id=u.id AND NOT a.disabled
      WHERE u.id=$1 FOR UPDATE OF u`, [params.userId])).rows[0];
    if (!target) return fail(404, 'Kullanıcı bulunamadı.');
    if (target.role === 'admin' || target.role === 'management' || target.role === 'superadmin') return fail(409, 'Yönetici hesabı sessize alınamaz.');
    const row = (await db.query(`INSERT INTO community_chat_room_mutes(room_id,user_id,muted_until,reason,muted_by,created_at)
      VALUES($1,$2,$3,$4,$5,now()) ON CONFLICT(room_id,user_id) DO UPDATE SET
        muted_until=excluded.muted_until,reason=excluded.reason,muted_by=excluded.muted_by,created_at=now()
      RETURNING user_id AS "userId",$6::text AS nickname,muted_until AS "mutedUntil",
        reason,muted_by AS "mutedBy",created_at AS "createdAt"`,
    [roomId, params.userId, mutedUntil, reason, actor.id, target.nickname])).rows[0];
    await audit(db, actor.id, 'community_chat.room_user_mute', 'community_chat_room_user', params.userId, reason,
      { roomId, mutedUntil: mutedUntil.toISOString() });
    await notifyCommunityChat(db, 'state', roomId);
    return row;
  });
  res.json(MuteCommunityChatRoomUserResponse.parse({
    ...result, mutedUntil: new Date(result.mutedUntil).toISOString(), createdAt: new Date(result.createdAt).toISOString(),
  }));
}));

router.post('/community-chat/rooms/:roomId/kicks/:userId', route(async (req, res) => {
  const actor = await requirePerson(req);
  const params = parse(MuteCommunityChatRoomUserParams, req.params);
  const roomId = uuid(params.roomId);
  await transaction(async db => {
    const room = (await db.query<{ owner_id: string | null; is_system: boolean }>(
      `SELECT owner_id,is_system FROM community_chat_rooms
       WHERE id=$1 AND closed_at IS NULL AND (expires_at IS NULL OR expires_at>now()) FOR SHARE`,
      [roomId],
    )).rows[0];
    if (!room) return fail(404, 'Bu oda bulunamadı.');
    await requireRoomAccess(db, roomId, actor.id);
    const targetIsPlatformOwner = await isPlatformOwner(db, params.userId);

    const actorRole = (await db.query<{ role: string }>(
      'SELECT role FROM afilli_auth_accounts WHERE user_id=$1 AND NOT disabled', [actor.id],
    )).rows[0]?.role as AdminRole | undefined;
    const target = (await db.query<{ nickname: string; role: string | null }>(
      `SELECT u.nickname,a.role FROM community_users u
       LEFT JOIN afilli_auth_accounts a ON a.user_id=u.id AND NOT a.disabled
       WHERE u.id=$1 FOR UPDATE OF u`,
      [params.userId],
    )).rows[0];
    if (!target) return fail(404, 'Kullanıcı bulunamadı.');
    const targetRole = target.role ?? (params.userId.startsWith('guest_') ? 'user' : null);
    const isRoomOwner = !room.is_system && room.owner_id === actor.id;
    if (!canKickCommunityChatUser({
      actorRole: actorRole ?? null,
      targetRole: targetRole as import('@workspace/api-zod').AdminRole | null,
      isRoomOwner,
      isSelf: actor.id === params.userId,
      isPlatformOwner: targetIsPlatformOwner,
    })) return fail(403, 'Bu kullanıcıyı odadan çıkarma yetkin yok.');
    await audit(db, actor.id, 'community_chat.room_user_kick', 'community_chat_room_user', params.userId,
      'Kullanıcı odadan çıkarıldı; yeniden katılım engellenmedi.', { roomId, nickname: target.nickname });
    await notifyCommunityChatKick(db, params.userId, roomId);
  });
  res.status(204).end();
}));

router.delete('/community-chat/rooms/:roomId/mutes/:userId', route(async (req, res) => {
  const actor = await requirePerson(req);
  const params = parse(UnmuteCommunityChatRoomUserParams, req.params);
  const roomId = uuid(params.roomId);
  await transaction(async db => {
    await assertRoomOperator(db, actor.id, roomId);
    const result = await db.query('DELETE FROM community_chat_room_mutes WHERE room_id=$1 AND user_id=$2 RETURNING user_id',
      [roomId, params.userId]);
    if (result.rowCount) {
      await audit(db, actor.id, 'community_chat.room_user_unmute', 'community_chat_room_user', params.userId,
        'Operatör bu odadaki sessizliği kaldırdı.', { roomId });
      await notifyCommunityChat(db, 'state', roomId);
    }
  });
  res.status(204).end();
}));

router.get('/community-chat/settings', route(async (req, res) => {
  const actor = await requireChatPerson(req);
  const roomId = req.query.roomId ? uuid(req.query.roomId) : COMMUNITY_CHAT_SHARED_ROOM_ID;
  assertGuestRoom(req, roomId);
  await assertPublicRoom(pool, roomId, actor.id);
  res.json(GetCommunityChatSettingsResponse.parse(await getCommunityChatSettings()));
}));

router.get('/community-chat/preferences', route(async (req, res) => {
  const actor = await requireChatPerson(req);
  res.json(GetCommunityChatPreferencesResponse.parse(await communityChatPreferences(actor.id)));
}));

router.put('/community-chat/preferences', route(async (req, res) => {
  const actor = await requireChatPerson(req);
  const input = parse(SetCommunityChatPreferencesBody, req.body);
  const roomColorIncluded = input.roomColor !== undefined;
  if (input.roomColor !== undefined && input.roomColor !== null
    && !['blue', 'purple', 'ice_blue', 'orange', 'burgundy'].includes(input.roomColor)) {
    return fail(400, 'Kişisel sohbet arka planı için sunulan beş renkten birini seç.');
  }
  const styleIncluded = input.staffTextColor !== undefined || input.staffBubbleColor !== undefined || input.staffNameColor !== undefined;
  if (!roomColorIncluded && !styleIncluded) return fail(400, 'Güncellenecek bir sohbet tercihi seç.');
  if (styleIncluded && (input.staffTextColor === undefined || input.staffBubbleColor === undefined)) {
    return fail(400, 'Mesaj metni ve balon rengi birlikte gönderilmeli.');
  }
  const staffNameColor = input.staffNameColor === undefined ? input.staffTextColor : input.staffNameColor;
  if (styleIncluded && !isAccessibleStaffMessageStyle(input.staffTextColor, input.staffBubbleColor, staffNameColor)) {
    return fail(400, 'İsim, metin ve balon renkleri arasında yeterli kontrast yok.');
  }
  await transaction(async db => {
    if (styleIncluded) {
      const granted = await db.query(`SELECT 1 FROM afilli_auth_accounts a
        JOIN community_chat_user_preferences p ON p.user_id=a.user_id
        WHERE a.user_id=$1 AND NOT a.disabled AND p.staff_style_permission`, [actor.id]);
      if (!granted.rowCount) return fail(403, 'Mesaj görünümü için yönetici izni gerekir.');
    }
    await db.query(`INSERT INTO community_chat_user_preferences(user_id,room_color,staff_text_color,staff_bubble_color,staff_name_color,updated_at)
        VALUES($1,$2,$3,$4,$5,now())
        ON CONFLICT(user_id) DO UPDATE SET
          room_color=CASE WHEN $7 THEN excluded.room_color ELSE community_chat_user_preferences.room_color END,
          staff_text_color=CASE WHEN $6 THEN excluded.staff_text_color ELSE community_chat_user_preferences.staff_text_color END,
          staff_bubble_color=CASE WHEN $6 THEN excluded.staff_bubble_color ELSE community_chat_user_preferences.staff_bubble_color END,
          staff_name_color=CASE WHEN $6 THEN excluded.staff_name_color ELSE community_chat_user_preferences.staff_name_color END,
          updated_at=now()`,
    [actor.id, input.roomColor ?? null, input.staffTextColor ?? null, input.staffBubbleColor ?? null,
      staffNameColor ?? null, styleIncluded, roomColorIncluded]);
    if (styleIncluded) {
      await notifyCommunityChat(db, 'appearance');
      await identityEvent(db, actor.id);
    }
  });
  res.json(SetCommunityChatPreferencesResponse.parse(await communityChatPreferences(actor.id)));
}));

router.put('/community-chat/users/:userId/message-style-permission', route(async (req, res) => {
  const actor = await requirePerson(req);
  const { userId } = parse(SetCommunityChatMessageStylePermissionParams, req.params);
  const input = parse(SetCommunityChatMessageStylePermissionBody, req.body);
  if (userId === actor.id) return fail(403, 'Kendi iznini buradan değiştiremezsin.');
  const result = await transaction(async db => {
    const actorRole = (await db.query<{ role: AdminRole }>(
      'SELECT role FROM afilli_auth_accounts WHERE user_id=$1 AND NOT disabled FOR SHARE', [actor.id],
    )).rows[0]?.role;
    if (!actorRole || !['admin', 'management', 'superadmin'].includes(actorRole)) {
      return fail(403, 'Mesaj görünümü iznini yalnızca yöneticiler değiştirebilir.');
    }
    const target = (await db.query<{ role: AdminRole }>(
      'SELECT role FROM afilli_auth_accounts WHERE user_id=$1 AND NOT disabled FOR UPDATE', [userId],
    )).rows[0];
    if (!target) return fail(404, 'Etkin kullanıcı hesabı bulunamadı.');
    if (!canManageRole(actorRole, target.role)) return fail(403, 'Eşit veya üst yetkili bir kullanıcı yönetilemez.');
    const previous = !!(await db.query(
      'SELECT 1 FROM community_chat_user_preferences WHERE user_id=$1 AND staff_style_permission', [userId],
    )).rowCount;
    if (input.enabled) {
      await db.query(`INSERT INTO community_chat_user_preferences(user_id,staff_style_permission,updated_at)
        VALUES($1,true,now()) ON CONFLICT(user_id) DO UPDATE
        SET staff_style_permission=true,updated_at=now()`, [userId]);
    } else {
      await db.query(`UPDATE community_chat_user_preferences SET staff_style_permission=false,
        staff_text_color=NULL,staff_bubble_color=NULL,staff_name_color=NULL,updated_at=now() WHERE user_id=$1`, [userId]);
    }
    if (previous !== input.enabled) {
      await audit(db, actor.id, 'community_chat.message_style_permission', 'account', userId,
        input.enabled ? 'Kişisel sohbet mesaj görünümü izni verildi.' : 'Kişisel sohbet mesaj görünümü izni kaldırıldı.',
        { enabled: input.enabled, previous });
      await notifyCommunityChat(db, 'appearance');
      await identityEvent(db, userId);
    }
    return { userId, enabled: input.enabled };
  });
  res.json(SetCommunityChatMessageStylePermissionResponse.parse(result));
}));

router.get('/community-chat/online', route(async (req, res) => {
  const actor = await requireChatPerson(req);
  const params = parse(GetCommunityChatOnlineQueryParams, req.query);
  const roomId = params.roomId ? uuid(params.roomId) : COMMUNITY_CHAT_SHARED_ROOM_ID;
  assertGuestRoom(req, roomId);
  await assertPublicRoom(pool, roomId, actor.id);
  res.json(GetCommunityChatOnlineResponse.parse(await getCommunityChatOnline(roomId, actor.id)));
}));

router.get('/community-chat/messages', route(async (req, res) => {
  const actor = await requireChatPerson(req);
  const params = parse(GetCommunityChatMessagesQueryParams, req.query);
  const roomId = params.roomId ? uuid(params.roomId) : COMMUNITY_CHAT_SHARED_ROOM_ID;
  assertGuestRoom(req, roomId);
  await assertPublicRoom(pool, roomId, actor.id);
  if (params.cursor && (!/^(0|[1-9][0-9]{0,18})$/.test(params.cursor) || BigInt(params.cursor) > 9223372036854775807n)) {
    return fail(400, 'Mesaj sırası geçersiz.');
  }
  res.json(GetCommunityChatMessagesResponse.parse(await getCommunityChatMessages(params.cursor, actor.id, roomId)));
}));

router.get('/community-chat/changes', route(async (req, res) => {
  const actor = await requireChatPerson(req);
  const params = parse(GetCommunityChatChangesQueryParams, req.query);
  const roomId = params.roomId ? uuid(params.roomId) : COMMUNITY_CHAT_SHARED_ROOM_ID;
  assertGuestRoom(req, roomId);
  await assertPublicRoom(pool, roomId, actor.id);
  if (!/^(0|[1-9][0-9]{0,18})$/.test(params.after) || BigInt(params.after) > 9223372036854775807n) {
    return fail(400, 'Sohbet güncelleme sırası geçersiz.');
  }
  res.json(GetCommunityChatChangesResponse.parse(await getCommunityChatChanges(params.after, actor.id, roomId)));
}));

export async function persistCommunityChatMessage(db: Transaction, actorId: string, input: CommunityChatMessageInput) {
  const roomId = input.roomId ? uuid(input.roomId) : COMMUNITY_CHAT_SHARED_ROOM_ID;
  const body = input.body.trim();
  const bookId = input.bookId ? uuid(input.bookId) : null;
  const replyToId = input.replyToId ? uuid(input.replyToId) : null;
  if (!body && !input.gif && !input.uploadId && !bookId) return fail(400, 'Boş mesaj gönderilemez.');
  if (input.gif && input.uploadId) return fail(400, 'Tek gönderimde bir fotoğraf veya GIF seç.');
  if (bookId && (input.gif || input.uploadId)) return fail(400, 'Kitap paylaşımını fotoğraf veya GIF ile aynı gönderime ekleyemezsin.');
  const gif = input.gif?.provider === 'afilli'
    ? await resolveLibraryGif(input.gif, db)
    : validateGif(input.gif);
  const hashInput: unknown[] = [body, gif, input.uploadId ?? null];
  if (bookId) hashInput.push(bookId);
  if (replyToId) hashInput.push(replyToId);
  if (input.style) hashInput.push(input.style);
  if (roomId !== COMMUNITY_CHAT_SHARED_ROOM_ID) hashInput.push('room', roomId);
  const payloadHash = createHash('sha256').update(JSON.stringify(hashInput)).digest('hex');

  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-room-content:${roomId}`]);
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-send:${actorId}:${input.clientId}`]);
  await assertPublicRoom(db, roomId, actorId);
  const previous = (await db.query<{ id: string; payload_hash: string; room_id: string; sequence: string }>(
    'SELECT id,payload_hash,room_id,sequence::text FROM community_chat_messages WHERE sender_id=$1 AND client_id=$2 FOR UPDATE',
    [actorId, input.clientId],
  )).rows[0];
  if (previous) {
    if (previous.payload_hash !== payloadHash) return fail(409, 'Bu gönderim kimliği başka bir mesaja ait. İlk mesaj korunuyor.');
    const clearEvent = await getLatestCommunityChatClearEvent(previous.room_id, db);
    if (clearEvent && BigInt(previous.sequence) <= BigInt(clearEvent.sequence)) {
      return fail(410, 'Bu mesaj sohbet temizlendiği için artık görünmüyor.');
    }
    return previous.id;
  }
  const moderationReplay = await getCommunityChatTermViolationReplay(db, actorId, input.clientId, payloadHash);
  if (moderationReplay) return moderationReplay;
  await assertNotMuted(actorId, db, roomId);
  await assertCanCommunicate(db, actorId);
  const messageStyle = await resolveChatMessageStyle(actorId, input.style, roomId, db);
  const moderation = await checkAndRecordCommunityChatTermViolation(db, actorId, input, roomId, payloadHash);
  if (moderation) return moderation;
  if (replyToId) {
    const clearEvent = await getLatestCommunityChatClearEvent(roomId, db);
    const target = (await db.query<{ id: string }>(
      'SELECT id FROM community_chat_messages WHERE id=$1 AND room_id=$2 AND deleted_at IS NULL AND sequence>$3::bigint FOR SHARE',
      [replyToId, roomId, clearEvent?.sequence ?? '0'],
    )).rows[0];
    if (!target) return fail(422, 'Yanıtlanacak mesaj bulunamadı veya silindi.');
  }

  let type: 'text' | 'photo' | 'gif' | 'voice' | 'book' = gif ? 'gif' : bookId ? 'book' : 'text';
  let durationMs: number | null = null;
  if (bookId) {
    const book = (await db.query<{ id: string }>(`SELECT b.id FROM authored_books b
      WHERE b.id=$1 AND b.author_id=$2 AND ${publicBook('b')} FOR SHARE OF b`,
    [bookId, actorId])).rows[0];
    if (!book) return fail(422, 'Yalnızca kendine ait ve yayımlanmış kitapları paylaşabilirsin.');
  }
  if (input.uploadId) {
    const upload = (await db.query<{ owner_id: string | null; kind: string; ready: boolean; duration_ms: number | null; delete_requested_at: Date | null; purged_at: Date | null }>(
      'SELECT owner_id,kind,ready,duration_ms,delete_requested_at,purged_at FROM community_chat_uploads WHERE id=$1 FOR UPDATE',
      [uuid(input.uploadId)],
    )).rows[0];
    if (!upload || upload.owner_id !== actorId || !upload.ready || upload.delete_requested_at || upload.purged_at
      || (upload.kind !== 'photo' && upload.kind !== 'audio')) {
      return fail(422, 'Dosya hazır değil veya bu gönderime ait değil.');
    }
    if (upload.kind === 'audio') {
      const voiceLimitSeconds = roomId === COMMUNITY_CHAT_SHARED_ROOM_ID
        ? await getChatMembershipFeatureLimit(actorId, 'voice_duration', db) : null;
      const maxVoiceDuration = Math.min(600_000, Math.max(60, voiceLimitSeconds ?? 60) * 1000);
      if (typeof upload.duration_ms !== 'number' || upload.duration_ms < 1_000 || upload.duration_ms > maxVoiceDuration) {
        return fail(422, `Sesli mesaj 1–${Math.floor(maxVoiceDuration / 1000)} saniye arasında olmalı.`);
      }
      type = 'voice';
      durationMs = upload.duration_ms;
    } else type = 'photo';
  }
  const recent = (await db.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM community_chat_messages WHERE sender_id=$1 AND created_at>now()-interval '1 minute'",
    [actorId],
  )).rows[0];
  if (recent.count >= 60) return fail(429, 'Çok hızlı mesaj gönderiyorsun. Biraz bekleyip tekrar dene.');

  const result = (await db.query<{ id: string }>(`INSERT INTO community_chat_messages(
      room_id,sender_id,client_id,payload_hash,body,type,gif,style,media_id,duration_ms,shared_book_id,reply_to_id,media_expires_at)
    VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11,$12,
      CASE WHEN $6 IN ('photo','gif') THEN now()+interval '30 days' ELSE NULL END)
    RETURNING id`, [
    roomId, actorId, input.clientId, payloadHash, body, type, gif ? JSON.stringify(gif) : null,
    messageStyle ? JSON.stringify(messageStyle) : null, input.uploadId ?? null, durationMs, bookId, replyToId,
  ])).rows[0];
  if (replyToId) {
    await db.query(`UPDATE community_chat_messages
      SET change_sequence=nextval('community_chat_messages_change_sequence_seq')
      WHERE id=$1 AND deleted_at IS NULL`, [replyToId]);
  }
  await notifyCommunityChat(db, 'sync', roomId);
  return result.id;
}

router.post('/community-chat/messages', route(async (req, res) => {
  const actor = await requireChatPerson(req);
  const input = parse(SendCommunityChatMessageBody, req.body);
  const roomId = input.roomId ?? COMMUNITY_CHAT_SHARED_ROOM_ID;
  assertGuestRoom(req, roomId);
  if (isGuestRequest(req) && (input.bookId || input.replyToId)) {
    return fail(403, 'Misafirler ana salonda kitap paylaşamaz veya mesaja yanıt veremez.');
  }
  if (roomId === COMMUNITY_CHAT_WRITER_ROOM_ID && (input.bookId || input.replyToId)) {
    return fail(403, 'Yazar Sohbeti odasında kitap paylaşımı ve yanıtlama kapalıdır.');
  }
  const outcome = await transaction((db) => persistCommunityChatMessage(db, actor.id, input));
  if (typeof outcome !== 'string') {
    return communityChatModerationFailure(outcome);
  }
  const id = outcome;
  const result = await getCommunityChatMessageById(id, actor.id);
  if (!result) return fail(500, 'Mesaj kaydedildi ancak okunamadı. Sohbeti yenile.');
  res.status(201).json(SendCommunityChatMessageResponse.parse(result));
  void processAfilliBotMention(actor.id, id, roomId).catch((error: unknown) => {
    req.log.warn({ errorType: error instanceof Error ? error.name : 'Unknown' }, 'Afilli Bot oda yanıtı tamamlanamadı');
  });
}));

router.put('/community-chat/messages/:id/like', route(async (req, res) => {
  const actor = await requirePerson(req), id = uuid(req.params.id);
  const input = parse(SetCommunityChatMessageLikeBody, req.body);
  await transaction(async db => {
    const message = (await db.query<{ id: string; room_id: string; sequence: string }>(
      'SELECT id,room_id,sequence::text FROM community_chat_messages WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [id],
    )).rows[0];
    if (!message) return fail(404, 'Mesaj bulunamadı veya silindi.');
    const clearEvent = await getLatestCommunityChatClearEvent(message.room_id, db);
    if (clearEvent && BigInt(message.sequence) <= BigInt(clearEvent.sequence)) return fail(404, 'Mesaj bulunamadı veya silindi.');
    await assertNotMuted(actor.id, db, message.room_id);
    await assertCanCommunicate(db, actor.id);
    const changed = input.liked
      ? await db.query(`INSERT INTO community_chat_message_reactions(message_id,user_id,kind,emoji)
          VALUES($1,$2,'like',NULL) ON CONFLICT(message_id,user_id,kind) DO NOTHING RETURNING message_id`, [id, actor.id])
      : await db.query(`DELETE FROM community_chat_message_reactions
          WHERE message_id=$1 AND user_id=$2 AND kind='like' RETURNING message_id`, [id, actor.id]);
    if (changed.rowCount) {
      await db.query(`UPDATE community_chat_messages SET change_sequence=nextval('community_chat_messages_change_sequence_seq') WHERE id=$1`, [id]);
      await notifyCommunityChat(db, 'sync', message.room_id);
    }
  });
  const result = await getCommunityChatMessageById(id, actor.id);
  if (!result) return fail(404, 'Mesaj bulunamadı.');
  res.json(SendCommunityChatMessageResponse.parse(result));
}));

router.put('/community-chat/messages/:id/reaction', route(async (req, res) => {
  const actor = await requirePerson(req), id = uuid(req.params.id);
  const input = parse(SetCommunityChatMessageReactionBody, req.body);
  const vipReaction = input.emoji && ['💞', '✨', '⭐', '🔥', '🎉', '💎'].includes(input.emoji);
  await transaction(async db => {
    const message = (await db.query<{ id: string; room_id: string; sequence: string }>(
      'SELECT id,room_id,sequence::text FROM community_chat_messages WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [id],
    )).rows[0];
    if (!message) return fail(404, 'Mesaj bulunamadı veya silindi.');
    const clearEvent = await getLatestCommunityChatClearEvent(message.room_id, db);
    if (clearEvent && BigInt(message.sequence) <= BigInt(clearEvent.sequence)) return fail(404, 'Mesaj bulunamadı veya silindi.');
    await assertNotMuted(actor.id, db, message.room_id);
    await assertCanCommunicate(db, actor.id);
    if (vipReaction && (message.room_id !== COMMUNITY_CHAT_SHARED_ROOM_ID
      || !(await isChatMembershipFeatureEnabled(actor.id, 'reactions', db)))) {
      return fail(403, 'Bu tepki yalnızca etkin VIP/Premium ana sohbet üyelerine açıktır.');
    }
    const changed = input.emoji
      ? await db.query(`INSERT INTO community_chat_message_reactions(message_id,user_id,kind,emoji)
          VALUES($1,$2,'reaction',$3)
          ON CONFLICT(message_id,user_id,kind) DO UPDATE SET emoji=excluded.emoji
          WHERE community_chat_message_reactions.emoji IS DISTINCT FROM excluded.emoji RETURNING message_id`,
        [id, actor.id, input.emoji])
      : await db.query(`DELETE FROM community_chat_message_reactions
          WHERE message_id=$1 AND user_id=$2 AND kind='reaction' RETURNING message_id`, [id, actor.id]);
    if (changed.rowCount) {
      await db.query(`UPDATE community_chat_messages SET change_sequence=nextval('community_chat_messages_change_sequence_seq') WHERE id=$1`, [id]);
      await notifyCommunityChat(db, 'sync', message.room_id);
    }
  });
  const result = await getCommunityChatMessageById(id, actor.id);
  if (!result) return fail(404, 'Mesaj bulunamadı.');
  res.json(SendCommunityChatMessageResponse.parse(result));
}));

router.put('/community-chat/typing', route(async (req, res) => {
  const actor = await requireChatPerson(req);
  const input = parse(SetCommunityChatTypingBody, req.body);
  const roomId = input.roomId ? uuid(input.roomId) : COMMUNITY_CHAT_SHARED_ROOM_ID;
  const connectionId = input.connectionId ? uuid(input.connectionId) : null;
  if (roomId !== COMMUNITY_CHAT_SHARED_ROOM_ID) {
    return fail(403, 'VIP yazıyor göstergesi yalnızca ana toplu sohbette kullanılabilir.');
  }
  await transaction(async (db) => {
    if (input.typing) {
      await assertPublicRoom(db, roomId, actor.id);
      await assertNotMuted(actor.id, db, roomId);
      await assertCanCommunicate(db, actor.id);
      if (!(await isChatMembershipFeatureEnabled(actor.id, 'typing', db))) {
        return fail(403, 'VIP yazıyor göstergesi için etkin sohbet üyeliği gerekir.');
      }
    }
    const updated = await db.query(`UPDATE chat_room_presence
      SET typing_started_at=CASE WHEN $3
            THEN CASE WHEN typing_until>clock_timestamp() AND typing_started_at IS NOT NULL
              THEN typing_started_at ELSE clock_timestamp() END
            ELSE NULL END,
          typing_until=CASE WHEN $3 THEN clock_timestamp()+interval '4 seconds' ELSE NULL END
      WHERE room_id=$1 AND user_id=$2 AND expires_at>clock_timestamp()
        AND ($4::uuid IS NULL OR connection_id=$4)`,
    [roomId, actor.id, input.typing, connectionId]);
    if (!updated.rowCount && input.typing) return fail(409, 'Sohbet bağlantısı yenileniyor. Tekrar dene.');
    if (updated.rowCount) await notifyCommunityChat(db, 'presence', roomId);
  });
  res.status(204).end();
}));

router.put('/community-chat/messages/:id/highlight', route(async (req, res) => {
  const actor = await requireChatPerson(req), id = uuid(req.params.id);
  const input = parse(SetCommunityChatMessageHighlightBody, req.body);
  await transaction(async (db) => {
    const row = (await db.query<{ sender_id: string; room_id: string; sequence: string; deleted_at: Date | null }>(
      'SELECT sender_id,room_id,sequence::text,deleted_at FROM community_chat_messages WHERE id=$1 FOR UPDATE', [id],
    )).rows[0];
    if (!row || row.deleted_at) return fail(404, 'Mesaj bulunamadı veya silindi.');
    if (row.sender_id !== actor.id) return fail(403, 'Yalnızca kendi mesajını öne çıkarabilirsin.');
    if (row.room_id !== COMMUNITY_CHAT_SHARED_ROOM_ID) {
      return fail(403, 'Mesaj öne çıkarma yalnızca ana toplu sohbette kullanılabilir.');
    }
    await assertPublicRoom(db, row.room_id, actor.id);
    await assertNotMuted(actor.id, db, row.room_id);
    await assertCanCommunicate(db, actor.id);
    const limitSeconds = input.highlighted
      ? await getChatMembershipFeatureLimit(actor.id, 'highlight', db)
      : null;
    if (input.highlighted && (limitSeconds === null || limitSeconds < 1)) {
      return fail(403, 'Mesaj öne çıkarmak için etkin VIP/Premium hakkı gerekir.');
    }
    await db.query(`UPDATE community_chat_messages
      SET highlighted_until=CASE WHEN $2 THEN clock_timestamp()+make_interval(secs=>$3)
        ELSE NULL END,change_sequence=nextval('community_chat_messages_change_sequence_seq')
      WHERE id=$1`, [id, input.highlighted, limitSeconds ?? 0]);
    await notifyCommunityChat(db, 'sync', row.room_id);
  });
  const message = await getCommunityChatMessageById(id, actor.id);
  if (!message) return fail(404, 'Mesaj bulunamadı.');
  res.json(SetCommunityChatMessageHighlightResponse.parse(message));
}));

router.patch('/community-chat/messages/:id', route(async (req, res) => {
  const actor = await requireChatPerson(req), id = uuid(req.params.id);
  const input = parse(EditCommunityChatMessageBody, req.body);
  const clientId = moderationClientId(input.clientId, actor.id, 'public_chat', id, input.body);
  const payloadHash = moderationPayloadHash('public_chat', id, input.body);
  const body = input.body.trim();
  const editOutcome = await transaction(async db => {
    const initial = (await db.query<{ room_id: string }>(
      'SELECT room_id FROM community_chat_messages WHERE id=$1', [id],
    )).rows[0];
    if (!initial) return fail(404, 'Mesaj bulunamadı.');
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-room-content:${initial.room_id}`]);
    const row = (await db.query<{
      sender_id: string; room_id: string; sequence: string; type: string; body: string; deleted_at: Date | null;
    }>(`SELECT sender_id,room_id,sequence::text,type,body,deleted_at
      FROM community_chat_messages WHERE id=$1 FOR UPDATE`, [id])).rows[0];
    if (!row || row.deleted_at) return fail(404, 'Mesaj bulunamadı veya silindi.');
    if (row.sender_id !== actor.id) return fail(403, 'Yalnızca kendi mesajını düzenleyebilirsin.');
    if (row.type === 'system') return fail(409, 'Sistem mesajları düzenlenemez.');
    if (!body && row.type === 'text') return fail(400, 'Metin mesajı boş olamaz.');
    const clearEvent = await getLatestCommunityChatClearEvent(row.room_id, db);
    if (clearEvent && BigInt(row.sequence) <= BigInt(clearEvent.sequence)) return fail(404, 'Mesaj bulunamadı veya silindi.');
    const moderationReplay = await getCommunityChatTermViolationReplay(db, actor.id, clientId, payloadHash);
    if (moderationReplay) return moderationReplay;
    await assertPublicRoom(db, row.room_id, actor.id);
    await assertNotMuted(actor.id, db, row.room_id);
    await assertCanCommunicate(db, actor.id);
    const moderation = await checkAndRecordUserTextViolation(db, actor.id, { body, clientId }, {
      source: 'public_chat', targetId: id, roomId: row.room_id, payloadHash,
    });
    if (moderation) return moderation;
    if (row.body === body) return row.room_id;
    await db.query(`UPDATE community_chat_messages
      SET body=$2,change_sequence=nextval('community_chat_messages_change_sequence_seq')
      WHERE id=$1`, [id, body]);
    // Reply previews contain this message's text, so advance those rows too.
    await db.query(`UPDATE community_chat_messages
      SET change_sequence=nextval('community_chat_messages_change_sequence_seq')
      WHERE reply_to_id=$1 AND deleted_at IS NULL`, [id]);
    await notifyCommunityChat(db, 'sync', row.room_id);
    return row.room_id;
  });
  if (isCommunityChatModerationResult(editOutcome)) return communityChatModerationFailure(editOutcome);
  const message = await getCommunityChatMessageById(id, actor.id);
  if (!message) return fail(404, 'Mesaj bulunamadı.');
  res.json(EditCommunityChatMessageResponse.parse(message));
}));

router.delete('/community-chat/messages/:id', route(async (req, res) => {
  const actor = await requirePerson(req), id = uuid(req.params.id);
  await transaction(async db => {
    const initial = (await db.query<{ room_id: string }>(
      'SELECT room_id FROM community_chat_messages WHERE id=$1', [id],
    )).rows[0];
    if (!initial) return fail(404, 'Mesaj bulunamadı.');
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-room-content:${initial.room_id}`]);
    const row = (await db.query<{ sender_id: string; media_id: string | null; deleted_at: Date | null; reply_to_id: string | null; room_id: string; sequence: string }>(
      'SELECT sender_id,media_id,deleted_at,reply_to_id,room_id,sequence::text FROM community_chat_messages WHERE id=$1 FOR UPDATE', [id],
    )).rows[0];
    if (!row) return fail(404, 'Mesaj bulunamadı.');
    const clearEvent = await getLatestCommunityChatClearEvent(row.room_id, db);
    if (clearEvent && BigInt(row.sequence) <= BigInt(clearEvent.sequence)) return fail(404, 'Mesaj bulunamadı.');
    if (!(await adminRole(actor.id, db))) return fail(403, 'Mesajları yalnızca yöneticiler silebilir.');
    if (row.deleted_at) return;
    if (row.media_id) await db.query(
      'UPDATE community_chat_uploads SET delete_requested_at=coalesce(delete_requested_at,now()) WHERE id=$1', [row.media_id],
    );
    await db.query(`UPDATE community_chat_messages SET body='',gif=NULL,media_id=NULL,duration_ms=NULL,shared_book_id=NULL,
      deleted_at=now(),change_sequence=nextval('community_chat_messages_change_sequence_seq') WHERE id=$1`, [id]);
    if (row.reply_to_id) {
      await db.query(`UPDATE community_chat_messages
        SET change_sequence=nextval('community_chat_messages_change_sequence_seq')
        WHERE id=$1 AND deleted_at IS NULL`, [row.reply_to_id]);
    }
    await db.query(`UPDATE community_chat_messages
      SET change_sequence=nextval('community_chat_messages_change_sequence_seq')
      WHERE reply_to_id=$1 AND deleted_at IS NULL`, [id]);
    await notifyCommunityChat(db, 'sync', row.room_id);
  });
  const message = await getCommunityChatMessageById(id, actor.id);
  if (!message) return fail(404, 'Mesaj bulunamadı.');
  res.json(DeleteCommunityChatMessageResponse.parse(message));
}));

router.post('/community-chat/uploads', route(async (req, res) => {
  const actor = await requireChatPerson(req);
  const input = parse(RequestCommunityChatUploadBody, req.body);
  const kind = input.kind as 'photo' | 'audio' | 'background';
  if (isGuestRequest(req) && kind === 'background') return fail(403, 'Misafirler sohbet arka planı yükleyemez.');
  if (kind === 'background') {
    if (!(await superAdminRole(actor.id))) return fail(403, 'Ortak arka plan yüklemesini yalnızca superadmin yapabilir.');
  } else {
    await assertNotMuted(actor.id, pool);
    await transaction(db => assertCanCommunicate(db, actor.id));
  }
  if (!isCommunityChatContentType(kind, input.contentType)) return fail(400, 'Desteklenmeyen dosya türü.');
  if (input.size > communityChatUploadLimit(kind)) return fail(400, 'Dosya boyutu sınırı aşıldı.');

  const expiresAt = Date.now() + 900_000;
  const upload = await transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-upload-owner:${actor.id}:${input.clientId}`]);
    const previous = (await db.query<{ id: string; kind: string; content_type: string; size: number; ready: boolean; delete_requested_at: Date | null }>(
      'SELECT id,kind,content_type,size,ready,delete_requested_at FROM community_chat_uploads WHERE owner_id=$1 AND client_id=$2 FOR UPDATE',
      [actor.id, input.clientId],
    )).rows[0];
    if (previous) {
      if (previous.delete_requested_at) return fail(410, 'Bu yükleme artık kullanılamıyor.');
      if (previous.kind !== kind || previous.content_type !== input.contentType || previous.size !== input.size) {
        return fail(409, 'Bu yükleme kimliği başka bir dosyaya ait.');
      }
      if (!previous.ready) await db.query(`UPDATE community_chat_uploads
        SET source_put_until=greatest(source_put_until,$2) WHERE id=$1`, [previous.id, new Date(expiresAt + 60_000)]);
      return previous;
    }
    const quota = (await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM community_chat_uploads
      WHERE owner_id=$1 AND created_at>now()-interval '24 hours'`, [actor.id])).rows[0];
    if (quota.count >= 200) return fail(429, 'Günlük sohbet dosyası sınırına ulaştın. Daha sonra tekrar dene.');
    const id = randomUUID();
    await db.query(`INSERT INTO community_chat_uploads(id,owner_id,client_id,kind,content_type,size,source_put_until)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [id, actor.id, input.clientId, kind, input.contentType, input.size, new Date(expiresAt + 60_000)]);
    return { id, kind, content_type: input.contentType, size: input.size, ready: false, delete_requested_at: null };
  });
  res.json(RequestCommunityChatUploadResponse.parse({
    id: upload.id,
    ready: upload.ready,
    uploadUrl: upload.ready ? null : await communityChatUploadUrl(`${upload.id}`, expiresAt),
    contentType: upload.content_type,
  }));
}));

router.post('/community-chat/uploads/:id/complete', route(async (req, res) => {
  const actor = await requireChatPerson(req), id = uuid(req.params.id);
  if (isGuestRequest(req) && !(await pool.query(
    "SELECT 1 FROM community_chat_uploads WHERE id=$1 AND owner_id=$2 AND kind IN ('photo','audio')",
    [id, actor.id],
  )).rowCount) return fail(404, 'Dosya bulunamadı.');
  const isSuperAdmin = await superAdminRole(actor.id);
  const result = await completeCommunityChatUpload(id, actor.id, isSuperAdmin);
  res.json(CompleteCommunityChatUploadResponse.parse(result));
}));

router.get('/community-chat/media/:id', route(async (req, res) => {
  const actor = await requireChatPerson(req);
  const id = uuid(req.params.id);
  const linkedMessage = (await pool.query<{ room_id: string; sequence: string }>(
    `SELECT room_id,sequence::text FROM community_chat_messages
     WHERE media_id=$1 AND deleted_at IS NULL AND (media_expires_at IS NULL OR media_expires_at>now()) LIMIT 1`, [id],
  )).rows[0];
  if (isGuestRequest(req) && linkedMessage && linkedMessage.room_id !== COMMUNITY_CHAT_WRITER_ROOM_ID) {
    return fail(404, 'Sohbet görseli bulunamadı veya süresi doldu.');
  }
  if (linkedMessage) {
    await requireRoomAccess(pool, linkedMessage.room_id, actor.id, isGuestRequest(req));
    const clearEvent = await getLatestCommunityChatClearEvent(linkedMessage.room_id);
    if (clearEvent && BigInt(linkedMessage.sequence) <= BigInt(clearEvent.sequence)) {
      return fail(404, 'Sohbet görseli bulunamadı veya süresi doldu.');
    }
  }
  if (!linkedMessage) {
    const rooms = (await pool.query<{ room_id: string }>(`SELECT room_id FROM chat_room_themes WHERE background_upload_id=$1
      UNION SELECT r.id FROM community_chat_rooms r
        WHERE r.archived_at IS NULL AND EXISTS(
          SELECT 1 FROM community_chat_settings s WHERE s.id=true AND s.background_upload_id=$1
        )`, [id])).rows;
    let allowed = false;
    for (const room of rooms) {
      try { await requireRoomAccess(pool, room.room_id, actor.id, isGuestRequest(req)); allowed = true; break; }
      catch (error) { if (!(error instanceof CommunityError) || ![403,404].includes(error.status)) throw error; }
    }
    if (!allowed) return fail(404, 'Medya bulunamadı.');
  }
  const row = (await pool.query<{ kind: 'photo' | 'audio' | 'background'; content_type: string }>(`SELECT u.kind,u.content_type
    FROM community_chat_uploads u
    WHERE u.id=$1 AND u.ready AND u.delete_requested_at IS NULL AND u.purged_at IS NULL AND (
      (u.kind='background' AND (EXISTS(SELECT 1 FROM community_chat_settings s WHERE s.background_upload_id=u.id)
        OR EXISTS(SELECT 1 FROM chat_room_themes s WHERE s.background_upload_id=u.id)))
      OR EXISTS(SELECT 1 FROM community_chat_messages m WHERE m.media_id=u.id AND m.deleted_at IS NULL
        AND (m.media_expires_at IS NULL OR m.media_expires_at>now())
        AND ((u.kind='photo' AND m.type='photo') OR (u.kind='audio' AND m.type='voice'))))`,
  [id])).rows[0];
  if (!row) return fail(404, 'Sohbet görseli bulunamadı veya süresi doldu.');
  res.set({
    'Content-Type': row.kind === 'background' || row.kind === 'photo' ? 'image/jpeg' : row.content_type,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private,no-store',
    Pragma: 'no-cache',
    'Content-Disposition': 'inline',
  });
  const key = row.kind === 'audio' ? `${id}/source` : `${id}/image`;
  const file = communityChatObject(key);
  const [metadata] = await file.getMetadata().catch(() => [null]);
  const contentLength = Number(metadata?.size);
  if (Number.isFinite(contentLength) && contentLength > 0) {
    res.setHeader('Content-Length', String(contentLength));
  }
  const stream = file.createReadStream();
  stream.once('error', () => { if (!res.headersSent) res.status(404).end(); else res.destroy(); });
  res.once('close', () => stream.destroy());
  stream.pipe(res);
}));

router.get('/community-chat-events', route(async (req, res) => {
  await openCommunityChatEvents(req, res);
}));

export default router;
