import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { sweepExpiredCommunityChatRooms } from '../src/lib/community-chat-room-expiry.ts';

if (process.env.NODE_ENV === 'production' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Synthetic development sessions only');
}

const tag = randomUUID().replaceAll('-', '');
const users = ['operator-a', 'operator-b', 'reader', 'admin', 'superadmin'].map(name => `af_room_${tag}_${name}`);
const emails = users.map((_, index) => `room-${index}-${tag}@example.com`);
const password = `Synthetic-${randomUUID()}`;
const base = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;
const rooms = [];
let checks = 0;
const schemaReadiness = await pool.query(`SELECT
  to_regclass('public.community_chat_room_notices') IS NOT NULL AS notices,
  to_regclass('public.community_chat_room_payment_settings') IS NOT NULL AS payment_settings,
  (SELECT count(*)=2 FROM information_schema.columns WHERE table_schema='public'
    AND table_name='community_chat_rooms' AND column_name IN ('reopened_at','expires_at')) AS room_lifecycle`);
if (!schemaReadiness.rows[0]?.notices || !schemaReadiness.rows[0]?.payment_settings || !schemaReadiness.rows[0]?.room_lifecycle) {
  await pool.end();
  throw new Error('Community-room schema is not applied in development; integration test stopped before creating synthetic accounts.');
}

async function api(path, token = null, method = 'GET', data, expected = 200) {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const text = await response.clone().text();
  assert.equal(response.status, expected, `${method} ${path}: ${text}`);
  checks++;
  return expected === 204 ? null : JSON.parse(text);
}

