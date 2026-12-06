import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pool, COMMUNITY_CHAT_SHARED_ROOM_ID, COMMUNITY_CHAT_WRITER_ROOM_ID } from '@workspace/db';
import { GetCommunityChatRoomsResponse } from '@workspace/api-zod';
import { warnExpiringCommunityChatRooms, assertCommunityChatRoomWarningSchema } from '../src/lib/community-chat-room-expiry.ts';
import { assertDevelopmentDatabaseTarget } from '../tools/development-db-guard.ts';

assertDevelopmentDatabaseTarget('Isolated room expiry warnings');
const schema = `roomwarnings_${randomUUID().replaceAll('-', '')}`;
assert.match(schema, /^roomwarnings_[a-f0-9]{32}$/);
const db = await pool.connect(), connections = [db];
let created = false, checks = 0, conflicts = 0;
const eq = (a, b, label) => { assert.deepEqual(a, b, label); checks++; };
const ok = (v, label) => { assert.ok(v, label); checks++; };
const at = new Date('2030-01-02T03:04:05.000Z'), day = 86400000;
const owner = 'synthetic-owner', other = 'synthetic-second-owner', reader = 'synthetic-reader';
const q = (...args) => db.query(...args);
const warning = (client = db) => warnExpiringCommunityChatRooms(client, at);
const rows = async () => (await q("SELECT * FROM community_chat_room_notices WHERE kind='room_expiring' ORDER BY event_key")).rows;
const count = async id => (await q('SELECT count(*)::int AS n FROM community_chat_room_notices WHERE room_id=$1', [id])).rows[0].n;
const publicState = async () => {
  const result = {};
  for (const table of ['community_chat_rooms', 'community_chat_room_requests', 'community_chat_room_notices',
    'community_chat_messages', 'social_notifications', 'afilli_auth_accounts', 'community_users']) {
    result[table] = (await q(`SELECT count(*)::int AS n,
      coalesce(sum(hashtextextended(to_jsonb(t)::text,0)::numeric),0)::text AS fingerprint
      FROM public.${table} t`)).rows[0];
  }
  return result;
};
const makeRoom = async (options = {}) => {
  const { id = randomUUID(), delta = 3600000, who = owner, system = false,
    closed = false, archived = false, paid = true, status = 'approved' } = options;
  await q(`INSERT INTO community_chat_rooms(id,owner_id,title,is_system,closed_at,archived_at,expires_at)
    VALUES($1,$2,$3,$4,$5,$6,$7)`, [id, who, `Sentetik ${id.slice(0, 8)}`, system,
    closed ? at : null, archived ? at : null, delta === null ? null : new Date(at.getTime() + delta)]);
  if (paid) await q(`INSERT INTO community_chat_room_requests(requester_id,title,room_id,status,fee_try,duration_days)
    VALUES($1,'Sentetik oda talebi',$2,$3,100,30)`, [who ?? owner, id, status]);
  return id;
};
const privateSnapshot = async () => ({
  rooms: (await q('SELECT * FROM community_chat_rooms ORDER BY id')).rows,
  requests: (await q('SELECT * FROM community_chat_room_requests ORDER BY id')).rows,
});
let before;
try {
  before = await publicState();
  await q(`CREATE SCHEMA "${schema}"`); created = true;
  await q(`SET search_path TO "${schema}",pg_catalog`);
  for (const table of ['community_users', 'community_chat_rooms', 'community_chat_room_requests']) {
    await q(`CREATE TABLE "${schema}"."${table}" (LIKE public."${table}" INCLUDING ALL)`);
    eq((await q(`SELECT count(*)::int AS n FROM "${table}"`)).rows[0].n, 0, `${table}: structure only, no real rows`);
  }
  const upgrade = await readFile(new URL('../tools/community-chat-rooms.sql', import.meta.url), 'utf8');
  await q(upgrade);
  await assertCommunityChatRoomWarningSchema(db); checks++;
  eq((await q('SELECT count(*)::int AS n FROM community_chat_room_notices')).rows[0].n, 0,
    'actual SQL provisioning creates an empty warning-ready inbox');
  eq((await q('SELECT current_schemas(false)::text[] AS names')).rows[0].names, [schema, 'pg_catalog'],
    'no public fallback can resolve a fixture write to real data');
  await q('INSERT INTO community_users(id,nickname) SELECT x,x FROM unnest($1::text[]) x', [[owner, other, reader]]);
  const legacyRoom = await makeRoom({ closed: true });
  await q(`INSERT INTO community_chat_room_notices(room_id,recipient_id,kind,event_key,message,read_at)
    VALUES($1,$2,'room_closed','synthetic-existing-close','Mevcut sentetik kapanma bildirimi',$3)`, [legacyRoom, owner, at]);
  const legacyNotice = (await q("SELECT * FROM community_chat_room_notices WHERE event_key='synthetic-existing-close'")).rows;
  const legacyState = await privateSnapshot();
  // Simulate the previously shipped setup. The upgrade under test is the actual
  // checked-in SQL above, not a test-local replacement for its missing DDL.
  await q(`ALTER TABLE community_chat_room_notices DROP CONSTRAINT community_chat_room_notices_kind,
    ADD CONSTRAINT community_chat_room_notices_kind CHECK(kind IN
      ('room_closed','room_reopened','room_expired','room_request_approved','room_request_rejected'))`);
  await assert.rejects(() => assertCommunityChatRoomWarningSchema(db), /updated room-notice constraint/); checks++;
  await assert.rejects(() => q(`INSERT INTO community_chat_room_notices(room_id,recipient_id,kind,event_key,message)
    VALUES($1,$2,'room_expiring','synthetic-old-schema-probe','Sentetik uyarı')`, [legacyRoom, owner]),
  error => error.code === '23514'); checks++;
  for (let pass = 0; pass < 2; pass++) {
    await q(upgrade);
    await assertCommunityChatRoomWarningSchema(db); checks++;
    eq(await privateSnapshot(), legacyState, `upgrade ${pass}: all existing rooms and payment requests are preserved`);
    eq((await q("SELECT * FROM community_chat_room_notices WHERE event_key='synthetic-existing-close'")).rows, legacyNotice,
      `upgrade ${pass}: existing notice identity, content and read state are preserved`);
  }
  const due = [await makeRoom({ delta: 1 }), await makeRoom({ delta: day - 1 }), await makeRoom()];
  const secondOwnerRoom = await makeRoom({ who: other });
  const excluded = [];
  for (const options of [{ delta: day }, { delta: day + 1 }, { delta: 0 }, { delta: -1 }, { delta: null },
    { closed: true }, { archived: true }, { system: true }, { id: COMMUNITY_CHAT_SHARED_ROOM_ID },
    { id: COMMUNITY_CHAT_WRITER_ROOM_ID }, { paid: false }, { status: 'pending' }, { status: 'rejected' }, { who: null }]) {
    excluded.push(await makeRoom(options));
  }
  const snapshot = await privateSnapshot();
  eq(await warning(), 4, 'only open, unarchived, paid user rooms strictly inside 0–24 hours qualify');
  eq(await privateSnapshot(), snapshot, 'warnings do not extend terms, close rooms or change payment requests');
  const initial = await rows();
  eq(initial.map(n => n.room_id).sort(), [...due, secondOwnerRoom].sort(), 'all and only eligible rooms receive a warning');
  for (const n of initial) {
    eq(n.recipient_id, n.room_id === secondOwnerRoom ? other : owner, 'only the current room owner is notified');
    eq(n.kind, 'room_expiring', 'warning is distinct from actual expiry');
    eq(n.read_at, null, 'first delivery is unread');
    ok(n.message.includes('24 saatten az') && n.message.includes('kapanacak'), 'owner receives an accurate advance warning');
    GetCommunityChatRoomsResponse.parse({ rooms: [], myRequest: null, roomNotices: [{
      id: n.id, roomId: n.room_id, kind: n.kind, roomTitle: 'Sentetik oda', message: n.message, createdAt: n.created_at,
    }] }); checks++;
  }
  eq((await q('SELECT id FROM community_chat_room_notices WHERE recipient_id=$1', [reader])).rowCount, 0,
    'unrelated users have no inbox change');
  for (const id of excluded) eq(await count(id), 0, 'excluded room has no warning, including exact boundaries');
  for (let i = 0; i < 3; i++) eq(await warning(), 0, `retry ${i} does not duplicate delivery`);
  await q('BEGIN'); await q("SET LOCAL TIME ZONE 'America/New_York'");
  eq(await warning(), 0, 'event identity does not change with session timezone');
  await q('COMMIT');
  await q('UPDATE community_chat_room_notices SET read_at=$1 WHERE recipient_id=$2', [at, owner]);
  eq(await warning(), 0, 'reading a warning does not permit it to be resent');
  ok((await rows()).filter(n => n.recipient_id === owner).every(n => n.read_at), 'existing read state is preserved');

  const period = due[2];
  await q("UPDATE community_chat_rooms SET expires_at=$2::timestamptz+interval '2 hours 1 microsecond' WHERE id=$1", [period, at]);
  eq(await warning(), 1, 'a different stored expiry period has its own delivery identity');
  await q("UPDATE community_chat_rooms SET expires_at=$2::timestamptz+interval '2 hours 2 microseconds' WHERE id=$1", [period, at]);
  eq(await warning(), 1, 'sub-millisecond expiry differences never collapse into the same event');
  await q('UPDATE community_chat_rooms SET owner_id=$2 WHERE id=$1', [period, other]);
  eq(await warning(), 1, 'a different current recipient has its own delivery identity');
  eq(await warning(), 0, 'the same room, recipient and expiry period remain deduplicated');
  const periodNotices = (await rows()).filter(n => n.room_id === period);
  eq(new Set(periodNotices.map(n => n.event_key)).size, periodNotices.length, 'period/recipient keys are unique');
  eq(periodNotices.at(-1)?.kind, 'room_expiring', 'old period history remains intact');
  await q('UPDATE community_chat_rooms SET archived_at=$2 WHERE id=$1', [period, at]);
  eq(await warning(), 0, 'archiving does not resurrect or replace an earlier warning');

  const rollbackRoom = await makeRoom();
  await q('BEGIN');
  eq(await warning(), 1, 'warning can be inserted inside a caller transaction');
  await q('ROLLBACK');
  eq(await count(rollbackRoom), 0, 'failed transaction leaves no partial notification');
  eq(await warning(), 1, 'retry after rollback delivers exactly once');

  const locked = await makeRoom();
  const peer = await pool.connect(); connections.push(peer);
  await peer.query(`SET search_path TO "${schema}",pg_catalog`);
  await q('BEGIN');
  eq(await warning(), 1, 'first server holds the due room and its uncommitted delivery');
  await peer.query('BEGIN');
  await assert.rejects(() => peer.query('SELECT id FROM community_chat_rooms WHERE id=$1 FOR UPDATE NOWAIT', [locked]),
    error => error.code === '55P03'); checks++; conflicts++;
  await peer.query('ROLLBACK');
  await peer.query('BEGIN');
  eq(await warning(peer), 0, 'second server skips a proven locked candidate');
  await peer.query('COMMIT');
  await q('COMMIT');
  eq(await count(locked), 1, 'concurrent servers leave one durable warning');
  eq(await warning(peer), 0, 'retry on another connection sees the committed delivery');

  const changing = await makeRoom();
  await q('BEGIN');
  await q('UPDATE community_chat_rooms SET closed_at=$2 WHERE id=$1', [changing, at]);
  eq(await warning(peer), 0, 'a concurrent close prevents selection of the locked room');
  await q('COMMIT');
  eq(await warning(peer), 0, 'a closed room remains ineligible after commit');
  eq(await count(changing), 0, 'a close winner leaves no stale advance warning');
  const transferred = await makeRoom();
  await q('BEGIN');
  await q('UPDATE community_chat_rooms SET owner_id=$2 WHERE id=$1', [transferred, other]);
  eq(await warning(peer), 0, 'ownership changes cannot notify the previous owner while uncommitted');
  await q('COMMIT');
  eq(await warning(peer), 1, 'current owner is notified after the transfer commits');
  eq((await q('SELECT recipient_id FROM community_chat_room_notices WHERE room_id=$1', [transferred])).rows, [{ recipient_id: other }],
    'no notification leaked to the former owner');

  const backlog = [];
  for (let i = 0; i < 27; i++) backlog.push(await makeRoom());
  eq(await warning(), 25, 'one pass is bounded to the existing worker batch size');
  eq(await warning(), 2, 'previously warned rooms cannot starve remaining candidates');
  eq(await warning(), 0, 'drained backlog remains idempotent');
  eq((await q('SELECT count(*)::int AS n FROM community_chat_room_notices WHERE room_id=ANY($1::uuid[])', [backlog])).rows[0].n, 27,
    'every eligible backlog room has exactly one warning');
  const liveClock = randomUUID();
  await makeRoom({ id: liveClock, delta: 0 });
  await q('UPDATE community_chat_rooms SET closed_at=$1 WHERE id<>$2', [at, liveClock]);
  await q("UPDATE community_chat_rooms SET expires_at=statement_timestamp()+interval '2 hours' WHERE id=$1", [liveClock]);
  eq(await warnExpiringCommunityChatRooms(db), 1, 'production default uses database statement time without an injected clock');
  eq(await warnExpiringCommunityChatRooms(db), 0, 'default-clock retries are also idempotent');

  const [readRoute, screen] = await Promise.all([
    readFile(new URL('../src/routes/community-chat.ts', import.meta.url), 'utf8'),
    readFile(new URL('../../app/community-chat.tsx', import.meta.url), 'utf8'),
  ]);
  ok(/UPDATE community_chat_room_notices SET read_at=now\(\)\s+WHERE recipient_id=\$1 AND read_at IS NULL`, \[actor.id\]/.test(readRoute),
    'existing read-all action remains scoped to authenticated recipient');
  ok(/roomNotices \?\? \[\]\)\.map\(notice =>/.test(screen) && /notice\.message/.test(screen),
    'existing CHT notice component renders the new warning without a new page');
  eq(await publicState(), before, 'real rooms, notices, requests, messages, accounts and social inboxes are unchanged');
  console.log(`PASS: ${checks} isolated room-warning checks; ${conflicts} proven row-lock conflict. Only synthetic data used.`);
} finally {
  for (const client of connections) await client.query('ROLLBACK').catch(() => {});
  await q('SET search_path TO public');
  if (created) await q(`DROP SCHEMA "${schema}" CASCADE`);
  for (const client of connections) client.release();
  await pool.end();
}
