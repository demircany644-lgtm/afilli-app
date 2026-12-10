import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { createServer as createTcpServer, createConnection } from 'node:net';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { digest } from '../src/lib/auth-crypto.ts';
import { communityChatObject } from '../src/lib/bulletin-storage.ts';
import { COMMUNITY_CHAT_SHARED_ROOM_ID } from '@workspace/db';
import { assertDevelopmentDatabaseTarget } from '../tools/development-db-guard.ts';

assertDevelopmentDatabaseTarget('Isolated shared CHT background checks');
const dbPackage = [
  new URL('../../db/package.json', import.meta.url),
  new URL('../../db/package.json', import.meta.url),
].find(path => existsSync(fileURLToPath(path)));
assert.ok(dbPackage, 'Could not locate the workspace database package.');
const requireDb = createRequire(dbPackage);
const { Pool } = requireDb('pg');

const schema = `cht_bg_test_${randomUUID().replaceAll('-', '')}`;
const schemaSql = `"${schema}"`;
const adminPool = new Pool({ connectionString: process.env.DATABASE_URL });
const fixtureIds = new Set();
const eventStreams = [];
let apiProcess;
let schemaCreated = false;

const backgroundTables = [
  'community_users',
  'afilli_auth_accounts',
  'afilli_auth_sessions',
  'afilli_account_restrictions',
  'admin_bootstrap_grants',
  'community_chat_rooms',
  'community_chat_uploads',
  'community_chat_settings',
  'community_chat_messages',
  'chat_room_themes',
  'chat_room_bans',
  'chat_room_presence',
  'admin_audit',
];

async function publicSnapshot() {
  const snapshot = {};
  for (const table of ['community_chat_messages', 'community_chat_settings', 'community_chat_uploads', 'admin_audit']) {
    const result = await adminPool.query(`SELECT count(*)::text AS count,
      coalesce(sum(hashtextextended(to_jsonb(t)::text,0)::numeric),0)::text AS fingerprint
      FROM public."${table}" t`);
    snapshot[table] = result.rows[0];
  }
  return snapshot;
}

