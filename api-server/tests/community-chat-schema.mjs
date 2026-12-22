import assert from 'node:assert/strict';
import test from 'node:test';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { communityChatGuestSessions, communityChatMessageReactions, communityChatMessages, communityChatRoomMutes, communityChatRoomNotices, communityChatRoomPaymentSettings, communityChatRoomRequests, communityChatRooms, communityChatUserPreferences, COMMUNITY_CHAT_SHARED_ROOM_ID, COMMUNITY_CHAT_WRITER_ROOM_ID } from '../../db/src/schema/community-chat.ts';

test('writer chat uses its own room and stores guest bearer tokens only as hashes', () => {
  assert.equal(COMMUNITY_CHAT_WRITER_ROOM_ID, '1a000000-0000-4000-8000-000000000001');
  const table = getTableConfig(communityChatGuestSessions);
  assert.equal(table.columns.find(column => column.name === 'token_hash')?.primary, true);
  assert.ok(table.foreignKeys.some(foreignKey => foreignKey.onDelete === 'cascade'
    && foreignKey.reference().columns[0]?.name === 'user_id'));
  assert.ok(table.indexes.some(index => index.config.name === 'community_chat_guest_session_expiry'));
});

test('community chat messages support replies without replacing message history', () => {
  const table = getTableConfig(communityChatMessages);
  const replyColumn = table.columns.find(column => column.name === 'reply_to_id');
  assert.ok(replyColumn);
  const relation = table.foreignKeys.find(foreignKey =>
    foreignKey.reference().columns[0]?.name === 'reply_to_id');
  assert.ok(relation);
  assert.equal(relation.onDelete, 'set null');
  assert.ok(table.indexes.some(index => index.config.name === 'community_chat_message_reply_to'));
});

test('each member can keep one like and one emoji reaction per community message', () => {
  const table = getTableConfig(communityChatMessageReactions);
  assert.deepEqual(table.primaryKeys[0].columns.map(column => column.name), ['message_id', 'user_id', 'kind']);
  assert.equal(table.checks.length, 2);
  assert.ok(table.foreignKeys.some(foreignKey => foreignKey.onDelete === 'cascade'
    && foreignKey.reference().columns[0]?.name === 'message_id'));
  assert.ok(table.foreignKeys.some(foreignKey => foreignKey.onDelete === 'cascade'
    && foreignKey.reference().columns[0]?.name === 'user_id'));
});

test('community chat rooms retain one shared-room identity and scoped operator mutes', () => {
  assert.equal(COMMUNITY_CHAT_SHARED_ROOM_ID, '00000000-0000-0000-0000-000000000000');
  const messages = getTableConfig(communityChatMessages);
  const roomId = messages.columns.find(column => column.name === 'room_id');
  assert.ok(roomId?.notNull);
  assert.equal(roomId?.default, COMMUNITY_CHAT_SHARED_ROOM_ID);

  const rooms = getTableConfig(communityChatRooms);
  const closedAt = rooms.columns.find(column => column.name === 'closed_at');
  assert.ok(closedAt);
  assert.equal(closedAt.notNull, false, 'Existing rooms stay open by default without rewriting room data.');
  assert.ok(rooms.columns.find(column => column.name === 'archived_at'));
  assert.ok(rooms.columns.find(column => column.name === 'reopened_at'));
  assert.ok(rooms.columns.find(column => column.name === 'expires_at'));
  assert.ok(!rooms.indexes.some(index => index.config.name === 'community_chat_rooms_one_per_owner'),
    'a user may own multiple approved rooms');
  const requests = getTableConfig(communityChatRoomRequests);
  assert.ok(requests.indexes.some(index => index.config.name === 'community_chat_room_requests_one_pending'));
  assert.equal(requests.columns.find(column => column.name === 'fee_try')?.default, 0);
  assert.equal(requests.columns.find(column => column.name === 'duration_days')?.default, 30);
  assert.ok(requests.checks.some(check => check.name === 'community_chat_room_request_status'));
  assert.ok(requests.checks.some(check => check.name === 'community_chat_room_request_receipt_ready'));
  const paymentSettings = getTableConfig(communityChatRoomPaymentSettings);
  assert.equal(paymentSettings.columns.find(column => column.name === 'id')?.primary, true);
  const updatedByFk = paymentSettings.foreignKeys.find(foreignKey =>
    foreignKey.reference().columns[0]?.name === 'updated_by');
  assert.equal(updatedByFk?.getName(), 'community_chat_room_payment_settings_updated_by_community_users');
  assert.equal(updatedByFk?.onDelete, 'set null');
  assert.ok(paymentSettings.checks.some(check => check.name === 'community_chat_room_payment_settings_fee'));
  assert.ok(paymentSettings.checks.some(check => check.name === 'community_chat_room_payment_settings_duration'));
  const roomNotices = getTableConfig(communityChatRoomNotices);
  assert.equal(roomNotices.columns.find(column => column.name === 'room_id')?.notNull, false);
  assert.ok(roomNotices.checks.some(check => check.name === 'community_chat_room_notices_kind'));
  const mutes = getTableConfig(communityChatRoomMutes);
  assert.deepEqual(mutes.primaryKeys[0].columns.map(column => column.name), ['room_id', 'user_id']);
  const notices = getTableConfig(communityChatRoomNotices);
  const roomNoticeRoomFk = notices.foreignKeys.find(foreignKey =>
    foreignKey.reference().columns[0]?.name === 'room_id');
  assert.equal(roomNoticeRoomFk?.getName(), 'community_chat_room_notices_room_id_community_chat_rooms_id_fk');
  assert.equal(roomNoticeRoomFk?.onDelete, 'cascade');
  assert.ok(notices.indexes.some(index => index.config.name === 'community_chat_room_notices_event' && index.config.unique));
  assert.ok(notices.columns.find(column => column.name === 'read_at'));
  assert.ok(notices.foreignKeys.some(foreignKey => foreignKey.onDelete === 'cascade'
    && foreignKey.reference().columns[0]?.name === 'room_id'));
  assert.ok(notices.foreignKeys.some(foreignKey => foreignKey.onDelete === 'cascade'
    && foreignKey.reference().columns[0]?.name === 'recipient_id'));
});

test('personal community-room colors are owner-bound and restricted to the supported palette', () => {
  const preferences = getTableConfig(communityChatUserPreferences);
  assert.equal(preferences.columns.find(column => column.name === 'user_id')?.primary, true);
  assert.equal(preferences.foreignKeys[0]?.onDelete, 'cascade');
  assert.ok(preferences.checks.some(check => check.name === 'community_chat_user_preferences_room_color_v2'));
});
