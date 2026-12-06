import { Router, type IRouter } from 'express';
import { pool } from '@workspace/db';
import {
  ClearCommunityChatBody,
  ClearCommunityChatQueryParams,
  CloseAdminCommunityChatRoomResponse,
  CloseAdminCommunityChatRoomBody,
  ReopenAdminCommunityChatRoomResponse,
  ReopenAdminCommunityChatRoomBody,
  GetAdminCommunityChatMutesResponse,
  GetAdminCommunityChatRoomsResponse,
  GetAdminCommunityChatRoomRequestsResponse,
  MuteCommunityChatUserBody,
  MuteCommunityChatUserParams,
  MuteCommunityChatUserResponse,
  UnmuteCommunityChatUserParams,
  DecideAdminCommunityChatRoomRequestBody,
  DecideAdminCommunityChatRoomRequestParams,
  DecideAdminCommunityChatRoomRequestResponse,
  UpdateCommunityChatSettingsBody,
  UpdateCommunityChatSettingsResponse,
  ClearCommunityChatResponse,
  UpdateCommunityChatRoomPaymentSettingsBody,
  UpdateCommunityChatRoomPaymentSettingsResponse,
} from '@workspace/api-zod';
import { randomUUID } from 'node:crypto';
import { COMMUNITY_CHAT_SHARED_ROOM_ID } from '@workspace/db';
import { audit, adminActor, adminWrite, reasonText } from '../lib/admin';
import { fail, parse, route, uuid } from '../lib/community';
import { COMMUNITY_CHAT_RADIO_URL, getCommunityChatSettings, getLatestCommunityChatClearEvent, getCommunityChatRoomPaymentSettings } from '../lib/community-chat-read';
import { notifyCommunityChat } from '../lib/community-chat-events';
import { isPlatformOwner } from '../lib/platform-owner';
import { canManageRole } from '../lib/role-policy';
import { changeChatRoomLifecycle } from '../lib/chat-room-lifecycle';

type AdminCommunityChatDependencies = {
  adminWrite?: typeof adminWrite;
};

