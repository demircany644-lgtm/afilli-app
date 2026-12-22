import { Router, type IRouter } from 'express';
import { pool } from '@workspace/db';
import {
  ClearCommunityChatBody,
  ClearCommunityChatQueryParams,
  CreateAdminCommunityChatRoomBody,
  UpdateAdminCommunityChatRoomBody,
  DeleteAdminCommunityChatRoomBody,
  DeleteAdminCommunityChatRoomResponse,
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
  CancelAdminCommunityChatRoomRequestBody,
  CancelAdminCommunityChatRoomRequestParams,
  CancelAdminCommunityChatRoomRequestResponse,
  UpdateCommunityChatSettingsBody,
  UpdateCommunityChatSettingsResponse,
  GetAdminCommunityChatStaffRolesResponse,
  UpdateAdminCommunityChatStaffRolesBody,
  UpdateAdminCommunityChatStaffRolesResponse,
  ClearCommunityChatResponse,
  UpdateCommunityChatRoomPaymentSettingsBody,
  UpdateCommunityChatRoomPaymentSettingsResponse,
  CreateAdminCommunityChatBannedTermBody,
  type CommunityChatBannedTerm,
  type AdminCommunityChatModeration,
} from '@workspace/api-zod';
import { randomUUID } from 'node:crypto';
import { COMMUNITY_CHAT_SHARED_ROOM_ID } from '@workspace/db';
import { audit, adminActor, adminWrite, reasonText } from '../lib/admin';
import { fail, parse, route, uuid } from '../lib/community';
import { COMMUNITY_CHAT_RADIO_URL, getCommunityChatSettings, getLatestCommunityChatClearEvent, getCommunityChatRoomPaymentSettings } from '../lib/community-chat-read';
import { notifyCommunityChat } from '../lib/community-chat-events';
import { isPlatformOwner } from '../lib/platform-owner';
import { canManageRole } from '../lib/role-policy';
import { STAFF_ROLE_APPEARANCE, isAccessibleStaffRoleAppearance, type StaffRole } from '../lib/staff-styling';
import { getStaffRoleAppearances } from '../lib/staff-role-schema';
import { changeChatRoomLifecycle } from '../lib/chat-room-lifecycle';
import {
  COMMUNITY_CHAT_TERM_WARNING, communityChatAutomaticMuteReason, normalizeCommunityChatTerm,
  recordCommunityChatTermMuteLift, resetCommunityChatTermState,
} from '../lib/community-chat-term-moderation';

type AdminCommunityChatDependencies = {
  adminWrite?: typeof adminWrite;
};

