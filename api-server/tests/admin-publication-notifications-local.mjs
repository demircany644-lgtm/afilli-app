import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { notifyAdminPublication } from '../src/lib/admin-publication-notifications.ts';

const requireDb = createRequire(new URL('../../db/package.json', import.meta.url));
const { Pool } = requireDb('pg');
const pool = new Pool();
const client = await pool.connect();

try {
  await client.query('BEGIN');
  await client.query(`CREATE TEMP TABLE afilli_auth_accounts(
    user_id text PRIMARY KEY, role text NOT NULL, disabled boolean NOT NULL DEFAULT false
  ) ON COMMIT DROP`);
  await client.query('CREATE TEMP TABLE community_users(id text PRIMARY KEY) ON COMMIT DROP');
  await client.query(`CREATE TEMP TABLE social_notifications(
    recipient_id text NOT NULL, actor_id text NOT NULL, kind text NOT NULL, event_key text NOT NULL,
    notification_body text NOT NULL, bulletin_id uuid, video_id uuid, book_id uuid,
    UNIQUE(recipient_id,event_key)
  ) ON COMMIT DROP`);

  const users = ['root-admin', 'second-admin', 'reader', 'disabled-reader', 'legacy-reader'];
  await client.query('INSERT INTO community_users(id) SELECT unnest($1::text[])', [users]);
  await client.query(`INSERT INTO afilli_auth_accounts(user_id,role,disabled) VALUES
    ('root-admin','superadmin',false),('second-admin','management',false),
    ('reader','user',false),('disabled-reader','superadmin',true)`);

  assert.equal(await notifyAdminPublication(client, 'reader', 'bulletin', randomUUID()), 0,
    'regular users cannot create global publication notices');
  assert.equal(await notifyAdminPublication(client, 'disabled-reader', 'video', randomUUID()), 0,
    'disabled Superadmin accounts cannot create global publication notices');

  const bulletinId = randomUUID();
  const videoId = randomUUID();
  const bookId = randomUUID();
  for (const [kind, id] of [['bulletin', bulletinId], ['video', videoId], ['book', bookId]]) {
    assert.equal(await notifyAdminPublication(client, 'root-admin', kind, id), 3,
      `${kind} notices reach every active user except the author`);
    assert.equal(await notifyAdminPublication(client, 'root-admin', kind, id), 0,
      `${kind} retries do not duplicate notices`);
  }

  const result = await client.query(`SELECT recipient_id,actor_id,kind,event_key,notification_body,
    bulletin_id,video_id,book_id FROM social_notifications ORDER BY event_key,recipient_id`);
  assert.equal(result.rowCount, 9);
  assert.ok(result.rows.every((row) => row.actor_id === 'root-admin' && row.kind === 'admin_publication'));
  assert.ok(!result.rows.some((row) => row.recipient_id === 'root-admin' || row.recipient_id === 'disabled-reader'));
  assert.ok(result.rows.some((row) => row.bulletin_id === bulletinId && row.video_id === null && row.book_id === null));
  assert.ok(result.rows.some((row) => row.video_id === videoId && row.bulletin_id === null && row.book_id === null));
  assert.ok(result.rows.some((row) => row.book_id === bookId && row.bulletin_id === null && row.video_id === null));
  assert.ok(result.rows.some((row) => row.recipient_id === 'legacy-reader'),
    'active community users without an auth-account row remain eligible');

  const [bulletins, videos, writer] = await Promise.all([
    readFile(new URL('../src/routes/bulletins.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/routes/videos.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/lib/writer-service.ts', import.meta.url), 'utf8'),
  ]);
  assert.match(bulletins, /notifyAdminPublication\(client, person\.id, 'bulletin', id\)/);
  assert.match(videos, /notifyAdminPublication\(client, actor\.id, 'video', id\)/);
  assert.match(writer, /!previouslyPublished && published && input\.action === 'publish'[\s\S]*notifyAdminPublication\(db, owner, 'book', id\)/);
  console.log('PASS: Superadmin-only, active-recipient, idempotent notices cover new bulletins, videos, and first book publications.');
} finally {
  await client.query('ROLLBACK').catch(() => {});
  client.release();
  await pool.end();
}