async function freePort() {
  const server = createTcpServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function startApiServer() {
  const port = await freePort();
  const serverPath = fileURLToPath(new URL('./local-api-server.mjs', import.meta.url));
  const apiDirectory = fileURLToPath(new URL('..', import.meta.url));
  const diagnostics = [];
  apiProcess = spawn(process.execPath, ['--import', 'tsx', serverPath], {
    cwd: apiDirectory,
    env: {
      ...process.env,
      PORT: String(port),
      PGOPTIONS: `-c search_path=${schema},pg_catalog`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  apiProcess.stdout.on('data', chunk => diagnostics.push(chunk.toString()));
  apiProcess.stderr.on('data', chunk => diagnostics.push(chunk.toString()));
  const exit = once(apiProcess, 'exit');
  exit.catch(() => {});
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (apiProcess.exitCode !== null) {
      throw new Error(`Isolated API server exited early: ${diagnostics.join('').slice(-3000)}`);
    }
    try {
      await new Promise((resolve, reject) => {
        const socket = createConnection({ host: '127.0.0.1', port });
        socket.once('connect', () => { socket.destroy(); resolve(); });
        socket.once('error', reject);
      });
      return { base: `http://127.0.0.1:${port}`, exit };
    } catch {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  throw new Error(`Isolated API server did not start: ${diagnostics.join('').slice(-3000)}`);
}

async function stopApiServer() {
  if (!apiProcess || apiProcess.exitCode !== null) return;
  const exited = once(apiProcess, 'exit');
  apiProcess.kill('SIGTERM');
  let timer;
  await Promise.race([
    exited,
    new Promise(resolve => { timer = setTimeout(resolve, 10_000); }),
  ]).finally(() => clearTimeout(timer));
  if (apiProcess.exitCode === null) {
    apiProcess.kill('SIGKILL');
    await once(apiProcess, 'exit');
  }
}

async function seedPerson(id, role) {
  const token = randomBytes(32).toString('base64url');
  await adminPool.query(`INSERT INTO ${schemaSql}.community_users(id,nickname)
    VALUES($1,$2)`, [id, `Synthetic ${role}`]);
  await adminPool.query(`INSERT INTO ${schemaSql}.afilli_auth_accounts
    (user_id,email,password_hash,role,email_verified)
    VALUES($1,$2,'synthetic-test-only',$3,true)`, [id, `${randomUUID()}@example.invalid`, role]);
  await adminPool.query(`INSERT INTO ${schemaSql}.afilli_auth_sessions
    (token_hash,user_id,access_mode,expires_at)
    VALUES($1,$2,'normal',now()+interval '1 hour')`, [digest(token), id]);
  return token;
}

async function api(base, token, path, method = 'GET', body, expectedStatus = 200) {
  const response = await fetch(`${base}/api${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  assert.equal(response.status, expectedStatus,
    `${method} ${path} returned ${response.status}, expected ${expectedStatus}: ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : null;
}

async function uploadBackground(base, token, jpeg) {
  const opened = await api(base, token, '/community-chat/uploads', 'POST', {
    clientId: randomUUID(),
    kind: 'background',
    contentType: 'image/jpeg',
    size: jpeg.length,
  });
  fixtureIds.add(opened.id);
  assert.equal(opened.ready, false);
  assert.ok(opened.uploadUrl);
  const stored = await fetch(opened.uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'image/jpeg' },
    body: jpeg,
  });
  assert.ok(stored.ok, `Synthetic background upload failed (${stored.status})`);
  const ready = await api(base, token, `/community-chat/uploads/${opened.id}/complete`, 'POST', {});
  assert.equal(ready.ready, true);
  return opened.id;
}

async function openEventStream(base, token, roomId) {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/community-chat-events?roomId=${roomId}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: controller.signal,
  });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const stream = { controller, reader, buffer: '' };
  eventStreams.push(stream);
  await waitForEvent(stream, 'ready');
  return stream;
}

async function waitForEvent(stream, kind) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const match = stream.buffer.match(/data: ([^\n]+)\n\n/);
    if (match) {
      stream.buffer = stream.buffer.slice(match[0].length);
      const event = JSON.parse(match[1]);
      if (event.kind === kind) return event;
      continue;
    }
    const remaining = deadline - Date.now();
    let timer;
    const result = await Promise.race([
      stream.reader.read(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for CHT ${kind} event`)), remaining);
      }),
    ]).finally(() => clearTimeout(timer));
    if (result.done) throw new Error(`CHT event stream ended before ${kind}`);
    stream.buffer += new TextDecoder().decode(result.value, { stream: true });
  }
  throw new Error(`Timed out waiting for CHT ${kind} event`);
}

async function fetchBackground(base, token, roomId, expectedId) {
  const settings = await api(base, token, `/community-chat/settings?roomId=${roomId}`);
  assert.equal(settings.backgroundUploadId, expectedId, `Room ${roomId} did not inherit the shared background`);
  const response = await fetch(`${base}/api/community-chat/media/${expectedId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200, `Reader could not fetch shared photo for room ${roomId}`);
  assert.match(response.headers.get('content-type') ?? '', /^image\/jpeg/i);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.ok(bytes.length > 0, `Shared photo for room ${roomId} was empty`);
  return bytes;
}

try {
  assert.ok(process.env.DATABASE_URL, 'DATABASE_URL is required for the isolated CHT test');
  const sharedBefore = await publicSnapshot();
  await adminPool.query(`CREATE SCHEMA ${schemaSql}`);
  schemaCreated = true;
  for (const table of backgroundTables) {
    await adminPool.query(`CREATE TABLE ${schemaSql}."${table}" (LIKE public."${table}" INCLUDING ALL)`);
  }
  await adminPool.query(`CREATE SEQUENCE ${schemaSql}.community_chat_messages_change_sequence_seq`);

  const readerId = `cht-bg-reader-${randomUUID()}`;
  const adminId = `cht-bg-superadmin-${randomUUID()}`;
  const readerToken = await seedPerson(readerId, 'user');
  const adminToken = await seedPerson(adminId, 'superadmin');
  const roomIds = [COMMUNITY_CHAT_SHARED_ROOM_ID, randomUUID(), randomUUID()];
  for (const [index, roomId] of roomIds.entries()) {
    await adminPool.query(`INSERT INTO ${schemaSql}.community_chat_rooms(id,title,description,is_system)
      VALUES($1,$2,'Isolated shared-background fixture',$3)`,
    [roomId, `Synthetic room ${index + 1}`, index === 0]);
  }
  await adminPool.query(`INSERT INTO ${schemaSql}.community_chat_settings(id,background_color)
    VALUES(true,'#808080')`);

  // The real API runs in a separate process whose PostgreSQL search path has
  // no public fallback, so fixture queries cannot write to live CHT tables.
  const { base } = await startApiServer();
  const jpeg = await sharp({
    create: { width: 12, height: 8, channels: 3, background: { r: 60, g: 110, b: 170 } },
  }).jpeg().toBuffer();
  const firstId = await uploadBackground(base, adminToken, jpeg);
  const firstSettings = await api(base, adminToken, '/admin/community-chat/settings', 'PUT', {
    backgroundColor: '#3C6EAA',
    backgroundUploadId: firstId,
  });
  assert.equal(firstSettings.backgroundUploadId, firstId);

  for (const roomId of roomIds) {
    const bytes = await fetchBackground(base, readerToken, roomId, firstId);
    assert.ok(bytes.length > 0);
  }

  // Keep the first photo referenced by one room-specific theme. Replacing the
  // shared default must broadcast globally without marking that upload for deletion.
  await adminPool.query(`INSERT INTO ${schemaSql}.chat_room_themes
    (room_id,background_color,background_upload_id,updated_by)
    VALUES($1,'#3C6EAA',$2,$3)`, [roomIds[1], firstId, adminId]);
  const streams = await Promise.all(roomIds.map(roomId => openEventStream(base, readerToken, roomId)));
  const secondJpeg = await sharp({
    create: { width: 12, height: 8, channels: 3, background: { r: 170, g: 90, b: 55 } },
  }).jpeg().toBuffer();
  const secondId = await uploadBackground(base, adminToken, secondJpeg);
  const secondSettings = await api(base, adminToken, '/admin/community-chat/settings', 'PUT', {
    backgroundColor: '#AA5A37',
    backgroundUploadId: secondId,
  });
  assert.equal(secondSettings.backgroundUploadId, secondId);
  await Promise.all(streams.map(stream => waitForEvent(stream, 'settings')));

  for (const roomId of roomIds) {
    const bytes = await fetchBackground(base, readerToken, roomId, secondId);
    assert.ok(bytes.length > 0);
  }
  const retained = (await adminPool.query(`SELECT delete_requested_at,purged_at
    FROM ${schemaSql}.community_chat_uploads WHERE id=$1`, [firstId])).rows[0];
  assert.ok(retained, 'The old room-referenced photo row was removed');
  assert.equal(retained.delete_requested_at, null, 'A still-referenced photo was marked for deletion');
  assert.equal(retained.purged_at, null, 'A still-referenced photo was purged');
  const retainedBytes = await fetch(`${base}/api/community-chat/media/${firstId}`, {
    headers: { Authorization: `Bearer ${readerToken}` },
  });
  assert.equal(retainedBytes.status, 200, 'The old photo stopped loading while a room still referenced it');
  assert.ok((await retainedBytes.arrayBuffer()).byteLength > 0);

  // Replacing the now-unreferenced shared photo must queue it for deletion,
  // while the older photo stays eligible for use through its room theme.
  const thirdJpeg = await sharp({
    create: { width: 12, height: 8, channels: 3, background: { r: 65, g: 145, b: 95 } },
  }).jpeg().toBuffer();
  const thirdId = await uploadBackground(base, adminToken, thirdJpeg);
  const thirdSettings = await api(base, adminToken, '/admin/community-chat/settings', 'PUT', {
    backgroundColor: '#41915F',
    backgroundUploadId: thirdId,
  });
  assert.equal(thirdSettings.backgroundUploadId, thirdId);
  await Promise.all(streams.map(stream => waitForEvent(stream, 'settings')));
  const queued = (await adminPool.query(`SELECT delete_requested_at,purged_at
    FROM ${schemaSql}.community_chat_uploads WHERE id=$1`, [secondId])).rows[0];
  assert.ok(queued?.delete_requested_at, 'Replacing an unreferenced shared photo did not queue cleanup');
  assert.equal(queued.purged_at, null, 'A replacement was purged before the media sweep');
  await api(base, adminToken, '/admin/community-chat/settings', 'PUT', {
    backgroundColor: '#AA5A37',
    backgroundUploadId: secondId,
  }, 422);

  // The media sweep removes source uploads after their signed URLs expire, but
  // it must preserve the canonical image for a photo still referenced by a room.
  await adminPool.query(`UPDATE ${schemaSql}.community_chat_uploads
    SET source_put_until=now()-interval '1 second' WHERE id=ANY($1::uuid[])`, [[firstId, secondId]]);
  const sweep = await api(base, adminToken, '/__test/community-chat-media-sweep', 'POST',
    { ids: [firstId, secondId] });
  assert.equal(sweep.removed, 1, 'The sweep did not remove exactly the eligible old photo');
  assert.equal(sweep.retryNeeded, false);
  const cleanupRows = (await adminPool.query(`SELECT id,delete_requested_at,source_deleted_at,purged_at
    FROM ${schemaSql}.community_chat_uploads WHERE id=ANY($1::uuid[])`, [[firstId, secondId]])).rows;
  const kept = cleanupRows.find(row => row.id === firstId);
  const removed = cleanupRows.find(row => row.id === secondId);
  assert.ok(kept, 'The still-referenced photo row was removed');
  assert.equal(kept.delete_requested_at, null, 'The sweep queued a photo still used by a room');
  assert.ok(kept.source_deleted_at, 'The expired source upload was not cleaned');
  assert.equal(kept.purged_at, null, 'The sweep purged a photo still used by a room');
  assert.ok(removed?.delete_requested_at && removed.source_deleted_at && removed.purged_at,
    'The eligible old photo was not recorded as fully removed');
  const keptSourceExists = await communityChatObject(`${firstId}/source`).exists();
  const keptImageExists = await communityChatObject(`${firstId}/image`).exists();
  const removedSourceExists = await communityChatObject(`${secondId}/source`).exists();
  const removedImageExists = await communityChatObject(`${secondId}/image`).exists();
  assert.equal(keptSourceExists[0], false);
  assert.equal(keptImageExists[0], true);
  assert.equal(removedSourceExists[0], false);
  assert.equal(removedImageExists[0], false);
  const stillAvailable = await fetch(`${base}/api/community-chat/media/${firstId}`, {
    headers: { Authorization: `Bearer ${readerToken}` },
  });
  assert.equal(stillAvailable.status, 200, 'The sweep removed media that a room theme still references');
  assert.ok((await stillAvailable.arrayBuffer()).byteLength > 0);
  const purgedMedia = await fetch(`${base}/api/community-chat/media/${secondId}`, {
    headers: { Authorization: `Bearer ${readerToken}` },
  });
  assert.equal(purgedMedia.status, 404, 'A purged background remained available through the media endpoint');

  assert.deepEqual(await publicSnapshot(), sharedBefore,
    'The isolated test changed live shared-room messages, settings, uploads, or audit history');
  console.log('PASS isolated shared CHT background: shared-photo replacement respected room references; the media sweep removed and recorded the unreferenced photo while the referenced photo remained untouched; public chat data remained unchanged.');
} finally {
  for (const stream of eventStreams) {
    stream.controller.abort();
    await stream.reader.cancel().catch(() => {});
  }
  await stopApiServer();
  let storageCleanupError = null;
  for (const id of fixtureIds) {
    try {
      await Promise.all([
        communityChatObject(`${id}/source`).delete({ ignoreNotFound: true }),
        communityChatObject(`${id}/image`).delete({ ignoreNotFound: true }),
      ]);
    } catch (error) {
      storageCleanupError ??= error;
    }
  }
  if (schemaCreated) await adminPool.query(`DROP SCHEMA ${schemaSql} CASCADE`);
  await adminPool.end();
  if (storageCleanupError) throw storageCleanupError;
}