export function createAdminCommunityChatRouter(dependencies: AdminCommunityChatDependencies = {}): IRouter {
const router: IRouter = Router();
const writeAdmin = dependencies.adminWrite ?? adminWrite;

router.put('/admin/community-chat/room-payment-settings', route(async (req, res) => {
  await adminActor(req);
  return fail(410, 'Oda talepleri ücretsizdir; ödeme bilgileri artık düzenlenmiyor.');
}));

router.put('/admin/community-chat/settings', route(async (req, res) => {
  const input = parse(UpdateCommunityChatSettingsBody, req.body);
  await writeAdmin(req, false, async (db, actor) => {
    if (actor.role !== 'superadmin') return fail(403, 'Ortak sohbet arka planını yalnızca superadmin değiştirebilir.');
    const current = (await db.query<{ background_upload_id: string | null }>(
      'SELECT background_upload_id FROM community_chat_settings WHERE id=true FOR UPDATE',
    )).rows[0]?.background_upload_id ?? null;
    if (input.backgroundUploadId) {
      const upload = (await db.query<{ id: string }>(`SELECT id FROM community_chat_uploads
        WHERE id=$1 AND (owner_id=$2 OR id=$3) AND kind='background' AND ready
          AND delete_requested_at IS NULL AND purged_at IS NULL FOR UPDATE`,
      [input.backgroundUploadId, actor.id, current])).rows[0];
      if (!upload) return fail(422, 'Arka plan görseli hazır değil veya sana ait değil.');
    }
    const result = await db.query(`INSERT INTO community_chat_settings(id,background_color,background_upload_id,updated_by,updated_at)
      VALUES(true,$1,$2,$3,now()) ON CONFLICT(id) DO UPDATE SET background_color=excluded.background_color,
      background_upload_id=excluded.background_upload_id,updated_by=excluded.updated_by,updated_at=now()`,
    [input.backgroundColor, input.backgroundUploadId, actor.id]);
    if (current && current !== input.backgroundUploadId) {
      await db.query(`UPDATE community_chat_uploads SET delete_requested_at=coalesce(delete_requested_at,now())
        WHERE id=$1 AND kind='background'
        AND NOT EXISTS(SELECT 1 FROM chat_room_themes WHERE background_upload_id=$1)
        AND NOT EXISTS(SELECT 1 FROM community_chat_settings WHERE background_upload_id=$1)`, [current]);
    }
    await audit(db, actor.id, 'community_chat.settings_update', 'community_chat', 'settings',
      'Tüm sohbet odalarının ortak görünümü güncellendi.',
      { backgroundColor: input.backgroundColor, backgroundChanged: current !== input.backgroundUploadId });
    await notifyCommunityChat(db, 'settings');
    return result;
  });
  res.json(UpdateCommunityChatSettingsResponse.parse(await getCommunityChatSettings()));
}));

router.get('/admin/community-chat/staff-roles', route(async (req, res) => {
  await adminActor(req);
  res.json(GetAdminCommunityChatStaffRolesResponse.parse({ items: await getStaffRoleAppearances() }));
}));

router.put('/admin/community-chat/staff-roles', route(async (req, res) => {
  const input = parse(UpdateAdminCommunityChatStaffRolesBody, req.body);
  const expectedRoles = Object.keys(STAFF_ROLE_APPEARANCE).sort();
  const receivedRoles = input.items.map((item) => item.role).sort();
  if (receivedRoles.length !== expectedRoles.length
    || receivedRoles.some((role, index) => role !== expectedRoles[index])) {
    return fail(400, 'Her yönetici kademesi için yalnızca bir renk gönder.');
  }
  if (input.items.some((item) => !isAccessibleStaffRoleAppearance(item.color, item.badgeTextColor))) {
    return fail(400, 'Rozet yazısı ile kademe rengi arasında en az 4,5:1 kontrast olmalı.');
  }

  const saved = await writeAdmin(req, false, async (db, actor) => {
    const before = await getStaffRoleAppearances(db);
    const beforeColors = before.map(({ role, color, badgeTextColor }) => ({ role, color, badgeTextColor }));
    const afterColors = [...input.items].sort((a, b) => a.role.localeCompare(b.role));
    const changed = JSON.stringify([...beforeColors].sort((a, b) => a.role.localeCompare(b.role))) !== JSON.stringify(afterColors);
    if (!changed) return before;

    for (const item of input.items) {
      await db.query(`INSERT INTO community_chat_staff_role_appearances(role,color,badge_text_color,updated_by,updated_at)
        VALUES($1,$2,$3,$4,now()) ON CONFLICT(role) DO UPDATE SET
          color=excluded.color,badge_text_color=excluded.badge_text_color,
          updated_by=excluded.updated_by,updated_at=now()`,
      [item.role as StaffRole, item.color, item.badgeTextColor, actor.id]);
    }
    const updated = await getStaffRoleAppearances(db);
    await audit(db, actor.id, 'community_chat.staff_role_appearance_update', 'community_chat',
      'staff_role_appearance', 'Yönetici kademelerinin görünüm renkleri güncellendi.',
      { before: beforeColors, after: updated.map(({ role, color, badgeTextColor }) => ({ role, color, badgeTextColor })) });
    await notifyCommunityChat(db, 'appearance');
    return updated;
  });
  res.json(UpdateAdminCommunityChatStaffRolesResponse.parse({ items: saved }));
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
  await adminActor(req, pool, true);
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

router.post('/admin/community-chat/rooms', route(async (req, res) => {
  const input = parse(CreateAdminCommunityChatRoomBody, req.body);
  const title = input.title.trim();
  const description = input.description.trim();
  if (!title) return fail(400, 'Oda adı boş olamaz.');
  const room = await writeAdmin(req, true, async (db, actor) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `community-chat-admin-room-create:${actor.id}:${input.clientId}`,
    ]);
    const previous = (await db.query<{ target_id: string; changes: { title?: string; description?: string } }>(
      `SELECT target_id,changes FROM admin_audit
       WHERE actor_id=$1 AND action='community_chat.room_create' AND changes->>'clientId'=$2
       ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE`,
      [actor.id, input.clientId],
    )).rows[0];
    if (previous) {
      if (previous.changes.title !== title || previous.changes.description !== description) {
        return fail(409, 'Bu istek kimliği farklı bir oda için kullanılmış.');
      }
      const existing = (await db.query(`SELECT r.id,r.title,r.description,r.is_system AS "isSystem",
          r.owner_id AS "operatorId",u.nickname AS "operatorNickname",r.created_at AS "createdAt",
          r.closed_at AS "closedAt",r.archived_at AS "archivedAt",r.expires_at AS "expiresAt"
        FROM community_chat_rooms r LEFT JOIN community_users u ON u.id=r.owner_id WHERE r.id=$1`,
      [previous.target_id])).rows[0];
      if (!existing) return fail(409, 'Oluşturulan oda artık bulunamıyor.');
      return existing;
    }
    const id = randomUUID();
    const created = (await db.query(`INSERT INTO community_chat_rooms(id,owner_id,title,description,is_system,created_at)
      VALUES($1,NULL,$2,$3,false,clock_timestamp())
      RETURNING id,title,description,is_system AS "isSystem",owner_id AS "operatorId",
        NULL::text AS "operatorNickname",created_at AS "createdAt",closed_at AS "closedAt",
        archived_at AS "archivedAt",expires_at AS "expiresAt"`,
    [id, title, description])).rows[0];
    await audit(db, actor.id, 'community_chat.room_create', 'community_chat_room', id,
      'En üst yönetici oda oluşturdu.', { clientId: input.clientId, title, description });
    await notifyCommunityChat(db, 'rooms');
    return created;
  });
  res.status(201).json(GetAdminCommunityChatRoomsResponse.element.parse({
    ...room, createdAt: new Date(room.createdAt), closedAt: room.closedAt ? new Date(room.closedAt) : null,
    archivedAt: room.archivedAt ? new Date(room.archivedAt) : null,
    expiresAt: room.expiresAt ? new Date(room.expiresAt) : null,
  }));
}));

router.patch('/admin/community-chat/rooms/:roomId', route(async (req, res) => {
  const roomId = uuid(req.params.roomId);
  const input = parse(UpdateAdminCommunityChatRoomBody, req.body);
  const title = input.title.trim();
  const description = input.description.trim();
  if (!title) return fail(400, 'Oda adı boş olamaz.');
  const room = await writeAdmin(req, true, async (db, actor) => {
    const previous = (await db.query<{ title: string; description: string }>(
      'SELECT title,description FROM community_chat_rooms WHERE id=$1 FOR UPDATE', [roomId],
    )).rows[0];
    if (!previous) return fail(404, 'Oda bulunamadı.');
    const updated = (await db.query(`UPDATE community_chat_rooms SET title=$2,description=$3
      WHERE id=$1 RETURNING id,title,description,is_system AS "isSystem",owner_id AS "operatorId",
        (SELECT nickname FROM community_users WHERE id=community_chat_rooms.owner_id) AS "operatorNickname",
        created_at AS "createdAt",closed_at AS "closedAt",archived_at AS "archivedAt",expires_at AS "expiresAt"`,
    [roomId, title, description])).rows[0];
    await audit(db, actor.id, 'community_chat.room_update', 'community_chat_room', roomId,
      'En üst yönetici oda adını veya açıklamasını güncelledi.', {
        before: previous, after: { title, description },
      });
    await notifyCommunityChat(db, 'rooms');
    return updated;
  });
  res.json(GetAdminCommunityChatRoomsResponse.element.parse({
    ...room, createdAt: new Date(room.createdAt), closedAt: room.closedAt ? new Date(room.closedAt) : null,
    archivedAt: room.archivedAt ? new Date(room.archivedAt) : null,
    expiresAt: room.expiresAt ? new Date(room.expiresAt) : null,
  }));
}));

router.delete('/admin/community-chat/rooms/:roomId', route(async (req, res) => {
  const roomId = uuid(req.params.roomId);
  const input = parse(DeleteAdminCommunityChatRoomBody, req.body);
  const result = await writeAdmin(req, true, async (db, actor) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `community-chat-room-content:${roomId}`,
    ]);
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `community-chat-room-delete:${actor.id}:${input.clientId}`,
    ]);
    const previous = (await db.query<{ target_id: string; changes: { deletedMessageCount?: number } }>(`
      SELECT target_id,changes FROM admin_audit
      WHERE actor_id=$1 AND action='community_chat.room_delete' AND target_type='community_chat_room'
        AND changes->>'clientId'=$2
      ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE`,
    [actor.id, input.clientId])).rows[0];
    if (previous) {
      if (previous.target_id !== roomId) return fail(409, 'Bu istek kimliği farklı bir oda için kullanılmış.');
      return { roomId, deletedMessageCount: Number(previous.changes.deletedMessageCount ?? 0) };
    }

    const room = (await db.query<{ title: string; description: string; is_system: boolean }>(
      'SELECT title,description,is_system FROM community_chat_rooms WHERE id=$1 FOR UPDATE', [roomId],
    )).rows[0];
    if (!room) return fail(404, 'Oda bulunamadı.');

    const messageCount = Number((await db.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM community_chat_messages WHERE room_id=$1', [roomId],
    )).rows[0]?.count ?? 0);
    const uploads = (await db.query<{ id: string }>(`
      SELECT media_id AS id FROM community_chat_messages WHERE room_id=$1 AND media_id IS NOT NULL
      UNION
      SELECT background_upload_id AS id FROM chat_room_themes WHERE room_id=$1 AND background_upload_id IS NOT NULL
      UNION
      SELECT u.id FROM community_chat_room_requests q
      JOIN community_chat_uploads u ON u.owner_id=q.requester_id AND u.client_id=q.receipt_client_id
      WHERE q.room_id=$1 AND q.receipt_client_id IS NOT NULL`,
    [roomId])).rows.map(row => row.id);

    await db.query('DELETE FROM chat_room_private_messages WHERE room_id=$1', [roomId]);
    await db.query('DELETE FROM chat_room_presence WHERE room_id=$1', [roomId]);
    await db.query('DELETE FROM chat_room_bans WHERE room_id=$1', [roomId]);
    await db.query('DELETE FROM chat_room_themes WHERE room_id=$1', [roomId]);
    await db.query('DELETE FROM community_chat_room_requests WHERE room_id=$1', [roomId]);
    await db.query('DELETE FROM community_chat_room_notices WHERE room_id=$1', [roomId]);
    await db.query('DELETE FROM community_chat_room_mutes WHERE room_id=$1', [roomId]);
    await db.query('DELETE FROM community_chat_term_violations WHERE room_id=$1', [roomId]);
    await db.query('DELETE FROM chat_room_lifecycle_requests WHERE room_id=$1', [roomId]);
    await db.query(`DELETE FROM community_chat_message_reactions r
      USING community_chat_messages m WHERE r.message_id=m.id AND m.room_id=$1`, [roomId]);
    await db.query('DELETE FROM community_chat_messages WHERE room_id=$1', [roomId]);
    if (uploads.length) {
      await db.query(`UPDATE community_chat_uploads u
        SET delete_requested_at=coalesce(u.delete_requested_at,clock_timestamp())
        WHERE u.id=ANY($1::uuid[])
          AND NOT EXISTS(SELECT 1 FROM community_chat_messages m WHERE m.media_id=u.id)
          AND NOT EXISTS(SELECT 1 FROM community_chat_settings s WHERE s.background_upload_id=u.id)
          AND NOT EXISTS(SELECT 1 FROM chat_room_themes t WHERE t.background_upload_id=u.id)`, [uploads]);
    }
    await db.query('DELETE FROM community_chat_rooms WHERE id=$1', [roomId]);
    await db.query(`DELETE FROM admin_audit
      WHERE (target_type='community_chat_room' AND target_id=$1)
        OR changes->>'roomId'=$1`, [roomId]);
    await audit(db, actor.id, 'community_chat.room_delete', 'community_chat_room', roomId,
      'En üst yönetici sohbet odasını ve ilişkili içeriği kalıcı olarak sildi.',
      { clientId: input.clientId, title: room.title, isSystem: room.is_system, deletedMessageCount: messageCount });
    await notifyCommunityChat(db, 'room_deleted', roomId);
    await notifyCommunityChat(db, 'rooms');
    return { roomId, deletedMessageCount: messageCount };
  });
  res.json(DeleteAdminCommunityChatRoomResponse.parse(result));
}));