try {
  const passwordHash = await hashPassword(password);
  for (let index = 0; index < users.length; index++) {
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [
      users[index], `Room Test ${index + 1} ${tag.slice(0, 6)}`,
    ]);
    await pool.query(
      'INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified,role) VALUES($1,$2,$3,true,$4)',
      [users[index], emails[index], passwordHash, index === 3 ? 'admin' : index === 4 ? 'superadmin' : 'user'],
    );
  }
  const sessions = await Promise.all(emails.map(email => api('/auth/login', null, 'POST', { email, password })));
  const [operatorA, operatorB, reader, admin, superadmin] = sessions.map(session => session.token);

  await api('/community-chat/room-payment-settings', operatorA, 'GET', undefined, 410);
  await api('/admin/community-chat/room-payment-settings', admin, 'PUT', {
    feeTry: 100, durationDays: 30, paymentIn: `TEST-IN-${tag.slice(0, 8)}`,
    payeeName: `Synthetic ${tag.slice(0, 8)}`, paymentDescription: `Synthetic room payment ${tag.slice(0, 8)}`,
  }, 410);
  await api('/admin/community-chat/room-requests', reader, 'GET', undefined, 403);

  const [requestA, concurrentDuplicate] = await Promise.all([
    api('/community-chat/room-requests', operatorA, 'POST', {
      title: `Oda A ${tag.slice(0, 6)}`, description: 'Synthetic public room A',
    }, 201),
    api('/community-chat/room-requests', operatorA, 'POST', {
      title: 'Different title must not replace the pending request', description: '',
    }, 201),
  ]);
  assert.equal(concurrentDuplicate.id, requestA.id);
  assert.equal(concurrentDuplicate.title, requestA.title);
  assert.equal(requestA.feeTry, 0);
  assert.ok(requestA.durationDays >= 1 && requestA.durationDays <= 365);
  assert.equal(requestA.receiptReady, false);
  assert.equal(requestA.receiptClientId, null);
  const requestB = await api('/community-chat/room-requests', operatorB, 'POST', {
    title: `Oda B ${tag.slice(0, 6)}`, description: 'Synthetic public room B',
  }, 201);
  const rejectedRequest = await api('/community-chat/room-requests', reader, 'POST', {
    title: `Reddedilecek ${tag.slice(0, 6)}`, description: '',
  }, 201);
  const hiddenBeforeApproval = await api('/community-chat/rooms', reader);
  assert.equal(hiddenBeforeApproval.rooms.some(room => room.title === requestA.title), false);
  assert.equal(hiddenBeforeApproval.rooms.find(room => room.id === '00000000-0000-0000-0000-000000000000')?.title,
    'Afilli – Ana Sohbet 1');
  assert.ok(hiddenBeforeApproval.rooms.some(room => room.isSystem),
    'an available system room remains listed before user-room approval.');
  await api('/admin/community-chat/room-requests', reader, 'GET', undefined, 403);
  await api('/admin/community-chat/room-requests', admin, 'GET', undefined, 403);
  const queue = await api('/admin/community-chat/room-requests', superadmin);
  assert.ok(queue.some(item => item.id === requestA.id && item.requesterId === users[0]));

  await api(`/admin/community-chat/room-requests/${requestA.id}`, operatorA, 'PUT', {
    decision: 'approve', reason: 'Unauthorized',
  }, 403);
  await api(`/admin/community-chat/room-requests/${requestA.id}`, reader, 'PUT', {
    decision: 'approve', reason: 'Reader cannot approve requests',
  }, 403);
  await api(`/admin/community-chat/room-requests/${requestA.id}`, admin, 'PUT', {
    decision: 'approve', reason: 'Regular admins cannot approve room requests',
  }, 403);
  for (const [token, roleLabel] of [[operatorA, 'operator'], [reader, 'reader'], [admin, 'regular admin']]) {
    await api(`/admin/community-chat/room-requests/${requestB.id}`, token, 'PUT', {
      decision: 'reject', reason: `${roleLabel} cannot reject room requests`,
    }, 403);
  }
  assert.equal((await pool.query('SELECT status FROM community_chat_room_requests WHERE id=$1', [requestB.id])).rows[0].status,
    'pending', 'Denied rejection attempts must leave the request pending.');
  await api(`/community-chat/room-requests/${requestA.id}/receipt`, operatorA, 'POST', {
    clientId: randomUUID(), contentType: 'image/jpeg', size: 12,
  }, 410);
  await api(`/community-chat/room-requests/${requestA.id}/receipt/complete`, operatorA, 'POST', {
    clientId: randomUUID(),
  }, 410);
  const receiptQueueItem = (await api('/admin/community-chat/room-requests', superadmin)).find(item => item.id === requestA.id);
  assert.equal(receiptQueueItem.feeTry, 0);
  assert.equal(receiptQueueItem.receiptReady, false);
  assert.equal(receiptQueueItem.receiptClientId, null);
  const approvedA = await api(`/admin/community-chat/room-requests/${requestA.id}`, superadmin, 'PUT', {
    decision: 'approve', reason: 'Synthetic approval',
  });
  const approvedB = await api(`/admin/community-chat/room-requests/${requestB.id}`, superadmin, 'PUT', {
    decision: 'approve', reason: 'Synthetic approval',
  });
  rooms.push(approvedA.roomId, approvedB.roomId);
  const approvalNoticesA = await api('/community-chat/rooms', operatorA);
  assert.equal(approvalNoticesA.roomNotices.length, 1);
  assert.equal(approvalNoticesA.roomNotices[0].kind, 'room_request_approved');
  assert.equal(approvalNoticesA.roomNotices[0].roomId, approvedA.roomId);
  await api('/community-chat/room-notices/read', operatorA, 'PATCH', undefined, 204);
  const approvalNoticesB = await api('/community-chat/rooms', operatorB);
  assert.equal(approvalNoticesB.roomNotices[0].kind, 'room_request_approved');
  await api('/community-chat/room-notices/read', operatorB, 'PATCH', undefined, 204);
  await api('/admin/community-chat/rooms', reader, 'GET', undefined, 403);
  await api('/admin/community-chat/rooms', admin, 'GET', undefined, 403);
  const adminRooms = await api('/admin/community-chat/rooms', superadmin);
  assert.ok(adminRooms.some(room => room.id === approvedA.roomId));
  assert.ok(adminRooms.some(room => room.id === approvedB.roomId));
  await api('/admin/community-chat/rooms/00000000-0000-0000-0000-000000000000/close', admin, 'POST', undefined, 403);
  await api('/admin/community-chat/rooms/00000000-0000-0000-0000-000000000000/close', superadmin, 'POST', undefined, 409);
  assert.equal(approvedA.status, 'approved');
  const approvedList = await api('/community-chat/rooms', reader);
  const roomA = approvedList.rooms.find(room => room.id === approvedA.roomId);
  const roomB = approvedList.rooms.find(room => room.id === approvedB.roomId);
  assert.ok(roomA.expiresAt);
  assert.equal(roomA.closedAt, null);
  const expiry = await pool.query('SELECT expires_at FROM community_chat_rooms WHERE id=$1', [approvedA.roomId]);
  assert.ok(Math.abs(new Date(expiry.rows[0].expires_at).getTime()
    - (Date.now() + requestA.durationDays * 24 * 60 * 60_000)) < 60_000);
  assert.equal(roomA.operatorId, users[0]);
  assert.equal(roomA.operatorNickname, `Room Test 1 ${tag.slice(0, 6)}`);
  assert.ok(roomB);
  assert.equal(approvedList.myRequest.id, rejectedRequest.id);
  assert.equal(approvedList.myRequest.status, 'pending');
  const secondRequestA = await api('/community-chat/room-requests', operatorA, 'POST', {
    title: `Oda A2 ${tag.slice(0, 6)}`, description: 'A second synthetic room by the same operator',
  }, 201);
  const approvedSecondA = await api(`/admin/community-chat/room-requests/${secondRequestA.id}`, superadmin, 'PUT', {
    decision: 'approve', reason: 'Second room approved',
  });
  rooms.push(approvedSecondA.roomId);
  const secondApprovalNotices = await api('/community-chat/rooms', operatorA);
  assert.equal(secondApprovalNotices.roomNotices.length, 1);
  assert.equal(secondApprovalNotices.roomNotices[0].kind, 'room_request_approved');
  await api('/community-chat/room-notices/read', operatorA, 'PATCH', undefined, 204);
  const multiRoomList = await api('/community-chat/rooms', operatorA);
  assert.equal(multiRoomList.rooms.filter(room => room.operatorId === users[0]).length, 2);
  assert.ok(multiRoomList.rooms.some(room => room.id === approvedSecondA.roomId));
  checks += 8;

  const clearInputs = Array.from({ length: 55 }, (_, index) => `Synthetic room clear ${index + 1} ${tag}`);
  const clearMessages = [];
  for (let start = 0; start < clearInputs.length; start += 10) {
    clearMessages.push(...await Promise.all(clearInputs.slice(start, start + 10).map(body =>
      api('/community-chat/messages', operatorA, 'POST', {
        clientId: randomUUID(), roomId: approvedSecondA.roomId, body,
      }, 201))));
  }
  const pageBeforeRoomClear = await api(`/community-chat/messages?roomId=${approvedSecondA.roomId}`, reader);
  assert.equal(pageBeforeRoomClear.items.length, 50);
  assert.ok(pageBeforeRoomClear.nextCursor);
  const oldRoomPage = await api(
    `/community-chat/messages?roomId=${approvedSecondA.roomId}&cursor=${encodeURIComponent(pageBeforeRoomClear.nextCursor)}`,
    reader,
  );
  assert.equal(oldRoomPage.items.length, 5);
  const clearClientId = randomUUID();
  const roomClear = await api(`/admin/community-chat/messages?roomId=${approvedSecondA.roomId}`, admin, 'DELETE', {
    clientId: clearClientId,
  });
  assert.equal(roomClear.clearedCount, 55);
  const pageAfterRoomClear = await api(`/community-chat/messages?roomId=${approvedSecondA.roomId}`, reader);
  assert.equal(pageAfterRoomClear.items.length, 1);
  assert.equal(pageAfterRoomClear.items[0].type, 'system');
  assert.equal(pageAfterRoomClear.items[0].body, 'Sohbet temizlendi');
  const clearChangePage = await api(
    `/community-chat/changes?roomId=${approvedSecondA.roomId}&after=${encodeURIComponent(pageBeforeRoomClear.changeCursor)}`,
    reader,
  );
  assert.equal(clearChangePage.items.length, 1);
  assert.equal(clearChangePage.items[0].type, 'system');
  const untouchedClearRows = await pool.query(`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE deleted_at IS NULL)::int AS not_individually_tombstoned
    FROM community_chat_messages WHERE id=ANY($1::uuid[])`, [clearMessages.map(message => message.id)]);
  assert.deepEqual(untouchedClearRows.rows[0], { total: 55, not_individually_tombstoned: 55 });
  await api(`/community-chat/messages/${clearMessages[0].id}/like`, reader, 'PUT', { liked: true }, 404);
  const postClearMessage = await api('/community-chat/messages', operatorA, 'POST', {
    clientId: randomUUID(), roomId: approvedSecondA.roomId, body: 'New message after room clear',
  }, 201);
  const pageAfterNewMessage = await api(`/community-chat/messages?roomId=${approvedSecondA.roomId}`, reader);
  assert.deepEqual(pageAfterNewMessage.items.map(item => item.id), [postClearMessage.id, pageAfterRoomClear.items[0].id]);
  const secondRoomMessageCount = (await pool.query('SELECT count(*)::int AS total FROM community_chat_messages WHERE room_id=$1', [approvedSecondA.roomId])).rows[0].total;
  await api(`/admin/community-chat/room-requests/${secondRequestA.id}/cancel`, admin, 'POST', {
    clientId: randomUUID(), reason: 'Regular admins cannot cancel room approvals',
  }, 403);
  const cancellationReason = 'Superadmin cancelled the approved room for a safety test.';
  const cancellationClientId = randomUUID();
  const cancelledRequest = await api(`/admin/community-chat/room-requests/${secondRequestA.id}/cancel`, superadmin, 'POST', {
    clientId: cancellationClientId, reason: cancellationReason,
  });
  assert.equal(cancelledRequest.status, 'cancelled');
  assert.match(cancelledRequest.decisionReason, /safety test/i);
  const cancellationReplay = await api(`/admin/community-chat/room-requests/${secondRequestA.id}/cancel`, superadmin, 'POST', {
    clientId: cancellationClientId, reason: cancellationReason,
  });
  assert.deepEqual(cancellationReplay, cancelledRequest, 'A cancellation retry returns the committed result.');
  const cancellationAuditRows = await pool.query(`SELECT action,actor_id FROM admin_audit WHERE
      (action='community_chat.room_request_cancel' AND target_type='community_chat_room_request' AND target_id=$1)
      OR (action='community_chat.room_archive' AND target_type='community_chat_room' AND target_id=$2)
    ORDER BY action`,
  [secondRequestA.id, approvedSecondA.roomId]);
  assert.deepEqual(cancellationAuditRows.rows, [
    { action: 'community_chat.room_archive', actor_id: users[4] },
    { action: 'community_chat.room_request_cancel', actor_id: users[4] },
  ], 'Room archival and request cancellation each commit one superadmin audit record.');
  await api(`/community-chat/state?roomId=${approvedSecondA.roomId}`, reader, 'GET', undefined, 410);
  await api(`/community-chat/settings?roomId=${approvedSecondA.roomId}`, reader, 'GET', undefined, 410);
  await api(`/community-chat/online?roomId=${approvedSecondA.roomId}`, reader, 'GET', undefined, 410);
  await api(`/community-chat/messages?roomId=${approvedSecondA.roomId}`, reader, 'GET', undefined, 410);
  await api(`/community-chat/changes?roomId=${approvedSecondA.roomId}&after=0`, reader, 'GET', undefined, 410);
  await api(`/community-chat/rooms/${approvedSecondA.roomId}/workspace`, operatorA, 'GET', undefined, 410);
  await api(`/community-chat/rooms/${approvedSecondA.roomId}/private-unread`, operatorA, 'GET', undefined, 410);
  await api(`/community-chat/rooms/${approvedSecondA.roomId}/private-messages?peerId=${users[1]}`, operatorA, 'GET', undefined, 410);
  const cancelledRoomMessageCount = (await pool.query('SELECT count(*)::int AS total FROM community_chat_messages WHERE room_id=$1', [approvedSecondA.roomId])).rows[0].total;
  assert.equal(cancelledRoomMessageCount, secondRoomMessageCount, 'Cancelling an approval archives the room without deleting messages.');
  const cancelledRequestRows = await pool.query('SELECT status FROM community_chat_room_requests WHERE id=$1', [secondRequestA.id]);
  assert.equal(cancelledRequestRows.rows[0].status, 'cancelled');
  const cancellationNotices = await api('/community-chat/rooms', operatorA);
  assert.ok(cancellationNotices.roomNotices.some(notice => notice.roomId === approvedSecondA.roomId
    && notice.kind === 'room_closed' && /arşiv/i.test(notice.message)));
  await api('/community-chat/room-notices/read', operatorA, 'PATCH', undefined, 204);
  checks += 16;

  const rejected = await api(`/admin/community-chat/room-requests/${rejectedRequest.id}`, superadmin, 'PUT', {
    decision: 'reject', reason: 'Synthetic rejection',
  });
  assert.equal(rejected.status, 'rejected');
  const readerRoomState = await api('/community-chat/rooms', reader);
  assert.equal(readerRoomState.myRequest.status, 'rejected');
  assert.equal(readerRoomState.rooms.some(room => room.title === rejectedRequest.title), false);
  assert.equal(readerRoomState.roomNotices.length, 1);
  assert.equal(readerRoomState.roomNotices[0].kind, 'room_request_rejected');
  await api('/community-chat/room-notices/read', reader, 'PATCH', undefined, 204);
  checks += 3;

  const messageA = await api('/community-chat/messages', operatorA, 'POST', {
    clientId: randomUUID(), roomId: approvedA.roomId, body: 'Room A operator message',
  }, 201);
  const messageB = await api('/community-chat/messages', operatorB, 'POST', {
    clientId: randomUUID(), roomId: approvedB.roomId, body: 'Room B operator message',
  }, 201);
  const readerMessageB = await api('/community-chat/messages', reader, 'POST', {
    clientId: randomUUID(), roomId: approvedB.roomId, body: 'Room B reader message',
  }, 201);
  assert.equal(messageA.sender.isRoomOperator, true);
  assert.equal(messageB.sender.isRoomOperator, true);
  assert.notEqual(readerMessageB.sender.isRoomOperator, true);
  const pageA = await api(`/community-chat/messages?roomId=${approvedA.roomId}`, reader);
  const pageB = await api(`/community-chat/messages?roomId=${approvedB.roomId}`, reader);
  assert.deepEqual(pageA.items.map(item => item.id), [messageA.id]);
  assert.deepEqual(new Set(pageB.items.map(item => item.id)), new Set([messageB.id, readerMessageB.id]));
  const shared = await api('/community-chat/messages', reader);
  assert.equal(shared.items.some(item => [messageA.id, messageB.id, readerMessageB.id].includes(item.id)), false);
  checks += 6;

  await api(`/community-chat/rooms/${approvedA.roomId}/mutes/${users[2]}`, operatorA, 'PUT', {
    mutedUntil: new Date(Date.now() + 60 * 60_000).toISOString(), reason: 'Synthetic room-only mute',
  }, 200);
  const activeRoomMutes = await api(`/community-chat/rooms/${approvedA.roomId}/mutes`, operatorA);
  assert.ok(activeRoomMutes.some(item => item.userId === users[2]));
  await api(`/community-chat/rooms/${approvedA.roomId}/mutes`, reader, 'GET', undefined, 403);
  await api(`/community-chat/rooms/${approvedB.roomId}/mutes/${users[2]}`, operatorA, 'PUT', {
    mutedUntil: new Date(Date.now() + 60 * 60_000).toISOString(), reason: 'Must not control another room',
  }, 403);
  await api('/community-chat/messages', reader, 'POST', {
    clientId: randomUUID(), roomId: approvedA.roomId, body: 'Muted room send must fail',
  }, 403);
  await api('/community-chat/messages', reader, 'POST', {
    clientId: randomUUID(), roomId: approvedB.roomId, body: 'Other room remains open',
  }, 201);
  await api(`/community-chat/messages/${messageA.id}/like`, reader, 'PUT', { liked: true }, 403);
  await api(`/community-chat/messages/${messageB.id}/like`, reader, 'PUT', { liked: true }, 200);
  checks += 1;

  await api(`/community-chat/rooms/${approvedA.roomId}/mutes/${users[2]}`, operatorA, 'DELETE', undefined, 204);
  const messageAfterUnmute = await api('/community-chat/messages', reader, 'POST', {
    clientId: randomUUID(), roomId: approvedA.roomId, body: 'Room A reopens after operator unmute',
  }, 201);
  await api(`/admin/community-chat/mutes/${users[2]}`, admin, 'PUT', {
    mutedUntil: new Date(Date.now() + 60 * 60_000).toISOString(), reason: 'Synthetic global mute',
  }, 200);
  await api('/community-chat/messages', reader, 'POST', {
    clientId: randomUUID(), roomId: approvedB.roomId, body: 'Global mute still blocks all rooms',
  }, 403);
  await api(`/admin/community-chat/mutes/${users[2]}`, admin, 'DELETE', undefined, 204);
  await api(`/admin/community-chat/room-requests/${rejectedRequest.id}`, superadmin, 'PUT', {
    decision: 'reject', reason: 'Repeated decision',
  }, 200);

  await api(`/admin/community-chat/rooms/${approvedA.roomId}/close`, operatorA, 'POST', undefined, 403);
  await api(`/admin/community-chat/rooms/${approvedA.roomId}/close`, admin, 'POST', undefined, 403);
  const roomDataBeforeClose = (await pool.query(`SELECT
      (SELECT count(*)::int FROM community_chat_messages WHERE room_id=$1) AS messages,
      (SELECT count(*)::int FROM community_chat_room_requests WHERE room_id=$1 AND status='approved') AS requests`,
  [approvedA.roomId])).rows[0];
  const approvalBeforeClose = (await pool.query(`SELECT id,status,room_id,decided_at,decision_reason,fee_try,duration_days
    FROM community_chat_room_requests WHERE room_id=$1 AND status='approved'`, [approvedA.roomId])).rows[0];
  const closedRoom = await api(`/admin/community-chat/rooms/${approvedA.roomId}/close`, superadmin, 'POST', undefined, 200);
  assert.equal(closedRoom.id, approvedA.roomId);
  assert.ok(Number.isFinite(Date.parse(closedRoom.closedAt)));
  const closeReplay = await api(`/admin/community-chat/rooms/${approvedA.roomId}/close`, superadmin, 'POST', undefined, 200);
  assert.deepEqual(closeReplay, closedRoom, 'Closing the same room again must preserve the original close timestamp.');
  const roomsAfterClose = await api('/community-chat/rooms', reader);
  assert.equal(roomsAfterClose.rooms.some(room => room.id === approvedA.roomId), false);
  const adminRoomsAfterClose = await api('/admin/community-chat/rooms', superadmin);
  const adminClosedRoom = adminRoomsAfterClose.find(room => room.id === approvedA.roomId);
  assert.ok(adminClosedRoom);
  assert.ok(Date.parse(adminClosedRoom.closedAt));
  const ownerRoomStateAfterClose = await api('/community-chat/rooms', operatorA);
  assert.equal(ownerRoomStateAfterClose.roomNotices.length, 1);
  assert.equal(ownerRoomStateAfterClose.roomNotices[0].kind, 'room_closed');
  assert.match(ownerRoomStateAfterClose.roomNotices[0].message, /od[aá]nı kapattı/i);
  const readerRoomStateAfterClose = await api('/community-chat/rooms', reader);
  assert.equal(readerRoomStateAfterClose.roomNotices.length, 0);
  await api('/community-chat/messages', operatorA, 'POST', {
    clientId: randomUUID(), roomId: approvedA.roomId, body: 'Closed rooms reject new messages',
  }, 404);
  await api(`/community-chat/messages?roomId=${approvedA.roomId}`, reader, 'GET', undefined, 404);
  const roomDataAfterClose = (await pool.query(`SELECT
      (SELECT count(*)::int FROM community_chat_messages WHERE room_id=$1) AS messages,
      (SELECT count(*)::int FROM community_chat_room_requests WHERE room_id=$1 AND status='approved') AS requests`,
  [approvedA.roomId])).rows[0];
  assert.deepEqual(roomDataAfterClose, roomDataBeforeClose, 'Closure must keep old messages and approval records.');
  await api(`/admin/community-chat/rooms/${approvedA.roomId}/reopen`, operatorA, 'POST', undefined, 403);
  await api(`/admin/community-chat/rooms/${approvedA.roomId}/reopen`, admin, 'POST', undefined, 403);
  const reopened = await api(`/admin/community-chat/rooms/${approvedA.roomId}/reopen`, superadmin, 'POST', undefined, 200);
  assert.equal(reopened.id, approvedA.roomId);
  assert.ok(Date.parse(reopened.reopenedAt));
  const reopenReplay = await api(`/admin/community-chat/rooms/${approvedA.roomId}/reopen`, superadmin, 'POST', undefined, 200);
  assert.deepEqual(reopenReplay, reopened, 'Reopening an already open room must preserve the recorded reopen time.');
  const roomsAfterReopen = await api('/community-chat/rooms', reader);
  assert.ok(roomsAfterReopen.rooms.some(room => room.id === approvedA.roomId));
  const historyAfterReopen = await api(`/community-chat/messages?roomId=${approvedA.roomId}`, reader);
  assert.deepEqual(historyAfterReopen.items.map(item => item.id), [messageAfterUnmute.id, messageA.id]);
  const messageAfterReopen = await api('/community-chat/messages', reader, 'POST', {
    clientId: randomUUID(), roomId: approvedA.roomId, body: 'A reopened room accepts new messages',
  }, 201);
  const fullHistoryAfterReopen = await api(`/community-chat/messages?roomId=${approvedA.roomId}`, reader);
  assert.deepEqual(fullHistoryAfterReopen.items.map(item => item.id),
    [messageAfterReopen.id, messageAfterUnmute.id, messageA.id]);
  const roomDataAfterReopen = (await pool.query(`SELECT
      (SELECT count(*)::int FROM community_chat_messages WHERE room_id=$1) AS messages,
      (SELECT count(*)::int FROM community_chat_room_requests WHERE room_id=$1 AND status='approved') AS requests`,
  [approvedA.roomId])).rows[0];
  assert.deepEqual(roomDataAfterReopen, {
    messages: roomDataBeforeClose.messages + 1,
    requests: roomDataBeforeClose.requests,
  }, 'Reopening must preserve old messages and the original approval request.');
  const approvalAfterReopen = (await pool.query(`SELECT id,status,room_id,decided_at,decision_reason,fee_try,duration_days
    FROM community_chat_room_requests WHERE room_id=$1 AND status='approved'`, [approvedA.roomId])).rows[0];
  assert.deepEqual(approvalAfterReopen, approvalBeforeClose, 'Reopening must not change the original approval record.');
  const reopenAudit = await pool.query(`SELECT count(*)::int AS count
    FROM admin_audit WHERE actor_id=$1 AND action='community_chat.room_reopen'
      AND target_type='community_chat_room' AND target_id=$2`, [users[4], approvedA.roomId]);
  assert.equal(reopenAudit.rows[0].count, 1, 'A successful reopen must be audited once.');
  const ownerNoticesAfterReopen = await api('/community-chat/rooms', operatorA);
  assert.equal(ownerNoticesAfterReopen.roomNotices.length, 2);
  assert.ok(ownerNoticesAfterReopen.roomNotices.some(notice => notice.kind === 'room_reopened'));
  await api('/community-chat/room-notices/read', operatorA, 'PATCH', undefined, 204);
  assert.equal((await api('/community-chat/rooms', operatorA)).roomNotices.length, 0);
  const otherOwnerNotices = await api('/community-chat/rooms', operatorB);
  assert.equal(otherOwnerNotices.roomNotices.length, 0);
  const roomDataBeforeArchive = (await pool.query('SELECT count(*)::int AS messages FROM community_chat_messages WHERE room_id=$1', [approvedA.roomId])).rows[0];
  const archivedRoom = await api(`/community-chat/rooms/${approvedA.roomId}/workspace`, superadmin, 'POST', {
    action: 'archive', clientId: randomUUID(), reason: 'Superadmin archived room for an access regression test.',
  });
  assert.equal(archivedRoom.ok, true);
  const archivedRoomRow = (await pool.query('SELECT archived_at FROM community_chat_rooms WHERE id=$1', [approvedA.roomId])).rows[0];
  assert.ok(Date.parse(archivedRoomRow.archived_at));
  await api(`/community-chat/messages?roomId=${approvedA.roomId}`, reader, 'GET', undefined, 410);
  await api('/community-chat/messages', operatorA, 'POST', {
    clientId: randomUUID(), roomId: approvedA.roomId, body: 'Archived rooms reject new messages',
  }, 410);
  const roomDataAfterArchive = (await pool.query('SELECT count(*)::int AS messages FROM community_chat_messages WHERE room_id=$1', [approvedA.roomId])).rows[0];
  assert.deepEqual(roomDataAfterArchive, roomDataBeforeArchive, 'Archiving must retain the complete message history.');
  await api('/admin/community-chat/rooms/00000000-0000-0000-0000-000000000000/reopen', admin, 'POST', undefined, 403);
  await api('/admin/community-chat/rooms/00000000-0000-0000-0000-000000000000/reopen', superadmin, 'POST', undefined, 409);
  await api('/community-chat/rooms/00000000-0000-0000-0000-000000000000/workspace', admin, 'POST', {
    action: 'archive', reason: 'Only the shared room owner may archive.',
  }, 403);
  await api('/community-chat/rooms/00000000-0000-0000-0000-000000000000/workspace', superadmin, 'POST', {
    action: 'archive', clientId: randomUUID(), reason: 'The shared room must remain available.',
  }, 409);
  const expiryDataBefore = (await pool.query(`SELECT
      (SELECT count(*)::int FROM community_chat_messages WHERE room_id=$1) AS messages,
      (SELECT count(*)::int FROM community_chat_room_requests WHERE room_id=$1 AND status='approved') AS requests`,
  [approvedB.roomId])).rows[0];
  await pool.query("UPDATE community_chat_rooms SET expires_at=now()-interval '1 second' WHERE id=$1", [approvedB.roomId]);
  const expiryResult = await sweepExpiredCommunityChatRooms();
  assert.equal(expiryResult.closed, 1);
  const expiredRoomsForReader = await api('/community-chat/rooms', reader);
  assert.equal(expiredRoomsForReader.rooms.some(room => room.id === approvedB.roomId), false);
  const expiredOwnerState = await api('/community-chat/rooms', operatorB);
  assert.equal(expiredOwnerState.roomNotices.length, 1);
  assert.equal(expiredOwnerState.roomNotices[0].kind, 'room_expired');
  await api(`/admin/community-chat/rooms/${approvedB.roomId}/reopen`, admin, 'POST', undefined, 403);
  await api(`/admin/community-chat/rooms/${approvedB.roomId}/reopen`, superadmin, 'POST', undefined, 409);
  const expiryDataAfter = (await pool.query(`SELECT
      (SELECT count(*)::int FROM community_chat_messages WHERE room_id=$1) AS messages,
      (SELECT count(*)::int FROM community_chat_room_requests WHERE room_id=$1 AND status='approved') AS requests`,
  [approvedB.roomId])).rows[0];
  assert.deepEqual(expiryDataAfter, expiryDataBefore, 'Expiry must preserve the room history and purchase record.');
  checks += 35;
  console.log(`PASS ${checks} community-chat room checks: free requests without receipts, administrator approval, expiry, room close/reopen, preserved history, and scoped mutes.`);
} finally {
  const cleanupErrors = [];
  try {
    const ownedRooms = await pool.query(
      'SELECT id FROM community_chat_rooms WHERE owner_id=ANY($1::text[])', [users],
    );
    const roomIds = [...new Set([...rooms, ...ownedRooms.rows.map(row => row.id)])];
    await pool.query('DELETE FROM community_chat_room_mutes WHERE room_id=ANY($1::uuid[]) OR user_id=ANY($2::text[]) OR muted_by=ANY($2::text[])', [roomIds, users]);
    await pool.query('DELETE FROM community_chat_messages WHERE sender_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM community_chat_room_requests WHERE requester_id=ANY($1::text[])', [users]);
    if (roomIds.length) await pool.query('DELETE FROM community_chat_rooms WHERE id=ANY($1::uuid[])', [roomIds]);
    await pool.query('DELETE FROM community_chat_mutes WHERE user_id=ANY($1::text[]) OR muted_by=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[]) OR target_id=ANY($1::text[])', [users]);
    if (roomIds.length) await pool.query(`DELETE FROM admin_audit
      WHERE target_type='community_chat_room' AND target_id=ANY($1::text[])`, [roomIds]);
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
  } catch (error) {
    cleanupErrors.push(error);
  } finally {
    await pool.end();
  }
  assert.equal(cleanupErrors.length, 0, `Synthetic room cleanup failed: ${cleanupErrors.map(error => String(error)).join('; ')}`);
}
