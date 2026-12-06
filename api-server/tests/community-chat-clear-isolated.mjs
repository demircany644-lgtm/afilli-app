import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { pool } from '@workspace/db';
import { getLatestCommunityChatClearEvent } from '../src/lib/community-chat-read.ts';
import { createAdminCommunityChatRouter } from '../src/routes/admin-community-chat.ts';

if (process.env.NODE_ENV === 'production' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Isolated CHT clear tests require the development database and cannot run in production');
}

const schema = `cht_clear_test_${randomUUID().replaceAll('-', '')}`;
const schemaSql = `"${schema}"`;
const actor = { id: `synthetic-admin-${randomUUID()}`, role: 'admin' };
let server;
let schemaCreated = false;

async function sharedRoomSnapshot() {
  const result = await pool.query(`SELECT count(*)::text AS count,
    md5(coalesce(string_agg(concat_ws(E'\\x1f', id::text, sequence::text, change_sequence::text,
      sender_id, body, gif::text, media_id::text, shared_book_id::text, duration_ms::text, deleted_at::text),
      E'\\x1e' ORDER BY id::text),'')) AS fingerprint
    FROM public.community_chat_messages`);
  return result.rows[0];
}

async function isolatedAdminWrite(_req, _upper, run) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL search_path TO ${schemaSql}, public`);
    const result = await run(client, actor);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

try {
  const sharedBefore = await sharedRoomSnapshot();
  await pool.query(`CREATE SCHEMA ${schemaSql}`);
  schemaCreated = true;
  await pool.query(`CREATE TABLE ${schemaSql}.community_users (
    id text PRIMARY KEY, nickname text NOT NULL, avatar text
  )`);
  await pool.query(`INSERT INTO ${schemaSql}.community_users(id,nickname) VALUES($1,'Synthetic admin')`, [actor.id]);
  await pool.query(`CREATE TABLE ${schemaSql}.community_chat_uploads (
    id uuid PRIMARY KEY, kind text NOT NULL, delete_requested_at timestamptz
  )`);
  await pool.query(`CREATE TABLE ${schemaSql}.community_chat_messages (
    sequence bigserial PRIMARY KEY,
    change_sequence bigserial NOT NULL,
    id uuid UNIQUE NOT NULL,
    room_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
    sender_id text NOT NULL,
    client_id uuid NOT NULL,
    payload_hash text NOT NULL DEFAULT '',
    body text NOT NULL,
    type text NOT NULL DEFAULT 'text',
    gif jsonb,
    media_id uuid,
    shared_book_id uuid,
    duration_ms integer,
    created_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    media_expires_at timestamptz
  )`);
  await pool.query(`CREATE TABLE ${schemaSql}.admin_audit (
    id uuid PRIMARY KEY,
    actor_id text NOT NULL,
    action text NOT NULL,
    target_type text NOT NULL,
    target_id text NOT NULL,
    reason text NOT NULL,
    changes jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`);

  const fixtureMediaId = randomUUID();
  await pool.query(`INSERT INTO ${schemaSql}.community_chat_uploads(id,kind)
    VALUES($1,'photo')`, [fixtureMediaId]);
  await pool.query(`INSERT INTO ${schemaSql}.community_chat_messages
    (id,sequence,change_sequence,sender_id,client_id,payload_hash,body,gif,media_id,duration_ms)
    SELECT gen_random_uuid(),n,n,'synthetic-cht-author',gen_random_uuid(),'','Synthetic paged message '||n,
      CASE WHEN n=55 THEN '{"id":"fixture-gif"}'::jsonb ELSE NULL END,
      CASE WHEN n=54 THEN $1::uuid ELSE NULL END,
      CASE WHEN n=53 THEN 60000 ELSE NULL END
    FROM generate_series(1,55) AS n`, [fixtureMediaId]);
  await pool.query(`SELECT setval(pg_get_serial_sequence('${schema}.community_chat_messages','sequence'),55,true),
    setval(pg_get_serial_sequence('${schema}.community_chat_messages','change_sequence'),55,true)`);

  const currentPage = await pool.query(`SELECT id,sequence FROM ${schemaSql}.community_chat_messages
    ORDER BY sequence DESC LIMIT 50`);
  const olderPage = await pool.query(`SELECT id,sequence FROM ${schemaSql}.community_chat_messages
    WHERE sequence < $1 ORDER BY sequence DESC LIMIT 50`, [currentPage.rows.at(-1).sequence]);
  assert.equal(currentPage.rowCount, 50);
  assert.equal(olderPage.rowCount, 5);
  assert.equal(new Set([...currentPage.rows, ...olderPage.rows].map((row) => row.id)).size, 55);

  const legacyClearId = randomUUID();
  const legacyClearTime = (await pool.query('SELECT now() AS at')).rows[0].at;
  await pool.query(`UPDATE ${schemaSql}.community_chat_messages
    SET deleted_at=$1,change_sequence=nextval('${schema}.community_chat_messages_change_sequence_seq')
    WHERE sequence BETWEEN 1 AND 11`, [legacyClearTime]);
  await pool.query(`INSERT INTO ${schemaSql}.admin_audit(id,actor_id,action,target_type,target_id,reason,changes,created_at)
    VALUES($1,$2,'community_chat.clear','community_chat_room',$3,'Legacy bulk clear',$4::jsonb,$5)`,
  [legacyClearId, actor.id, '00000000-0000-0000-0000-000000000000', JSON.stringify({ deletedCount: 11 }), legacyClearTime]);
  const inferredLegacyRoomId = randomUUID();
  await pool.query(`INSERT INTO ${schemaSql}.community_chat_messages
    (id,room_id,sender_id,client_id,payload_hash,body,type)
    SELECT gen_random_uuid(),$1,'synthetic-cht-author',gen_random_uuid(),'','Synthetic legacy tombstone '||n,'text'
    FROM generate_series(1,11) AS n`, [inferredLegacyRoomId]);
  const inferredClearTime = (await pool.query('SELECT now() AS at')).rows[0].at;
  await pool.query(`UPDATE ${schemaSql}.community_chat_messages
    SET deleted_at=$1,change_sequence=nextval('${schema}.community_chat_messages_change_sequence_seq')
    WHERE room_id=$2::uuid`, [inferredClearTime, inferredLegacyRoomId]);
  const markerClient = await pool.connect();
  let legacyMarker, inferredLegacyMarker;
  try {
    await markerClient.query(`SET search_path TO ${schemaSql},public`);
    legacyMarker = await getLatestCommunityChatClearEvent('00000000-0000-0000-0000-000000000000', markerClient);
    inferredLegacyMarker = await getLatestCommunityChatClearEvent(inferredLegacyRoomId, markerClient);
  } finally {
    markerClient.release();
  }
  assert.equal(legacyMarker?.id, legacyClearId);
  assert.equal(legacyMarker?.sequence, '11', 'Legacy bulk tombstones are grouped into one recoverable clear marker.');
  assert.equal(inferredLegacyMarker?.sequence, '66',
    'A large same-transaction tombstone group without an audit row is safely inferred as one legacy bulk clear.');
  assert.ok(inferredLegacyMarker?.client_id, 'The inferred legacy marker has a stable identifier.');

  const app = express();
  app.use(express.json());
  app.use(createAdminCommunityChatRouter({ adminWrite: isolatedAdminWrite }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const { port } = server.address();
  const clientId = randomUUID();
  const concurrentResponses = await Promise.all(Array.from({ length: 2 }, () =>
    fetch(`http://127.0.0.1:${port}/admin/community-chat/messages`, {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId }),
    })));
  assert.ok(concurrentResponses.every((response) => response.status === 200),
    `Concurrent retries returned an error: ${await concurrentResponses[0].clone().text()}`);
  assert.deepEqual(await Promise.all(concurrentResponses.map((response) => response.json())),
    [{ clearedCount: 44 }, { clearedCount: 44 }]);

  const clearedRows = await pool.query(`SELECT sequence,body,gif,media_id,shared_book_id,duration_ms,deleted_at,change_sequence
    FROM ${schemaSql}.community_chat_messages WHERE room_id='00000000-0000-0000-0000-000000000000'::uuid`);
  assert.equal(clearedRows.rowCount, 55);
  assert.ok(clearedRows.rows.every((row) => row.body === `Synthetic paged message ${row.sequence}`),
    'Bulk clearing keeps the old message records intact rather than making individual tombstones.');
  assert.equal(clearedRows.rows.filter((row) => row.deleted_at).length, 11,
    'Legacy tombstones remain stored but are represented by the single event marker.');
  assert.ok(clearedRows.rows.filter((row) => Number(row.sequence) > 11).every((row) => !row.deleted_at),
    'The new bulk clear does not set deleted_at on each message.');
  const mediaRow = await pool.query(`SELECT delete_requested_at FROM ${schemaSql}.community_chat_uploads
    WHERE id=$1`, [fixtureMediaId]);
  assert.ok(mediaRow.rows[0]?.delete_requested_at, 'Clear should request cleanup for attached media');
  const audit = await pool.query(`SELECT id,actor_id,action,target_id,changes
    FROM ${schemaSql}.admin_audit WHERE changes->>'clientId'=$1`, [clientId]);
  assert.equal(audit.rowCount, 1);
  assert.equal(audit.rows[0].actor_id, actor.id);
  assert.equal(audit.rows[0].action, 'community_chat.clear');
  assert.equal(audit.rows[0].target_id, '00000000-0000-0000-0000-000000000000');
  assert.equal(audit.rows[0].changes.clearedCount, 44);
  assert.equal(audit.rows[0].changes.hiddenCount, 44);
  assert.ok(Number(audit.rows[0].changes.eventSequence) > 55);
  assert.ok(Number(audit.rows[0].changes.changeSequence) > 66);
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM ${schemaSql}.admin_audit
    WHERE changes->>'clientId'=$1`, [clientId])).rows[0].n, 1,
  'Concurrent retries must not create a second event.');

  const noOpClientId = randomUUID();
  const noOp = await fetch(`http://127.0.0.1:${port}/admin/community-chat/messages`, {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: noOpClientId }),
  });
  assert.equal(noOp.status, 200);
  assert.deepEqual(await noOp.json(), { clearedCount: 0 });
  const noOpAgain = await fetch(`http://127.0.0.1:${port}/admin/community-chat/messages`, {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: noOpClientId }),
  });
  assert.deepEqual(await noOpAgain.json(), { clearedCount: 0 });

  const bulkRoomId = randomUUID();
  await pool.query(`INSERT INTO ${schemaSql}.community_chat_messages
    (id,room_id,sender_id,client_id,payload_hash,body,type)
    SELECT gen_random_uuid(),$1,'synthetic-cht-author',gen_random_uuid(),'','Synthetic 1000-row message '||n,'text'
    FROM generate_series(1,1000) AS n`, [bulkRoomId]);
  const bulkClientId = randomUUID();
  const bulkClear = await fetch(`http://127.0.0.1:${port}/admin/community-chat/messages?roomId=${bulkRoomId}`, {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: bulkClientId }),
  });
  assert.equal(bulkClear.status, 200);
  assert.deepEqual(await bulkClear.json(), { clearedCount: 1000 });
  const bulkRows = await pool.query(`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE deleted_at IS NULL)::int AS active,
      count(*) FILTER (WHERE body LIKE 'Synthetic 1000-row message %')::int AS intact
    FROM ${schemaSql}.community_chat_messages WHERE room_id=$1`, [bulkRoomId]);
  assert.deepEqual(bulkRows.rows[0], { total: 1000, active: 1000, intact: 1000 },
    'A 1000-message clear stores one event and leaves each message row intact.');
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM ${schemaSql}.admin_audit
    WHERE target_id=$1 AND changes->>'clientId'=$2`, [bulkRoomId, bulkClientId])).rows[0].n, 1);

  const sharedAfter = await sharedRoomSnapshot();
  assert.deepEqual(sharedAfter, sharedBefore,
    'The isolated route must not change any shared development-room messages');
  console.log('PASS isolated admin CHT clear route: legacy tombstones collapse to one marker; 55- and 1000-row clears keep records intact; concurrent retries are idempotent; shared development messages unchanged.');
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (schemaCreated) await pool.query(`DROP SCHEMA ${schemaSql} CASCADE`);
  await pool.end();
}
