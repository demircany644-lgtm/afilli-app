import assert from 'node:assert/strict';
import { pool, COMMUNITY_CHAT_SHARED_ROOM_ID, COMMUNITY_CHAT_WRITER_ROOM_ID } from '@workspace/db';
import { ensureStaffRoleSchema } from '../src/lib/staff-role-schema.ts';
import {
  ensureCommunityChatGuestSessionsSchema, ensureCommunityChatPreferencesSchema, ensureWriterChatRoom, getCommunityChatMessages,
  getCommunityChatOnline, getCommunityChatRooms, getCommunityChatSettings, getCommunityChatState,
} from '../src/lib/community-chat-read.ts';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('System room seeding test must not run against production.');
}

try {
  await ensureCommunityChatGuestSessionsSchema();
  await ensureCommunityChatGuestSessionsSchema();
  await ensureStaffRoleSchema();
  const permanentlyDeleted = new Set((await pool.query(`SELECT target_id FROM admin_audit
    WHERE action='community_chat.room_delete' AND target_type='community_chat_room'
      AND target_id=ANY($1::text[])`, [[COMMUNITY_CHAT_SHARED_ROOM_ID, COMMUNITY_CHAT_WRITER_ROOM_ID]])).rows.map(row => row.target_id));
  const beforeShared = (await pool.query(
    'SELECT id,title,description,is_system,closed_at,archived_at,expires_at FROM community_chat_rooms WHERE id=$1',
    [COMMUNITY_CHAT_SHARED_ROOM_ID],
  )).rows[0] ?? null;
  const before = (await pool.query(
    'SELECT id,title,description,is_system,closed_at,archived_at,expires_at FROM community_chat_rooms WHERE id=$1',
    [COMMUNITY_CHAT_WRITER_ROOM_ID],
  )).rows[0] ?? null;
  await ensureCommunityChatPreferencesSchema();
  await ensureWriterChatRoom();
  await ensureWriterChatRoom();
  const after = (await pool.query(
    'SELECT id,title,description,is_system,closed_at,archived_at,expires_at FROM community_chat_rooms WHERE id=$1',
    [COMMUNITY_CHAT_WRITER_ROOM_ID],
  )).rows[0];
  if (permanentlyDeleted.has(COMMUNITY_CHAT_WRITER_ROOM_ID)) {
    assert.equal(after, undefined, 'room initialization must respect the permanent-deletion tombstone');
  } else {
    assert.ok(after, 'the dedicated writer room must exist after initialization');
    assert.equal(after.id, COMMUNITY_CHAT_WRITER_ROOM_ID);
    assert.equal(after.is_system, true);
    if (before) assert.deepEqual(after, before, 'reinitializing must preserve existing room settings');
    else {
      assert.equal(after.title, 'Yazar Sohbeti');
      assert.equal(after.description, 'Afilli içinden açılan ortak yazar sohbeti.');
    }
  }
  const afterShared = (await pool.query(
    'SELECT id,title,description,is_system,closed_at,archived_at,expires_at FROM community_chat_rooms WHERE id=$1',
    [COMMUNITY_CHAT_SHARED_ROOM_ID],
  )).rows[0] ?? null;
  if (permanentlyDeleted.has(COMMUNITY_CHAT_SHARED_ROOM_ID)) {
    assert.equal(afterShared, null, 'shared-room initialization must also respect permanent deletion');
  } else if (beforeShared) {
    assert.deepEqual(afterShared, { ...beforeShared, title: 'Afilli – Ana Sohbet 1' },
      'reinitializing standardizes the shared-room title without changing its identity or lifecycle');
  } else {
    assert.ok(afterShared, 'the shared system room must be seeded when it was not deleted');
  }
  if (afterShared) {
    assert.equal(afterShared.id, COMMUNITY_CHAT_SHARED_ROOM_ID);
    assert.equal(afterShared.title, 'Afilli – Ana Sohbet 1');
  }
  const rooms = await getCommunityChatRooms('room-seeding-test');
  const writerRoomIsOpen = !after.closed_at && !after.archived_at
    && (!after.expires_at || new Date(after.expires_at).getTime() > Date.now());
  assert.equal(rooms.rooms.some((room) => room.id === COMMUNITY_CHAT_WRITER_ROOM_ID), writerRoomIsOpen,
    'initialization preserves whether an existing system room is currently visible');
  const [state, online, messages, settings] = await Promise.all([
    getCommunityChatState('room-seeding-test', COMMUNITY_CHAT_WRITER_ROOM_ID),
    getCommunityChatOnline(COMMUNITY_CHAT_WRITER_ROOM_ID),
    getCommunityChatMessages(undefined, 'room-seeding-test', COMMUNITY_CHAT_WRITER_ROOM_ID),
    getCommunityChatSettings(),
  ]);
  assert.equal(state.roomId, COMMUNITY_CHAT_WRITER_ROOM_ID);
  assert.ok(Array.isArray(online.items));
  assert.ok(Array.isArray(messages.items));
  assert.match(settings.backgroundColor, /^#[0-9a-f]{6}$/i);
  const styleColumns = (await pool.query(`SELECT column_name FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='community_chat_user_preferences'
      AND column_name IN ('staff_text_color','staff_bubble_color','staff_name_color','staff_style_permission')
    ORDER BY column_name`)).rows.map(row => row.column_name);
  assert.deepEqual(styleColumns, ['staff_bubble_color', 'staff_name_color', 'staff_style_permission', 'staff_text_color']);
  const guestColumns = (await pool.query(`SELECT column_name FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='community_chat_guest_sessions'
    ORDER BY ordinal_position`)).rows.map(row => row.column_name);
  assert.deepEqual(guestColumns, ['token_hash', 'user_id', 'created_at', 'expires_at']);
  const guestIndexes = (await pool.query(`SELECT indexname FROM pg_indexes
    WHERE schemaname=current_schema() AND tablename='community_chat_guest_sessions'
    ORDER BY indexname`)).rows.map(row => row.indexname);
  assert.deepEqual(guestIndexes, ['community_chat_guest_session_expiry', 'community_chat_guest_session_user', 'community_chat_guest_sessions_pkey']);
  const roleConstraint = (await pool.query(`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
    WHERE conrelid='afilli_auth_accounts'::regclass AND conname='afilli_auth_accounts_supported_role_v3'`)).rows[0]?.definition ?? '';
  assert.match(roleConstraint, /management/);
  assert.match(roleConstraint, /vip/);
  assert.match(roleConstraint, /master/);
  console.log(`PASS additive role/style schema, idempotent room seed, and room/state/online/message/settings reads; writer room existed before test: ${Boolean(before)}.`);
} finally {
  await pool.end();
}
