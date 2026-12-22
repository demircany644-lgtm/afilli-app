import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import express from 'express';
import sharp from 'sharp';
import { pool } from '@workspace/db';
import { transaction } from '../src/lib/community.ts';
import { setMediaReservation, previewWriterCleanup, applyWriterCleanup } from '../src/lib/writer-retention.ts';
import { syncMediaRefs } from '../src/lib/writer-service.ts';
import { deltaMediaIds, mediaIds, normalizeDocument } from '../src/lib/writer-document.ts';
import { transcribeVoice } from '../src/lib/writer-voice.ts';
import { writerObject } from '../src/lib/bulletin-storage.ts';
import { getWriterCleanupHealth, recordWriterCleanupAlertTransition, monitorWriterCleanup } from '../src/lib/writer-cleanup-health.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// Real PostgreSQL locks/transactions; isolated tables, no customer data or paid calls.
if (process.env.NODE_ENV === 'production') throw new Error('Development retention tests only');
const storageTestEnabled = process.env.WRITER_RETENTION_STORAGE === 'true';
console.log(`REAL_STORAGE_INTEGRATION=${storageTestEnabled}`);
const schema = `retention_test_${randomUUID().replaceAll('-', '')}`;
pool.options.options = `-c search_path=${schema}`;
const admin = await pool.connect();
await admin.query(`CREATE SCHEMA ${schema}`);
await admin.query(`SET search_path TO ${schema}`);
admin.release();
const owner = 'retention-owner', foreign = 'retention-other';
const deleted = [];
const remove = async path => { deleted.push(path); };
const ids = new Set();
const storageKeys = [];
let testApiServer;
async function safeStorage(operation, label) {
  try { return await operation(); }
  catch { throw new Error(`Synthetic storage ${label} failed.`); }
}
async function image(fields = '') {
  const id = randomUUID(); ids.add(id);
  await pool.query(`INSERT INTO writer_uploads(id,owner_id,ready,created_at,released_at,orphaned_at)
    VALUES($1,$2,true,now()-interval '120 days',now()-interval '90 days',now()-interval '31 days')`, [id, owner]);
  if (fields) await pool.query(`UPDATE writer_uploads SET ${fields} WHERE id=$1`, [id]);
  return id;
}
const has = async id => !!(await pool.query('SELECT id FROM writer_uploads WHERE id=$1', [id])).rowCount;
const document = id => ({ cover: `/api/writer-media/${id}`, chapters: [] });
{
  const photoId = randomUUID(), otherId = randomUUID(), chapterId = randomUUID(), secondChapterId = randomUUID();
  const legacy = normalizeDocument({ title: 'Eski taslak', description: '', genres: [], ageRating: 'all', language: 'Türkçe',
    completion: 'ongoing', cover: null, chapters: [{ id: randomUUID(), title: 'Bölüm', html: '<p>Metin</p>', status: 'draft' }] });
  assert.equal(legacy.chapters[0].image, null, 'old documents without a chapter photo remain valid');
  assert.throws(() => normalizeDocument({ ...legacy, chapters: [{ ...legacy.chapters[0], image: 'https://example.com/photo.jpg' }] }),
    error => error.status === 400, 'chapter photos must use the protected writer-media path');
  const before = { cover: null, chapters: [
    { id: chapterId, title: 'Bölüm', html: '', image: `/api/writer-media/${photoId}`, status: 'draft' },
    { id: secondChapterId, title: 'İkinci bölüm', html: `<p><img src="/api/writer-media/${otherId}"></p>`, image: `/api/writer-media/${photoId}`, status: 'draft' },
  ] };
  assert.deepEqual(mediaIds(before), [photoId, otherId]);
  const after = { ...before, chapters: [{ ...before.chapters[0], image: null }, before.chapters[1]] };
  assert.deepEqual(deltaMediaIds(before, after, [chapterId], []), { next: [], removed: [] },
    'media shared by another chapter remains retained after clearing one photo');
  const withoutSharedPhoto = { ...after, chapters: [after.chapters[0], { ...after.chapters[1], image: null }] };
  assert.deepEqual(deltaMediaIds(before, withoutSharedPhoto, [chapterId, secondChapterId], []), { next: [otherId], removed: [photoId] });
}
async function expectStatus(promise, status) {
  await assert.rejects(promise, error => error.status === status);
}
async function copiedBookMediaRetention() {
  const [{ default: writerRouter }, { default: writerMediaRouter }] = await Promise.all([
    import('../src/routes/writer.ts'),
    import('../src/routes/writer-media.ts'),
  ]);
  const app = express();
  app.use(express.json({ limit: '32mb' }));
  // Keep the real writer routes and service, while granting this in-process
  // test app access only to the synthetic owner in its isolated schema.
  app.use((req, _res, next) => {
    req.afilliUserId = owner;
    req.log = { error: () => {} };
    next();
  });
  app.use(writerMediaRouter);
  app.use(writerRouter);
  testApiServer = app.listen(0, '127.0.0.1');
  await new Promise(resolve => testApiServer.once('listening', resolve));
  const address = testApiServer.address();
  assert.ok(address && typeof address === 'object');
  const api = async (path, method = 'GET', body, expected = 200) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = response.status === 204 ? null : await response.json();
    assert.equal(response.status, expected, `${method} ${path}: ${value?.error ?? response.status}`);
    return value;
  };

  await pool.query('INSERT INTO community_users(id,nickname,avatar) VALUES($1,$2,NULL),($3,$4,NULL)',
    [owner, 'Retansiyon test yazarı', foreign, 'Retansiyon test okuru']);
  const baselineMedia = new Set((await previewWriterCleanup(100))
    .filter(item => item.kind === 'media').map(item => item.id));
  const uploadImage = async () => {
    const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#9a2740' } }).jpeg().toBuffer();
    const upload = await api('/writer-uploads', 'POST', { contentType: 'image/jpeg', size: bytes.length });
    storageKeys.push(`${upload.id}/source`, `${upload.id}/image`);
    let put;
    try {
      put = await fetch(upload.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'image/jpeg' },
        body: bytes,
      });
    } catch {
      throw new Error('Synthetic writer image upload failed.');
    }
    assert.equal(put.status, 200, 'synthetic writer image upload failed');
    await api(`/writer-uploads/${upload.id}/complete`, 'POST', {});
    await pool.query(`UPDATE writer_uploads SET created_at=now()-interval '120 days',
      released_at=now()-interval '90 days',orphaned_at=now()-interval '31 days' WHERE id=$1`, [upload.id]);
    return upload.id;
  };
  const sourceId = randomUUID(), coverId = await uploadImage(), chapterImageId = await uploadImage();
  const chapterId = randomUUID(), commentId = randomUUID();
  const mediaIds = [coverId, chapterImageId];

  const originalDocument = {
    title: 'Kopyalanan test kitabı',
    description: 'Kapak ve bölüm görseli koruma kontrolü',
    genres: ['Roman'],
    ageRating: 'all',
    language: 'Türkçe',
    completion: 'ongoing',
    cover: `/api/writer-media/${coverId}`,
    chapters: [{
      id: chapterId,
      title: 'Görselli bölüm',
      html: `<p>Metin<img src="/api/writer-media/${chapterImageId}" alt="Bölüm görseli"></p>`,
      status: 'draft',
    }],
  };
  const source = await api(`/writer-books/${sourceId}`, 'PUT', {
    document: originalDocument, expectedRevision: 0, saveId: randomUUID(), localId: sourceId,
  });
  await pool.query('INSERT INTO writer_likes(book_id,user_id) VALUES($1,$2)', [sourceId, foreign]);
  await pool.query('INSERT INTO writer_comments(id,book_id,body) VALUES($1,$2,$3)',
    [commentId, sourceId, 'Kaynak kitaptaki özgün yorum']);
  const originalBeforeCopy = await api(`/writer-books/${sourceId}`);
  const interactionsBeforeCopy = (await pool.query(`SELECT 'like' AS kind,user_id AS value FROM writer_likes WHERE book_id=$1
    UNION ALL SELECT 'comment',body FROM writer_comments WHERE book_id=$1 ORDER BY kind,value`, [sourceId])).rows;
  const baselineBook = (await pool.query('SELECT id,title,writer_data,writer_revision,cover FROM authored_books WHERE id=$1', [sourceId])).rows[0];
  const copy = await api(`/writer-books/${sourceId}/copy`, 'POST', { clientRequestId: randomUUID() });
  assert.notEqual(copy.id, sourceId);
  assert.equal(copy.document.cover, originalDocument.cover);
  assert.equal(copy.document.chapters[0].html, originalBeforeCopy.document.chapters[0].html);
  assert.notEqual(copy.document.chapters[0].id, chapterId);
  assert.ok(copy.document.chapters.every(chapter => chapter.status === 'draft'));
  assert.deepEqual(await api(`/writer-books/${sourceId}`), originalBeforeCopy,
    'copy API leaves the original manuscript and revision unchanged');
  const originalAfterCopy = (await pool.query('SELECT id,title,writer_data,writer_revision,cover FROM authored_books WHERE id=$1', [sourceId])).rows[0];
  assert.deepEqual(originalAfterCopy, baselineBook);
  const interactionsAfterCopy = (await pool.query(`SELECT 'like' AS kind,user_id AS value FROM writer_likes WHERE book_id=$1
    UNION ALL SELECT 'comment',body FROM writer_comments WHERE book_id=$1 ORDER BY kind,value`, [sourceId])).rows;
  assert.deepEqual(interactionsAfterCopy, interactionsBeforeCopy);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM writer_likes WHERE book_id=$1', [copy.id])).rows[0].count, 0);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM writer_comments WHERE book_id=$1', [copy.id])).rows[0].count, 0);
  const bothBookRefs = await pool.query(`SELECT media_id,book_id FROM writer_media_refs
    WHERE media_id=ANY($1::uuid[]) ORDER BY media_id,book_id`, [mediaIds]);
  assert.equal(bothBookRefs.rowCount, 4, 'cover and chapter images are referenced by source and copy');
  assert.deepEqual((await previewWriterCleanup(100)).filter(item => mediaIds.includes(item.id)), []);
  const deletionStart = deleted.length;
  await applyWriterCleanup(100, remove);
  assert.deepEqual(deleted.slice(deletionStart), [], 'cleanup does not claim images still used by either book');
  for (const id of mediaIds) {
    assert.ok(await has(id));
    assert.equal((await safeStorage(() => writerObject(`${id}/image`).exists(), 'availability check'))[0], true);
  }

  const withoutImages = document => ({
    ...document,
    cover: null,
    chapters: document.chapters.map(chapter => ({ ...chapter, html: '<p>Görsel kaldırıldı.</p>' })),
  });
  await api(`/writer-books/${sourceId}`, 'PUT', {
    document: withoutImages(originalDocument), expectedRevision: source.revision, saveId: randomUUID(), localId: sourceId,
  });
  const afterSourceRelease = (await previewWriterCleanup(100)).filter(item => mediaIds.includes(item.id));
  assert.deepEqual(afterSourceRelease, [], 'the copy alone still protects both images');
  const sourceOnlyRefs = await pool.query(`SELECT count(*)::int AS count FROM writer_media_refs
    WHERE media_id=ANY($1::uuid[]) AND book_id=$2`, [mediaIds, sourceId]);
  assert.equal(sourceOnlyRefs.rows[0].count, 0);
  const copyRefs = await pool.query(`SELECT count(*)::int AS count FROM writer_media_refs
    WHERE media_id=ANY($1::uuid[]) AND book_id=$2`, [mediaIds, copy.id]);
  assert.equal(copyRefs.rows[0].count, 2);
  const afterSourceDeleteStart = deleted.length;
  await applyWriterCleanup(100, remove);
  assert.deepEqual(deleted.slice(afterSourceDeleteStart), []);
  for (const id of mediaIds) assert.ok(await has(id));

  await api(`/writer-books/${copy.id}`, 'PUT', {
    document: withoutImages(copy.document), expectedRevision: copy.revision, saveId: randomUUID(), localId: copy.id,
  });
  const afterBothRelease = await previewWriterCleanup(100);
  const newlyEligible = afterBothRelease.filter(item => item.kind === 'media' && !baselineMedia.has(item.id));
  assert.deepEqual(new Set(newlyEligible.map(item => item.id)), new Set(mediaIds),
    'only the two newly unreferenced synthetic files enter cleanup');
  assert.ok(newlyEligible.every(item => item.action === 'observe'));
  const observed = await applyWriterCleanup(100, remove);
  assert.deepEqual(new Set(observed.filter(item => mediaIds.includes(item.id)).map(item => item.outcome)),
    new Set(['observed']));
  for (const id of mediaIds) assert.ok(await has(id), 'the orphan grace period begins before physical deletion');

  await pool.query(`UPDATE writer_uploads SET orphaned_at=now()-interval '31 days' WHERE id=ANY($1::uuid[])`, [mediaIds]);
  const readyToDelete = (await previewWriterCleanup(100)).filter(item => mediaIds.includes(item.id));
  assert.equal(readyToDelete.length, 2);
  assert.ok(readyToDelete.every(item => item.action === 'delete'));
  const deletionStartAfterGrace = deleted.length;
  const finalOutcomes = await applyWriterCleanup(100, remove);
  assert.deepEqual(new Set(finalOutcomes.filter(item => mediaIds.includes(item.id)).map(item => item.outcome)),
    new Set(['deleted']));
  assert.deepEqual(new Set(deleted.slice(deletionStartAfterGrace)),
    new Set(mediaIds.flatMap(id => [`${id}/source`, `${id}/image`])));
  for (const id of mediaIds) assert.equal(await has(id), false);
  assert.deepEqual((await pool.query(`SELECT 'like' AS kind,user_id AS value FROM writer_likes WHERE book_id=$1
    UNION ALL SELECT 'comment',body FROM writer_comments WHERE book_id=$1 ORDER BY kind,value`, [sourceId])).rows,
  interactionsBeforeCopy, 'releasing media from both manuscripts does not alter the original interactions');
  console.log('PASS real copy API retains uploaded cover/chapter images across both manuscripts and cleans only the unreferenced test files after grace');
}
try {
  await pool.query(`CREATE TABLE writer_uploads (
    id uuid PRIMARY KEY, owner_id text NOT NULL, content_type text NOT NULL DEFAULT 'image/jpeg',
    size int NOT NULL DEFAULT 1, ready boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(), released_at timestamptz,
    orphaned_at timestamptz, deleting_at timestamptz);
    CREATE TABLE authored_books (
      id uuid PRIMARY KEY, author_id text, local_id text, title text NOT NULL DEFAULT '',
      body text NOT NULL DEFAULT '', cover text, genre text, writer_data jsonb, published_data jsonb,
      writer_revision int NOT NULL DEFAULT 0, publication text NOT NULL DEFAULT 'draft',
      created_at timestamptz NOT NULL DEFAULT now(), published_at timestamptz,
      writer_updated_at timestamptz, last_save_id uuid, last_save_hash text,
      moderation_hidden boolean NOT NULL DEFAULT false);
    CREATE TABLE community_users (id text PRIMARY KEY,nickname text NOT NULL,avatar text);
    CREATE TABLE bulletins (id uuid PRIMARY KEY,book_id uuid,moderation_hidden boolean NOT NULL DEFAULT false);
    CREATE TABLE writer_book_deletions (book_id uuid PRIMARY KEY,owner_id text NOT NULL);
    CREATE TABLE writer_book_copies (
      owner_id text NOT NULL,source_book_id uuid NOT NULL,client_request_id uuid NOT NULL,
      copy_book_id uuid,created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(owner_id,source_book_id,client_request_id));
    CREATE TABLE writer_media_refs (
      media_id uuid REFERENCES writer_uploads(id) ON DELETE CASCADE,
      book_id uuid REFERENCES authored_books(id) ON DELETE CASCADE, version text,
      PRIMARY KEY(media_id,book_id,version));
    CREATE TABLE writer_media_reservations (
      media_id uuid REFERENCES writer_uploads(id) ON DELETE CASCADE,
      reservation_id uuid, released_at timestamptz, PRIMARY KEY(media_id,reservation_id));
    CREATE TABLE writer_likes (book_id uuid NOT NULL,user_id text NOT NULL,PRIMARY KEY(book_id,user_id));
    CREATE TABLE writer_comments (id uuid PRIMARY KEY,book_id uuid NOT NULL,body text NOT NULL);
    CREATE TABLE prohibited_image_references (
      id uuid PRIMARY KEY,hashes text[] NOT NULL DEFAULT '{}',ready boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE writer_voice_requests (
      id uuid PRIMARY KEY,owner_id text,audio_hash text,status text,text text,seconds int,
      created_at timestamptz DEFAULT now(),result_expires_at timestamptz);
    CREATE TABLE writer_voice_usage (user_id text,day date DEFAULT CURRENT_DATE,seconds int);
    CREATE TABLE writer_cleanup_health (
      id int PRIMARY KEY CHECK(id=1),started_at timestamptz NOT NULL,finished_at timestamptz,
      last_success_at timestamptz,outcome text NOT NULL,counts jsonb NOT NULL,
      storage_failure_runs int NOT NULL DEFAULT 0);
    CREATE TABLE writer_cleanup_alert_state (
      id int PRIMARY KEY CHECK(id=1),warning_state text);`);
  assert.deepEqual((await getWriterCleanupHealth()).warnings, ['never_succeeded']);
  assert.equal((await recordWriterCleanupAlertTransition(['never_succeeded'])).transition, 'alert');
  assert.equal((await recordWriterCleanupAlertTransition(['never_succeeded'])).transition, 'unchanged');
  assert.equal((await recordWriterCleanupAlertTransition(['cleanup_overdue'])).transition, 'alert');
  assert.equal((await recordWriterCleanupAlertTransition([])).transition, 'recovered');
  assert.equal((await recordWriterCleanupAlertTransition([])).transition, 'unchanged');
  assert.equal((await recordWriterCleanupAlertTransition(['cleanup_overdue'])).transition, 'alert');
  assert.equal((await recordWriterCleanupAlertTransition([])).transition, 'recovered');
  assert.deepEqual((await pool.query('SELECT warning_state FROM writer_cleanup_alert_state WHERE id=1')).rows,
    [{ warning_state: '' }]);
  await assert.rejects(recordWriterCleanupAlertTransition(['PRIVATE_TRANSCRIPT']));
  const legacy = await image('released_at=NULL,orphaned_at=NULL');
  const offline = await image(), device = randomUUID();
  await setMediaReservation(owner, offline, device, true);
  // Releasing the initial hold does not release another offline device.
  await setMediaReservation(owner, offline, offline, false);
  const draft = await image(), published = await image(), missingRef = await image(), legacyBody = await image();
  for (const [id, version] of [[draft, 'draft'], [published, 'published']]) {
    const book = randomUUID();
    await pool.query('INSERT INTO authored_books(id) VALUES($1)', [book]);
    await pool.query('INSERT INTO writer_media_refs VALUES($1,$2,$3)', [id, book, version]);
  }
  await pool.query('INSERT INTO authored_books(id,published_data) VALUES($1,$2)', [randomUUID(), document(missingRef)]);
  await pool.query('INSERT INTO authored_books(id,body) VALUES($1,$2)', [randomUUID(), `<img src="/api/writer-media/${legacyBody}">`]);
  const justReleased = await image("released_at=now(),orphaned_at=NULL");
  const observe = await image('orphaned_at=NULL'), eligible = await image();
  const pending = await image('ready=false,released_at=NULL');
  const recent = await image("created_at=now()-interval '1 day'");
  const snapshotBefore = (await pool.query('SELECT * FROM writer_uploads ORDER BY id')).rows;
  const preview = await previewWriterCleanup(100);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM writer_cleanup_health')).rows[0].n, 0);
  assert.deepEqual((await pool.query('SELECT * FROM writer_uploads ORDER BY id')).rows, snapshotBefore);
  assert.deepEqual(new Set(preview.map(row => row.id)), new Set([observe, eligible]));
  assert.equal(preview.find(row => row.id === observe).action, 'observe');
  assert.equal(deleted.length, 0);
  await assert.rejects(previewWriterCleanup(101));
  await assert.rejects(applyWriterCleanup(0, remove));
  await expectStatus(setMediaReservation(foreign, eligible, eligible, false), 404);
  const outcomes = await applyWriterCleanup(100, remove);
  assert.equal(outcomes.find(row => row.id === observe).outcome, 'observed');
  assert.equal(outcomes.find(row => row.id === eligible).outcome, 'deleted');
  assert.deepEqual(new Set(deleted), new Set([`${eligible}/source`, `${eligible}/image`]));
  for (const id of [legacy, offline, draft, published, missingRef, legacyBody, justReleased, observe, pending, recent]) assert.ok(await has(id));
  assert.ok(!(await previewWriterCleanup(100)).some(row => row.id === observe), 'Waiting media cannot starve later batches');
  console.log('PASS read-only preview, bounded batches, indefinite legacy/offline protection, draft/published/raw-document references, grace period and private ownership');

  // Reservation is a row-lock barrier, not a timing-dependent preview promise.
  const racing = await image();
  const lock = await pool.connect();
  await lock.query('BEGIN');
  await lock.query('SELECT id FROM writer_uploads WHERE id=$1 FOR UPDATE', [racing]);
  const apply = applyWriterCleanup(100, remove);
  await lock.query('UPDATE writer_uploads SET released_at=NULL,orphaned_at=NULL WHERE id=$1', [racing]);
  await lock.query('COMMIT'); lock.release();
  await apply;
  assert.ok(await has(racing));
  assert.ok(!deleted.some(path => path.startsWith(racing)));
  const saved = await image(), savedBook = randomUUID();
  await pool.query('INSERT INTO authored_books(id) VALUES($1)', [savedBook]);
  // Seed the already-attached reference directly: this cleanup test has no
  // object-store file for its synthetic id and does not test upload validation.
  await pool.query("INSERT INTO writer_media_refs(media_id,book_id,version) VALUES($1,$2,'draft')", [saved, savedBook]);
  await pool.query('UPDATE writer_uploads SET orphaned_at=NULL WHERE id=$1', [saved]);
  await applyWriterCleanup(100, remove);
  assert.ok(await has(saved));
  assert.equal((await pool.query('SELECT orphaned_at FROM writer_uploads WHERE id=$1', [saved])).rows[0].orphaned_at, null);

  const failed = await image();
  let attempted = 0;
  const firstTry = await applyWriterCleanup(100, async path => {
    attempted++; if (path.endsWith('/image')) throw new Error('storage_unavailable');
  });
  assert.equal(firstTry.find(row => row.id === failed).outcome, 'retry_required');
  assert.equal(attempted, 2);
  assert.ok((await pool.query('SELECT deleting_at FROM writer_uploads WHERE id=$1', [failed])).rows[0].deleting_at);
  await expectStatus(setMediaReservation(owner, failed, randomUUID(), true), 410);
  await expectStatus(transaction(db => syncMediaRefs(db, savedBook, owner, 'draft', document(failed))), 403);
  for (let i = 0; i < 2; i++) await applyWriterCleanup(100, async () => {
    throw new Error('PRIVATE_TRANSCRIPT owner-private https://private.example/signed?token=private');
  });
  let health = await getWriterCleanupHealth();
  assert.equal(health.consecutiveStorageFailureRuns, 3);
  assert.ok(health.warnings.includes('persistent_storage_failure'));
  assert.equal(health.counts.retry_required, 1);
  assert.equal(health.counts.storage_retry_required, 1);
  assert.equal(health.counts.deleted, 0);
  const lastSuccess = health.lastSuccessAt;
  const runCLI = async args => {
    try {
      const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', 'tools/writer-cleanup.ts', ...args], {
        cwd: process.cwd(), env: { ...process.env, PGOPTIONS: `-c search_path=${schema}` },
      });
      return { ...result, code: 0 };
    } catch (error) {
      if (typeof error.code !== 'number') throw error;
      return { stdout: error.stdout, stderr: error.stderr, code: error.code };
    }
  };
  const cliStatus = await runCLI(['--status']);
  assert.equal(cliStatus.code, 2);
  assert.ok(JSON.parse(cliStatus.stdout).health.warnings.includes('persistent_storage_failure'));
  for (const value of [failed, owner, 'PRIVATE_TRANSCRIPT', 'owner-private', 'private.example']) {
    assert.ok(!`${cliStatus.stdout}${cliStatus.stderr}`.includes(value));
  }
  // A preview must not reset the last applied result, success time or retry streak.
  const cliPreview = await runCLI(['--limit=100']);
  assert.equal(cliPreview.code, 2);
  assert.deepEqual(await getWriterCleanupHealth(), health);
  assert.equal(JSON.parse(cliPreview.stdout).preview.delete, 1);
  for (const args of [['--status', '--apply'], ['--limit=101'], ['--apply', '--limit=0'], ['--unknown']]) {
    assert.equal((await runCLI(args)).code, 1);
    assert.deepEqual(await getWriterCleanupHealth(), health);
  }
  // Concurrent apply must not overwrite the active run's status.
  await monitorWriterCleanup(async () => {
    await assert.rejects(applyWriterCleanup(100, remove));
    assert.equal((await getWriterCleanupHealth()).outcome, 'running');
  });
  await applyWriterCleanup(100, remove);
  health = await getWriterCleanupHealth();
  assert.equal(health.outcome, 'succeeded');
  assert.equal(health.counts.deleted, 1);
  assert.equal(health.consecutiveStorageFailureRuns, 0);
  assert.deepEqual(health.warnings, []);
  assert.ok(health.lastSuccessAt >= lastSuccess);
  await pool.query("UPDATE writer_cleanup_health SET last_success_at=now()-interval '49 hours'");
  assert.ok((await getWriterCleanupHealth()).warnings.includes('cleanup_overdue'));
  assert.equal((await runCLI(['--status'])).code, 2);
  console.log('PASS durable aggregate health, repeated storage alerts, read-only status/preview, overdue warnings, concurrency and recovery');
  assert.equal(await has(failed), false);
  // Active holds can be released independently, with a fresh orphan observation.
  await setMediaReservation(owner, offline, device, false);
  assert.equal((await pool.query('SELECT orphaned_at FROM writer_uploads WHERE id=$1', [offline])).rows[0].orphaned_at, null);
  console.log('PASS reservation/save lock barriers, durable deletion claims, partial storage failure retry and independent offline-device release');

  const audio = Buffer.from('no decoding or paid provider call may happen');
  const hash = createHash('sha256').update(audio).digest('hex');
  const voice = randomUUID(), uncertain = randomUUID(), fresh = randomUUID(), lateCompletion = randomUUID();
  await pool.query(`INSERT INTO writer_voice_requests(id,owner_id,audio_hash,status,text,seconds,created_at,result_expires_at)
    VALUES($1,$2,$3,'completed','eski özel metin',30,now()-interval '8 days',NULL),
    ($4,$2,$3,'uncertain',NULL,30,now()-interval '90 days',NULL),
    ($5,$2,$3,'completed','yeni özel metin',30,now(),now()+interval '7 days'),
    ($6,$2,$3,'completed','geç tamamlanan',30,now()-interval '8 days',now()+interval '6 days')`,
  [voice, owner, hash, uncertain, fresh, lateCompletion]);
  await expectStatus(transcribeVoice(foreign, voice, audio), 404);
  await expectStatus(transcribeVoice(owner, voice, audio), 410);
  assert.equal(await transcribeVoice(owner, fresh, audio), 'yeni özel metin');
  assert.equal(await transcribeVoice(owner, lateCompletion, audio), 'geç tamamlanan');
  const voicePreview = await previewWriterCleanup(100);
  assert.ok(voicePreview.some(row => row.id === voice && row.action === 'expire'));
  assert.equal((await pool.query('SELECT text FROM writer_voice_requests WHERE id=$1', [voice])).rows[0].text, 'eski özel metin');
  await applyWriterCleanup(100, remove);
  const trace = (await pool.query('SELECT * FROM writer_voice_requests WHERE id=$1', [voice])).rows[0];
  health = await getWriterCleanupHealth();
  assert.equal(health.counts.expired, 1);
  assert.equal(trace.text, null); assert.equal(trace.audio_hash, null); assert.equal(trace.seconds, 0);
  assert.equal(trace.status, 'expired'); assert.equal(trace.owner_id, owner);
  await expectStatus(transcribeVoice(owner, voice, audio), 410);
  await expectStatus(transcribeVoice(owner, voice, Buffer.from('different audio')), 410);
  await expectStatus(transcribeVoice(foreign, voice, audio), 404);
  await expectStatus(transcribeVoice(owner, uncertain, audio), 409);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM writer_voice_usage')).rows[0].n, 0);
  assert.ok(!(await previewWriterCleanup(100)).some(row => row.id === voice));
  console.log('PASS voice TTL before/after physical erasure, minimal permanent tombstones, cross-owner privacy and zero paid retries/usage');

  // Each apply handles at most the shared limit, not N per media/voice type.
  await image(); await image(); await image();
  assert.equal((await applyWriterCleanup(2, remove)).length, 2);
  console.log('PASS shared maximum batch size');
  await applyWriterCleanup(100, remove);
  // Raw DB errors must not reach CLI output or the aggregate telemetry row.
  await pool.query(`CREATE FUNCTION reject_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'PRIVATE_TRANSCRIPT owner-private https://private.example/signed?token=private'; END $$;
    CREATE TRIGGER reject_cleanup BEFORE UPDATE ON writer_voice_requests
    FOR EACH ROW EXECUTE FUNCTION reject_cleanup();`);
  await pool.query(`INSERT INTO writer_voice_requests(id,owner_id,status,text,seconds,created_at)
    VALUES($1,$2,'completed','PRIVATE_TRANSCRIPT',1,now()-interval '8 days')`, [randomUUID(), owner]);
  const dbFailure = await runCLI(['--apply']);
  assert.equal(dbFailure.code, 1);
  for (const value of ['PRIVATE_TRANSCRIPT', 'owner-private', 'private.example', owner]) {
    assert.ok(!`${dbFailure.stdout}${dbFailure.stderr}`.includes(value));
    assert.ok(!JSON.stringify((await pool.query('SELECT * FROM writer_cleanup_health')).rows).includes(value));
  }
  assert.ok((await getWriterCleanupHealth()).warnings.includes('last_run_failed'));
  await pool.query('DROP TRIGGER reject_cleanup ON writer_voice_requests; DROP FUNCTION reject_cleanup()');
  await applyWriterCleanup(100, remove);
  assert.equal((await runCLI(['--status'])).code, 0);
  await pool.query("UPDATE writer_cleanup_health SET outcome='running',started_at=now()-interval '2 hours'");
  assert.ok((await getWriterCleanupHealth()).warnings.includes('run_incomplete'));
  await applyWriterCleanup(100, remove);
  console.log('PASS private DB error suppression, persisted failure status, incomplete-run alert and healthy CLI status');
  if (storageTestEnabled) {
    const real = await image();
    try {
      for (const suffix of ['source', 'image']) await safeStorage(() => writerObject(`${real}/${suffix}`).save(
        Buffer.from('retention test fixture'), { resumable: false, contentType: 'application/octet-stream' }), 'upload');
      const result = await applyWriterCleanup(100);
      assert.equal(result.find(row => row.id === real).outcome, 'deleted');
      for (const suffix of ['source', 'image']) assert.equal((await safeStorage(() => writerObject(`${real}/${suffix}`).exists(), 'availability check'))[0], false);
      assert.equal(await has(real), false);
      console.log('PASS real App Storage exact-key deletion of isolated test objects');
    } finally {
      for (const suffix of ['source', 'image']) await safeStorage(() => writerObject(`${real}/${suffix}`).delete({ ignoreNotFound: true }), 'cleanup').catch(() => {});
    }
    await copiedBookMediaRetention();
  }
} finally {
  if (testApiServer) {
    testApiServer.closeAllConnections();
    await new Promise(resolve => testApiServer.close(resolve));
  }
  for (const key of storageKeys) await safeStorage(() => writerObject(key).delete({ ignoreNotFound: true }), 'cleanup').catch(() => {});
  await pool.query(`DROP SCHEMA ${schema} CASCADE`);
  await pool.end();
}