export function createAdminCommunityChatRouter(dependencies: AdminCommunityChatDependencies = {}): IRouter {
const router: IRouter = Router();
const writeAdmin = dependencies.adminWrite ?? adminWrite;

router.put('/admin/community-chat/room-payment-settings', route(async (req, res) => {
  const input = parse(UpdateCommunityChatRoomPaymentSettingsBody, req.body);
  await writeAdmin(req, true, async (db, actor) => {
    await db.query(`INSERT INTO community_chat_room_payment_settings
      (id,fee_try,duration_days,payment_in,payee_name,payment_description,updated_by,updated_at)
      VALUES(true,$1,$2,$3,$4,$5,$6,now())
      ON CONFLICT(id) DO UPDATE SET fee_try=excluded.fee_try,duration_days=excluded.duration_days,
        payment_in=excluded.payment_in,payee_name=excluded.payee_name,
        payment_description=excluded.payment_description,updated_by=excluded.updated_by,updated_at=now()`,
    [input.feeTry, input.durationDays, input.paymentIn.trim(), input.payeeName.trim(), input.paymentDescription.trim(), actor.id]);
    await audit(db, actor.id, 'community_chat.room_payment_settings_update', 'community_chat', 'room_payment_settings',
      'Ücretli oda ödeme bilgileri güncellendi.', { feeTry: input.feeTry, durationDays: input.durationDays });
  });
  res.json(UpdateCommunityChatRoomPaymentSettingsResponse.parse(await getCommunityChatRoomPaymentSettings()));
}));

router.put('/admin/community-chat/settings', route(async (req, res) => {
  const input = parse(UpdateCommunityChatSettingsBody, req.body);
  const roomId = input.roomId ?? '00000000-0000-0000-0000-000000000000';
  await writeAdmin(req, false, async (db, actor) => {
    const room = (await db.query(`SELECT id FROM community_chat_rooms WHERE id=$1 AND archived_at IS NULL FOR UPDATE`, [roomId])).rows[0];
    if (!room) return fail(404, 'Oda bulunamadı.');
    const current = (await db.query<{ background_upload_id: string | null }>(
      `SELECT background_upload_id FROM chat_room_themes WHERE room_id=$1
       UNION ALL SELECT background_upload_id FROM community_chat_settings WHERE id=true
         AND $1='00000000-0000-0000-0000-000000000000' LIMIT 1`, [roomId],
    )).rows[0]?.background_upload_id ?? null;
    if (input.backgroundUploadId) {
      const upload = (await db.query<{ id: string }>(`SELECT id FROM community_chat_uploads
        WHERE id=$1 AND (owner_id=$2 OR id=$3) AND kind='background' AND ready
          AND delete_requested_at IS NULL AND purged_at IS NULL FOR UPDATE`,
      [input.backgroundUploadId, actor.id, current])).rows[0];
      if (!upload) return fail(422, 'Arka plan görseli hazır değil veya sana ait değil.');
    }
    const result = await db.query(`INSERT INTO chat_room_themes(room_id,background_color,background_upload_id,updated_by,updated_at)
      VALUES($4,$1,$2,$3,now()) ON CONFLICT(room_id) DO UPDATE SET background_color=excluded.background_color,
      background_upload_id=excluded.background_upload_id,updated_by=excluded.updated_by,updated_at=now()`,
    [input.backgroundColor, input.backgroundUploadId, actor.id, roomId]);
    if (roomId === '00000000-0000-0000-0000-000000000000') {
      await db.query(`INSERT INTO community_chat_settings(id,background_color,background_upload_id,updated_by,updated_at)
        VALUES(true,$1,$2,$3,now()) ON CONFLICT(id) DO UPDATE SET background_color=excluded.background_color,
        background_upload_id=excluded.background_upload_id,updated_by=excluded.updated_by,updated_at=now()`,
      [input.backgroundColor, input.backgroundUploadId, actor.id]);
    }
    if (current && current !== input.backgroundUploadId) {
      await db.query(`UPDATE community_chat_uploads SET delete_requested_at=coalesce(delete_requested_at,now())
        WHERE id=$1 AND kind='background'
        AND NOT EXISTS(SELECT 1 FROM chat_room_themes WHERE background_upload_id=$1)
        AND NOT EXISTS(SELECT 1 FROM community_chat_settings WHERE background_upload_id=$1)`, [current]);
    }
    await audit(db, actor.id, 'community_chat.settings_update', 'community_chat', 'settings',
      'Oda görünümü güncellendi.', { roomId, backgroundColor: input.backgroundColor, backgroundChanged: current !== input.backgroundUploadId });
    await notifyCommunityChat(db, 'settings', roomId);
    return result;
  });
  res.json(UpdateCommunityChatSettingsResponse.parse(await getCommunityChatSettings(roomId)));
}));

router.delete('/admin/community-chat/messages', route(async (req, res) => {
  const params = parse(ClearCommunityChatQueryParams, req.query);
  const input = req.body === undefined ? { clientId: randomUUID() } : parse(ClearCommunityChatBody, req.body);
  const roomId = params.roomId ? uuid(params.roomId) : COMMUNITY_CHAT_SHARED_ROOM_ID;
  const result = await writeAdmin(req, false, async (db, actor) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-room-content:${roomId}`]);
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-clear-request:${actor.id}:${input.clientId}`]);
    const previous = (await db.query<{ changes: { clearedCount?: number } }>(`SELECT changes FROM admin_audit
      WHERE actor_id=$1 AND action='community_chat.clear' AND target_type='community_chat_room'
        AND target_id=$2 AND changes->>'clientId'=$3
      ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE`,
    [actor.id, roomId, input.clientId])).rows[0];
    if (previous) return { clearedCount: Number(previous.changes.clearedCount ?? 0), changed: false };

    const previousClear = await getLatestCommunityChatClearEvent(roomId, db);
    const boundary = previousClear?.sequence ?? '0';
    const visible = (await db.query<{ count: number; active_count: number }>(`SELECT count(*)::int AS count,
        count(*) FILTER (WHERE deleted_at IS NULL)::int AS active_count
      FROM community_chat_messages WHERE room_id=$1 AND sequence>$2::bigint`, [roomId, boundary])).rows[0];
    const hiddenCount = visible?.count ?? 0;
    const clearedCount = visible?.active_count ?? 0;
    const auditId = randomUUID();
    if (!hiddenCount) {
      await db.query(`INSERT INTO admin_audit(id,actor_id,action,target_type,target_id,reason,changes)
        VALUES($1,$2,'community_chat.clear','community_chat_room',$3,'Yönetici sohbeti temizledi.',
          $4::jsonb)`, [auditId, actor.id, roomId, JSON.stringify({ clientId: input.clientId, clearedCount: 0 })]);
      return { clearedCount: 0, changed: false };
    }

    await db.query(`UPDATE community_chat_uploads u SET delete_requested_at=coalesce(u.delete_requested_at,now())
      FROM community_chat_messages m
      WHERE m.media_id=u.id AND m.room_id=$1 AND m.sequence>$2::bigint AND u.kind IN ('photo','audio')`, [roomId, boundary]);
    const sequence = (await db.query<{ sequence: string }>(
      `SELECT nextval(pg_get_serial_sequence('community_chat_messages','sequence'))::text AS sequence`,
    )).rows[0].sequence;
    const changeSequence = (await db.query<{ sequence: string }>(
      `SELECT nextval('community_chat_messages_change_sequence_seq')::text AS sequence`,
    )).rows[0].sequence;
    const changes = { clientId: input.clientId, clearedCount, hiddenCount, eventSequence: sequence, changeSequence };
    await db.query(`INSERT INTO admin_audit(id,actor_id,action,target_type,target_id,reason,changes)
      VALUES($1,$2,'community_chat.clear','community_chat_room',$3,'Yönetici sohbeti temizledi.',$4::jsonb)`,
    [auditId, actor.id, roomId, JSON.stringify(changes)]);
    await notifyCommunityChat(db);
    return { clearedCount, changed: true };
  });
  res.json(ClearCommunityChatResponse.parse({ clearedCount: result.clearedCount }));
}));