router.post('/admin/community-chat/rooms/:roomId/close', route(async (req, res) => {
  const roomId = uuid(req.params.roomId);
  const result = await writeAdmin(req, true, (db, actor) => changeChatRoomLifecycle(db, roomId, actor.id, {
    ...(parse(CloseAdminCommunityChatRoomBody, req.body ?? {}) ?? {}), action: 'close',
  }));
  res.json(CloseAdminCommunityChatRoomResponse.parse(result));
}));

router.post('/admin/community-chat/rooms/:roomId/reopen', route(async (req, res) => {
  const roomId = uuid(req.params.roomId);
  const result = await writeAdmin(req, true, (db, actor) => changeChatRoomLifecycle(db, roomId, actor.id, {
    ...(parse(ReopenAdminCommunityChatRoomBody, req.body ?? {}) ?? {}), action: 'reopen',
  }));
  res.json(ReopenAdminCommunityChatRoomResponse.parse(result));
}));

router.get('/admin/community-chat/room-requests', route(async (req, res) => {
  const actor = await adminActor(req);
  if (actor.role !== 'superadmin') return fail(403, 'Oda isteklerini yalnızca superadmin yönetebilir.');
  const result = await pool.query(`SELECT q.id,q.title,q.description,q.status,q.room_id AS "roomId",
      q.decision_reason AS "decisionReason",q.created_at AS "createdAt",q.decided_at AS "decidedAt",
      q.fee_try AS "feeTry",q.duration_days AS "durationDays",q.receipt_client_id AS "receiptClientId",q.receipt_ready AS "receiptReady",
      q.requester_id AS "requesterId",u.nickname AS "requesterNickname"
    FROM community_chat_room_requests q JOIN community_users u ON u.id=q.requester_id
    WHERE q.status IN ('pending','approved')
    ORDER BY CASE WHEN q.status='pending' THEN 0 ELSE 1 END,q.created_at,q.id LIMIT 100`);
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
  const result = await writeAdmin(req, true, async (db, actor) => {
    const request = (await db.query<{
      id: string; requester_id: string; title: string; description: string; status: string; room_id: string | null;
       duration_days: number;
    }>(
      'SELECT id,requester_id,title,description,status,room_id,duration_days FROM community_chat_room_requests WHERE id=$1 FOR UPDATE',
      [requestId],
    )).rows[0];
    if (!request) return fail(404, 'Oda isteği bulunamadı.');
    if (request.status === 'pending' && input.decision === 'approve') {
      return fail(409, 'Eski ücretsiz oda isteği banka ödemesi doğrulanmadan onaylanamaz. Kullanıcı ücretli talep oluşturmalı.');
    }
    const expectedStatus = input.decision === 'approve' ? 'approved' : 'rejected';
    if (request.status !== 'pending' && request.status !== expectedStatus) return fail(409, 'Bu istek daha önce farklı şekilde sonuçlandırılmış.');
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

router.post('/admin/community-chat/room-requests/:id/cancel', route(async (req, res) => {
  const params = parse(CancelAdminCommunityChatRoomRequestParams, req.params);
  const input = parse(CancelAdminCommunityChatRoomRequestBody, req.body);
  const requestId = uuid(params.id);
  const reason = reasonText(input.reason);
  const result = await writeAdmin(req, true, async (db, actor) => {
    await db.query('SELECT pg_advisory_xact_lock(1128813137,hashtext($1))',
      [`chat-room-request-cancel:${actor.id}:${input.clientId}`]);
    const previous = (await db.query<{ target_id: string; changes: Record<string, unknown> | null }>(
      `SELECT target_id,changes FROM admin_audit WHERE actor_id=$1
        AND action='community_chat.room_request_cancel' AND target_type='community_chat_room_request'
        AND changes->>'clientId'=$2 LIMIT 1`, [actor.id, input.clientId],
    )).rows[0];
    if (previous) {
      if (previous.target_id !== requestId || previous.changes?.reason !== reason)
        return fail(409, 'İstek kimliği farklı bir iptal işlemi için kullanılmış.');
      const replay = (await db.query(`SELECT q.id,q.title,q.description,q.status,q.room_id AS "roomId",
          q.fee_try AS "feeTry",q.duration_days AS "durationDays",q.receipt_client_id AS "receiptClientId",q.receipt_ready AS "receiptReady",
          q.decision_reason AS "decisionReason",q.created_at AS "createdAt",q.decided_at AS "decidedAt",
          q.requester_id AS "requesterId",u.nickname AS "requesterNickname"
        FROM community_chat_room_requests q JOIN community_users u ON u.id=q.requester_id WHERE q.id=$1`,
      [requestId])).rows[0];
      if (!replay) return fail(404, 'Oda isteği bulunamadı.');
      return { ...replay, createdAt: new Date(replay.createdAt), decidedAt: replay.decidedAt ? new Date(replay.decidedAt) : null };
    }
    const request = (await db.query<{ id: string; requester_id: string; title: string; status: string; room_id: string | null }>(
      'SELECT id,requester_id,title,status,room_id FROM community_chat_room_requests WHERE id=$1 FOR UPDATE',
      [requestId],
    )).rows[0];
    if (!request) return fail(404, 'Oda isteği bulunamadı.');
    if (request.status !== 'approved' || !request.room_id)
      return fail(409, 'Yalnızca onaylanmış oda istekleri iptal edilebilir.');
    await changeChatRoomLifecycle(db, request.room_id, actor.id, {
      action: 'archive', clientId: input.clientId, reason,
    });
    await db.query(`UPDATE community_chat_room_requests SET status='cancelled',decision_reason=$2,
      decided_by=$3,decided_at=clock_timestamp() WHERE id=$1 AND status='approved'`,
    [request.id, reason, actor.id]);
    await audit(db, actor.id, 'community_chat.room_request_cancel', 'community_chat_room_request', request.id,
      reason, { clientId: input.clientId, reason, roomId: request.room_id, requesterId: request.requester_id });
    await notifyCommunityChat(db, 'rooms');
    const row = (await db.query(`SELECT q.id,q.title,q.description,q.status,q.room_id AS "roomId",
        q.fee_try AS "feeTry",q.duration_days AS "durationDays",q.receipt_client_id AS "receiptClientId",q.receipt_ready AS "receiptReady",
        q.decision_reason AS "decisionReason",q.created_at AS "createdAt",q.decided_at AS "decidedAt",
        q.requester_id AS "requesterId",u.nickname AS "requesterNickname"
      FROM community_chat_room_requests q JOIN community_users u ON u.id=q.requester_id WHERE q.id=$1`,
    [request.id])).rows[0];
    return { ...row, createdAt: new Date(row.createdAt), decidedAt: row.decidedAt ? new Date(row.decidedAt) : null };
  });
  res.json(CancelAdminCommunityChatRoomRequestResponse.parse(result));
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

router.get('/admin/community-chat/moderation', route(async (req, res) => {
  await adminActor(req);
  const [termRows, violationRows, muteRows] = await Promise.all([
    pool.query<CommunityChatBannedTerm>(`SELECT id,term,created_at AS "createdAt",updated_at AS "updatedAt"
      FROM community_chat_banned_terms ORDER BY term,id`),
    pool.query(`SELECT v.id,v.user_id AS "userId",u.nickname,v.matched_term AS term,
        v.source,v.target_id AS "targetId",v.room_id AS "roomId",r.title AS "roomTitle",
        v.violation_number AS "violationNumber",v.created_at AS "createdAt",
        coalesce(v.muted_until,CASE WHEN v.violation_number=2 THEN m.muted_until ELSE NULL END) AS "mutedUntil",
        v.lifted_at AS "liftedAt",
        v.lifted_by AS "liftedBy",l.nickname AS "liftedByNickname"
      FROM community_chat_term_violations v
      JOIN community_users u ON u.id=v.user_id
      LEFT JOIN community_chat_rooms r ON r.id=v.room_id
      LEFT JOIN community_users l ON l.id=v.lifted_by
      LEFT JOIN community_chat_mutes m ON m.user_id=v.user_id AND m.reason=$1
      ORDER BY v.created_at DESC,v.id DESC LIMIT 200`, [communityChatAutomaticMuteReason]),
    pool.query(`SELECT m.user_id AS "userId",u.nickname,m.muted_until AS "mutedUntil",
        m.reason,m.created_at AS "createdAt"
      FROM community_chat_mutes m JOIN community_users u ON u.id=m.user_id
      WHERE m.reason=$1 AND m.muted_until>clock_timestamp()
      ORDER BY m.muted_until,m.user_id`, [communityChatAutomaticMuteReason]),
  ]);
  const snapshot: AdminCommunityChatModeration = {
    terms: termRows.rows.map(row => ({
      ...row, createdAt: new Date(row.createdAt), updatedAt: new Date(row.updatedAt),
    })),
    violations: violationRows.rows.map(row => ({
      ...row, createdAt: new Date(row.createdAt),
      mutedUntil: row.mutedUntil ? new Date(row.mutedUntil) : null,
      warning: row.violationNumber === 1 ? COMMUNITY_CHAT_TERM_WARNING : null,
    })),
    mutes: muteRows.rows.map(row => ({
      ...row, mutedUntil: new Date(row.mutedUntil), createdAt: new Date(row.createdAt),
    })),
  };
  res.json(snapshot);
}));

router.post('/admin/community-chat/terms', route(async (req, res) => {
  const input = parse(CreateAdminCommunityChatBannedTermBody, req.body);
  const term = input.term.trim();
  const normalizedTerm = normalizeCommunityChatTerm(term);
  if (normalizedTerm.length < 2 || normalizedTerm.length > 80) {
    return fail(400, 'Yasaklı ifade noktalama ve boşluklar temizlendikten sonra 2–80 harf veya rakam içermeli.');
  }
  const created = await writeAdmin(req, false, async (db, actor) => {
    const count = (await db.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM community_chat_banned_terms',
    )).rows[0].count;
    if (count >= 500) return fail(409, 'Yasaklı ifade listesi 500 kayıt sınırına ulaştı.');
    if ((await db.query('SELECT 1 FROM community_chat_banned_terms WHERE normalized_term=$1', [normalizedTerm])).rowCount) {
      return fail(409, 'Aynı ifade farklı yazımla zaten yasaklı listesinde.');
    }
    const row = (await db.query(`INSERT INTO community_chat_banned_terms(term,normalized_term,created_by,updated_by)
      VALUES($1,$2,$3,$3) RETURNING id,term,created_at AS "createdAt",updated_at AS "updatedAt"`,
    [term, normalizedTerm, actor.id])).rows[0];
    await audit(db, actor.id, 'community_chat.banned_term_create', 'community_chat_banned_term', row.id,
      'Sohbet için yasaklı ifade eklendi.', { term });
    return row;
  });
  res.status(201).json(created);
}));

router.patch('/admin/community-chat/terms/:termId', route(async (req, res) => {
  const termId = uuid(req.params.termId);
  const input = parse(CreateAdminCommunityChatBannedTermBody, req.body);
  const term = input.term.trim();
  const normalizedTerm = normalizeCommunityChatTerm(term);
  if (normalizedTerm.length < 2 || normalizedTerm.length > 80) {
    return fail(400, 'Yasaklı ifade noktalama ve boşluklar temizlendikten sonra 2–80 harf veya rakam içermeli.');
  }
  const updated = await writeAdmin(req, false, async (db, actor) => {
    const before = (await db.query<{ term: string; normalized_term: string }>(
      'SELECT term,normalized_term FROM community_chat_banned_terms WHERE id=$1 FOR UPDATE', [termId],
    )).rows[0];
    if (!before) return fail(404, 'Yasaklı ifade bulunamadı.');
    if ((await db.query('SELECT 1 FROM community_chat_banned_terms WHERE normalized_term=$1 AND id<>$2',
      [normalizedTerm, termId])).rowCount) return fail(409, 'Aynı ifade farklı yazımla zaten yasaklı listesinde.');
    const row = (await db.query(`UPDATE community_chat_banned_terms SET term=$2,normalized_term=$3,updated_by=$4,updated_at=clock_timestamp()
      WHERE id=$1 RETURNING id,term,created_at AS "createdAt",updated_at AS "updatedAt"`,
    [termId, term, normalizedTerm, actor.id])).rows[0];
    await audit(db, actor.id, 'community_chat.banned_term_update', 'community_chat_banned_term', termId,
      'Sohbet için yasaklı ifade güncellendi.', { before: before.term, after: term });
    return row;
  });
  res.json(updated);
}));

router.delete('/admin/community-chat/terms/:termId', route(async (req, res) => {
  const termId = uuid(req.params.termId);
  await writeAdmin(req, false, async (db, actor) => {
    const removed = (await db.query<{ term: string }>(
      'DELETE FROM community_chat_banned_terms WHERE id=$1 RETURNING term', [termId],
    )).rows[0];
    if (!removed) return;
    await audit(db, actor.id, 'community_chat.banned_term_delete', 'community_chat_banned_term', termId,
      'Sohbet için yasaklı ifade kaldırıldı.', { term: removed.term });
  });
  res.status(204).end();
}));

router.delete('/admin/community-chat/moderation/mutes/:userId', route(async (req, res) => {
  const userId = String(req.params.userId ?? '');
  if (!userId || userId.length > 160) return fail(400, 'Kullanıcı kimliği geçersiz.');
  await writeAdmin(req, true, async (db, actor) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-term-user:${userId}`]);
    const lifted = await db.query(`UPDATE community_chat_mutes
      SET muted_until=clock_timestamp(),muted_by=$3
      WHERE user_id=$1 AND reason=$2 AND muted_until>clock_timestamp()
      RETURNING user_id`, [userId, communityChatAutomaticMuteReason, actor.id]);
    if (!lifted.rowCount) return;
    await recordCommunityChatTermMuteLift(db, userId, actor.id);
    await resetCommunityChatTermState(db, userId);
    await audit(db, actor.id, 'community_chat.term_mute_remove', 'community_chat_user', userId,
      'En üst yönetici yasaklı ifade susturmasını kaldırdı.', {});
    await notifyCommunityChat(db, 'state');
  });
  res.status(204).end();
}));

return router;
}

export default createAdminCommunityChatRouter();