router.get('/admin/community-chat/rooms', route(async (req, res) => {
  await adminActor(req);
  if (req.query.includeAll !== undefined && !['true','false'].includes(String(req.query.includeAll))) return fail(400, 'Geçersiz oda filtresi.');
  const result = await pool.query(`SELECT r.id,r.title,r.description,r.is_system AS "isSystem",
      r.owner_id AS "operatorId",u.nickname AS "operatorNickname",r.created_at AS "createdAt",
      r.closed_at AS "closedAt",r.archived_at AS "archivedAt",r.expires_at AS "expiresAt"
    FROM community_chat_rooms r
    LEFT JOIN community_users u ON u.id=r.owner_id
    WHERE ($1 OR (NOT r.is_system AND r.archived_at IS NULL))
    ORDER BY r.created_at DESC,r.id LIMIT 200`, [req.query.includeAll === 'true']);
  res.json(GetAdminCommunityChatRoomsResponse.parse(result.rows.map(row => ({
    ...row,
    createdAt: new Date(row.createdAt),
    closedAt: row.closedAt ? new Date(row.closedAt) : null,
    archivedAt: row.archivedAt ? new Date(row.archivedAt) : null,
    expiresAt: row.expiresAt ? new Date(row.expiresAt) : null,
  }))));
}));

router.post('/admin/community-chat/rooms/:roomId/close', route(async (req, res) => {
  const roomId = uuid(req.params.roomId);
  const result = await writeAdmin(req, false, (db, actor) => changeChatRoomLifecycle(db, roomId, actor.id, {
    ...(parse(CloseAdminCommunityChatRoomBody, req.body ?? {}) ?? {}), action: 'close',
  }));
  res.json(CloseAdminCommunityChatRoomResponse.parse(result));
}));

router.post('/admin/community-chat/rooms/:roomId/reopen', route(async (req, res) => {
  const roomId = uuid(req.params.roomId);
  const result = await writeAdmin(req, false, (db, actor) => changeChatRoomLifecycle(db, roomId, actor.id, {
    ...(parse(ReopenAdminCommunityChatRoomBody, req.body ?? {}) ?? {}), action: 'reopen',
  }));
  res.json(ReopenAdminCommunityChatRoomResponse.parse(result));
}));

router.get('/admin/community-chat/room-requests', route(async (req, res) => {
  await adminActor(req);
  const result = await pool.query(`SELECT q.id,q.title,q.description,q.status,q.room_id AS "roomId",
      q.decision_reason AS "decisionReason",q.created_at AS "createdAt",q.decided_at AS "decidedAt",
      q.fee_try AS "feeTry",q.duration_days AS "durationDays",q.receipt_client_id AS "receiptClientId",q.receipt_ready AS "receiptReady",
      q.requester_id AS "requesterId",u.nickname AS "requesterNickname"
    FROM community_chat_room_requests q JOIN community_users u ON u.id=q.requester_id
    WHERE q.status='pending' ORDER BY q.created_at,q.id LIMIT 100`);
  res.json(GetAdminCommunityChatRoomRequestsResponse.parse(result.rows.map(row => ({
    ...row,
    createdAt: new Date(row.createdAt),
    decidedAt: row.decidedAt ? new Date(row.decidedAt) : null,
  }))));
}));

router.put('/admin/community-chat/room-requests/:id', route(async (req, res) => {
  const params = parse(DecideAdminCommunityChatRoomRequestParams, req.params);
  const input = parse(DecideAdminCommunityChatRoomRequestBody, req.body);
  const requestId = uuid(params.id);
  const reason = reasonText(input.reason);
  const result = await writeAdmin(req, false, async (db, actor) => {
    const request = (await db.query<{
      id: string; requester_id: string; title: string; description: string; status: string; room_id: string | null;
      duration_days: number; receipt_ready: boolean;
    }>(
      'SELECT id,requester_id,title,description,status,room_id,duration_days,receipt_ready FROM community_chat_room_requests WHERE id=$1 FOR UPDATE',
      [requestId],
    )).rows[0];
    if (!request) return fail(404, 'Oda isteği bulunamadı.');
    const expectedStatus = input.decision === 'approve' ? 'approved' : 'rejected';
    if (request.status !== 'pending' && request.status !== expectedStatus) return fail(409, 'Bu istek daha önce farklı şekilde sonuçlandırılmış.');
    if (request.status === 'pending' && input.decision === 'approve' && !request.receipt_ready) {
      return fail(409, 'Onaylamadan önce ödeme resmini kontrol et.');
    }

    let roomId = request.room_id;
    if (request.status === 'pending') {
      if (input.decision === 'approve') {
        roomId = randomUUID();
        await db.query(`INSERT INTO community_chat_rooms(id,owner_id,title,description,is_system,created_at,expires_at)
          VALUES($1,$2,$3,$4,false,now(),now()+($5 * interval '1 day'))`,
        [roomId, request.requester_id, request.title, request.description, request.duration_days]);
      }
      await db.query(`UPDATE community_chat_room_requests SET status=$2,room_id=$3,decision_reason=$4,
        decided_by=$5,decided_at=now() WHERE id=$1`,
      [request.id, expectedStatus, roomId, reason || null, actor.id]);
      await audit(db, actor.id, `community_chat.room_request_${input.decision}`, 'community_chat_room_request',
        request.id, reason || `Oda isteği ${input.decision === 'approve' ? 'onaylandı' : 'reddedildi'}.`,
        { requesterId: request.requester_id, roomId });
      const noticeKind = input.decision === 'approve' ? 'room_request_approved' : 'room_request_rejected';
      const noticeMessage = input.decision === 'approve'
        ? `“${request.title}” oda isteğin onaylandı. Odan artık kullanıma açık.`
        : `“${request.title}” oda isteğin reddedildi.${reason ? ` Açıklama: ${reason}` : ''}`;
      await db.query(`INSERT INTO community_chat_room_notices(room_id,recipient_id,kind,event_key,message)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(event_key) DO NOTHING`,
      [roomId, request.requester_id, noticeKind, `room-request-${request.id}`, noticeMessage]);
      await notifyCommunityChat(db, 'rooms');
    }
    const row = (await db.query(`SELECT q.id,q.title,q.description,q.status,q.room_id AS "roomId",
        q.fee_try AS "feeTry",q.duration_days AS "durationDays",q.receipt_client_id AS "receiptClientId",q.receipt_ready AS "receiptReady",
        q.decision_reason AS "decisionReason",q.created_at AS "createdAt",q.decided_at AS "decidedAt",
        q.requester_id AS "requesterId",u.nickname AS "requesterNickname"
      FROM community_chat_room_requests q JOIN community_users u ON u.id=q.requester_id
      WHERE q.id=$1`, [request.id])).rows[0];
    return {
      ...row,
      createdAt: new Date(row.createdAt),
      decidedAt: row.decidedAt ? new Date(row.decidedAt) : null,
    };
  });
  res.json(DecideAdminCommunityChatRoomRequestResponse.parse(result));
}));

router.get('/admin/community-chat/mutes', route(async (req, res) => {
  await adminActor(req);
  const result = await pool.query(`SELECT m.user_id AS "userId",u.nickname,m.muted_until AS "mutedUntil",
      m.reason,m.muted_by AS "mutedBy",m.created_at AS "createdAt"
    FROM community_chat_mutes m JOIN community_users u ON u.id=m.user_id
    WHERE m.muted_until>now() ORDER BY m.muted_until,m.user_id`);
  res.json(GetAdminCommunityChatMutesResponse.parse(result.rows.map(row => ({
    ...row,
    mutedUntil: new Date(row.mutedUntil).toISOString(),
    createdAt: new Date(row.createdAt).toISOString(),
  }))));
}));

router.put('/admin/community-chat/mutes/:userId', route(async (req, res) => {
  const params = parse(MuteCommunityChatUserParams, req.params);
  const input = parse(MuteCommunityChatUserBody, req.body);
  const mutedUntil = new Date(input.mutedUntil);
  const now = Date.now();
  if (!Number.isFinite(mutedUntil.getTime()) || mutedUntil.getTime() < now + 60_000 || mutedUntil.getTime() > now + 30 * 24 * 60 * 60_000) {
    return fail(400, 'Sessize alma süresi 1 dakika ile 30 gün arasında olmalı.');
  }
  const reason = reasonText(input.reason);
  const result = await writeAdmin(req, false, async (db, actor) => {
    if (actor.id === params.userId) return fail(409, 'Kendi sohbet erişimini kapatamazsın.');
    if (await isPlatformOwner(db, params.userId)) return fail(403, 'Sahip hesabı sohbetten kısıtlanamaz.');
    const target = (await db.query<{ role: string | null; nickname: string }>(`SELECT a.role,u.nickname
      FROM community_users u LEFT JOIN afilli_auth_accounts a ON a.user_id=u.id AND NOT a.disabled
      WHERE u.id=$1 FOR UPDATE OF u`, [params.userId])).rows[0];
    if (!target) return fail(404, 'Kullanıcı bulunamadı.');
    const targetRole = target.role ?? (params.userId.startsWith('guest_') ? 'user' : null);
    if (!targetRole || !canManageRole(actor.role, targetRole as 'user' | 'vip' | 'master' | 'operator' | 'admin' | 'management' | 'superadmin')) {
      return fail(409, 'Bu hesaba sohbet kısıtlaması uygulanamaz.');
    }
    const row = (await db.query(`INSERT INTO community_chat_mutes(user_id,muted_until,reason,muted_by,created_at)
      VALUES($1,$2,$3,$4,now()) ON CONFLICT(user_id) DO UPDATE SET
        muted_until=excluded.muted_until,reason=excluded.reason,muted_by=excluded.muted_by,created_at=now()
      RETURNING user_id AS "userId",$5::text AS nickname,muted_until AS "mutedUntil",
        reason,muted_by AS "mutedBy",created_at AS "createdAt"`,
    [params.userId, mutedUntil, reason, actor.id, target.nickname])).rows[0];
    await audit(db, actor.id, 'community_chat.user_mute', 'community_chat_user', params.userId, reason,
      { mutedUntil: mutedUntil.toISOString() });
    await notifyCommunityChat(db, 'state');
    return row;
  });
  res.json(MuteCommunityChatUserResponse.parse({
    ...result, mutedUntil: new Date(result.mutedUntil).toISOString(), createdAt: new Date(result.createdAt).toISOString(),
  }));
}));

router.delete('/admin/community-chat/mutes/:userId', route(async (req, res) => {
  const params = parse(UnmuteCommunityChatUserParams, req.params);
  await writeAdmin(req, false, async (db, actor) => {
    const result = await db.query('DELETE FROM community_chat_mutes WHERE user_id=$1 RETURNING user_id', [params.userId]);
    if (result.rowCount) {
      await audit(db, actor.id, 'community_chat.user_unmute', 'community_chat_user', params.userId,
        'Yönetici sohbet sessizliğini kaldırdı.', {});
      await notifyCommunityChat(db, 'state');
    }
  });
  res.status(204).end();
}));

return router;
}

export default createAdminCommunityChatRouter();
