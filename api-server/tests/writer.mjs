import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { accounts as clerkClient } from './helpers/accounts.mjs';
import sharp from 'sharp';
import { writerObject } from '../src/lib/bulletin-storage.ts';
import { activePremiumMembership, writerShareRewardPremiumSql } from '../src/lib/premium-features.ts';
import { authoredBook } from '../src/lib/writer-service.ts';
import { plain, cleanHtml, legacyDocument } from '../src/lib/writer-document.ts';

const requireDb = createRequire(new URL('../../db/package.json', import.meta.url));
const { Pool } = requireDb('pg'), pool = new Pool(), actors = [], images = [];
async function actor(label) {
  const user = await clerkClient.users.createUser({ emailAddress: [`writer-check-${randomUUID()}@example.com`], firstName: label, skipPasswordRequirement: true });
  const value = { id: user.id, session: null }; actors.push(value);
  value.session = (await clerkClient.sessions.createSession({ userId: value.id })).id;
  return value;
}
async function token(who) { return (await clerkClient.sessions.getToken(who.session)).jwt; }
async function api(who, path, method = 'GET', body, expected = 200, headers = {}) {
  if (who) headers = { Authorization: `Bearer ${await token(who)}`, 'X-Afilli-Actor': who.id, ...headers };
  const response = await fetch('http://localhost:80/api' + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const value = response.status === 204 ? null : await response.json();
  assert.equal(response.status, expected, `${method} ${path}: ${value?.error ?? response.status}`);
  return value;
}
const chapter = (html = '<p>İlk bölüm, gerçek bir yazı.</p>') => ({ id: randomUUID(), title: 'Birinci bölüm', html, status: 'draft' });
const doc = () => ({ title: 'Kalıcı Kitap', description: 'Deneme açıklaması', genres: ['Roman'], ageRating: 'all', language: 'Türkçe', completion: 'ongoing', cover: null, chapters: [chapter()] });
const save = (who, id, document, expectedRevision, saveId = randomUUID(), expected = 200, sourcePlatform) =>
  api(who, `/writer-books/${id}`, 'PUT', {
    document, expectedRevision, saveId, localId: 'check-' + id, ...(sourcePlatform ? { sourcePlatform } : {}),
  }, expected);
async function publish(who, book, action = 'publish', chapterId, expected = 200) {
  return api(who, `/writer-books/${book.id}/publication`, 'POST', {
    expectedRevision: book.revision, action, ...(chapterId ? { chapterId } : {}),
  }, expected);
}
async function upload(who, bytes) {
  const image = await api(who, '/writer-uploads', 'POST', { contentType: 'image/png', size: bytes.length }); images.push(image.id);
  assert.equal((await fetch(image.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: bytes })).status, 200);
  await api(who, `/writer-uploads/${image.id}/complete`, 'POST', {});
  return image;
}
async function verify() {
try {
  const [a, b] = await Promise.all([actor('Yazar Kontrol'), actor('Okur Kontrol')]);
  await Promise.all(actors.map(who => api(who, '/my-profile')));
  if (!process.argv.includes('--tools-only')) {
  await api(b, `/profiles/${a.id}/follow`, 'PUT', { following: true });
  await api(null, '/writer-books', 'GET', undefined, 401);
  const id = randomUUID(), document = doc();
  await api(b, `/writer-books/${id}`, 'PUT', { document, expectedRevision: 0, saveId: randomUUID() }, 401, { 'X-Afilli-Actor': a.id });
  const empty = { ...document, title: '', description: '', chapters: [{ ...chapter(''), title: 'Bölüm 1' }] };
  await save(a, id, empty, 0, randomUUID(), 422);
  assert.equal((await pool.query('SELECT id FROM authored_books WHERE id=$1', [id])).rowCount, 0,
    'an empty first save must not create a server-side book row');
    const expectedOrigin = process.argv.includes('--soft-delete-only') ? 'web' : 'app';
    let book = await save(a, id, document, 0, randomUUID(), 200, expectedOrigin);
  assert.equal(book.revision, 1); assert.equal(book.publication, 'draft');
    assert.equal(book.sourcePlatform, expectedOrigin);
  assert.equal((await api(a, '/writer-books')).find(row => row.id === id).chapterCount, 1);
    assert.equal((await api(a, '/writer-books')).find(row => row.id === id).sourcePlatform, expectedOrigin);
   const webSourceId = randomUUID();
   const webSourceBook = await save(a, webSourceId, doc(), 0, randomUUID(), 200, 'web');
   assert.equal(webSourceBook.sourcePlatform, 'web', 'new web client records source platform explicitly');
   const updatedWebSource = await save(a, webSourceId, { ...webSourceBook.document, description: 'platform cannot be guessed later' },
     webSourceBook.revision, randomUUID(), 200, 'app');
   assert.equal(updatedWebSource.sourcePlatform, 'web', 'editing an existing book does not overwrite its original source');
  await api(null, `/authored-books/${id}`, 'GET', undefined, 404);
  await api(b, `/writer-books/${id}`, 'GET', undefined, 404);
  await api(b, `/writer-books/${id}`, 'DELETE', { expectedRevision: 1 }, 404);
  if (process.argv.includes('--stale-delete-only')) {
    const before = await api(a, `/writer-books/${id}`);
    await api(a, `/writer-books/${id}`, 'DELETE', { expectedRevision: before.revision - 1 }, 409);
    const after = await api(a, `/writer-books/${id}`);
    assert.equal(after.revision, before.revision);
    assert.deepEqual(after.document, before.document);
    const persisted = await pool.query(
      'SELECT writer_revision,writer_data FROM authored_books WHERE id=$1 AND author_id=$2',
      [id, a.id],
    );
    assert.equal(persisted.rowCount, 1, 'a stale delete must leave the authored book in the database');
    assert.equal(persisted.rows[0].writer_revision, before.revision);
    assert.deepEqual(persisted.rows[0].writer_data, before.document);
    const tombstone = await pool.query('SELECT 1 FROM writer_book_deletions WHERE book_id=$1', [id]);
    assert.equal(tombstone.rowCount, 0, 'a rejected stale delete must not create a deletion tombstone');
    await api(a, `/writer-books/${id}`, 'DELETE', { expectedRevision: before.revision }, 204);
    await save(a, id, document, 0, randomUUID(), 410);
     const archived = await api(a, '/writer-books/deleted');
     assert.ok(archived.some(item => item.id === id));
     const restored = await api(a, `/writer-books/${id}/restore`, 'POST');
     assert.deepEqual(restored.document, before.document);
     assert.equal((await api(a, `/writer-books/${id}`)).revision, before.revision + 2);
     console.log('PASS stale delete preserves content; delete tombstone recovers the original book');
    return;
  }
  await publish(a, book, 'publish', undefined, 400);
  await api(a, '/bulletins', 'POST', { clientId: randomUUID(), body: '', photoIds: [], bookId: id }, 400);
  await save(a, id, { ...document, chapters: [chapter('<p>' + 'x'.repeat(50_001) + '</p>')] }, 1, randomUUID(), 400);
  const limit = await save(a, id, { ...document, chapters: [chapter('<p>' + 'x'.repeat(50_000) + '</p>')] }, 1);
  book = await save(a, id, document, limit.revision);
  const key = randomUUID(), payload = { ...document, description: 'Cihaz A' };
  book = await save(a, id, payload, book.revision, key);
  const repeated = await save(a, id, payload, book.revision - 1, key);
  assert.equal(repeated.revision, book.revision);
  await save(a, id, { ...payload, description: 'Çakışan içerik' }, book.revision - 1, key, 409);
  await save(a, id, { ...payload, description: 'Cihaz B eski sürüm' }, book.revision - 1, randomUUID(), 409);
  assert.equal((await api(a, `/writer-books/${id}`)).document.description, 'Cihaz A');
   console.log('PASS private drafts, exact chapter limit, owner/actor gates, durable revision CAS and idempotent saves');

   const directBook = await save(a, randomUUID(), { ...doc(), cover: 'preset:forest' }, 0);
   await api(b, `/writer-books/${directBook.id}/publication`, 'POST', {
     expectedRevision: directBook.revision, action: 'publish',
   }, 404);
   const directRelease = await api(a, `/writer-books/${directBook.id}/publication`, 'POST', {
     expectedRevision: directBook.revision, action: 'publish',
   });
   assert.equal(directRelease.publication, 'published', 'a valid book publishes without requesting administrator approval');
   assert.ok(directRelease.publishedAt);
   assert.ok((await api(null, '/published-books')).some(item => item.id === directBook.id));
   assert.equal((await api(null, `/authored-books/${directBook.id}`)).chapters.length, 1);

   const chapterFirstDoc = { ...doc(), cover: 'preset:forest' };
   const chapterFirstId = chapterFirstDoc.chapters[0].id;
   const chapterFirstBook = await save(a, randomUUID(), chapterFirstDoc, 0);
   await api(b, `/writer-books/${chapterFirstBook.id}/publication`, 'POST', {
     expectedRevision: chapterFirstBook.revision, action: 'publishChapter', chapterId: chapterFirstId,
   }, 404);
   const chapterFirstRelease = await api(a, `/writer-books/${chapterFirstBook.id}/publication`, 'POST', {
     expectedRevision: chapterFirstBook.revision, action: 'publishChapter', chapterId: chapterFirstId,
   });
   assert.equal(chapterFirstRelease.publication, 'published', 'publishing the first chapter also opens the book to readers');
   assert.equal(chapterFirstRelease.firstPublication, true);
   assert.ok(chapterFirstRelease.publishedAt);
   assert.ok((await api(null, '/published-books')).some(item => item.id === chapterFirstBook.id));
   const chapterFirstReader = await api(null, `/authored-books/${chapterFirstBook.id}`);
   assert.deepEqual(chapterFirstReader.chapters.map(item => item.id), [chapterFirstId]);
   assert.equal(chapterFirstReader.chapters[0].status, 'published');

   const reviewAdmin = await actor('Kitap İnceleme Yöneticisi');
   await api(reviewAdmin, '/my-profile');
   await pool.query("UPDATE afilli_auth_accounts SET role='admin' WHERE user_id=$1", [reviewAdmin.id]);
   const reviewBook = await save(a, randomUUID(), { ...doc(), cover: 'preset:forest' }, 0);
   const review = await api(a, `/writer-books/${reviewBook.id}/review`, 'POST', { copyrightAccepted: true });
   assert.equal(review.status, 'pending');
   assert.equal(review.revision, reviewBook.revision);
   await api(b, '/admin/writer-book-reviews?status=pending', 'GET', undefined, 403);
   const queued = await api(reviewAdmin, '/admin/writer-book-reviews?status=pending');
   assert.ok(queued.items.some(item => item.id === review.id), 'authorized administrator sees the submitted revision');
   await api(reviewAdmin, `/admin/writer-book-reviews/${review.id}/decision`, 'POST', { decision: 'reject' }, 400);
    const pendingReviewRelease = await api(a, `/writer-books/${reviewBook.id}/publication`, 'POST', {
      expectedRevision: reviewBook.revision, action: 'publish',
    });
    assert.equal(pendingReviewRelease.publication, 'published', 'a pending optional review does not block publication');
   const approved = await api(reviewAdmin, `/admin/writer-book-reviews/${review.id}/decision`, 'POST', { decision: 'approve' });
   assert.equal(approved.status, 'approved');
    console.log('PASS optional administrator review, direct book/chapter publication, ownership checks and publication timestamps');
    const supporter = await actor('Web IBAN Destekçisi');
    const storeMember = await actor('Mağaza Üyesi');
    const previousWinner = await actor('Geçen Ay Paylaşımcısı');
    await Promise.all([supporter, storeMember, previousWinner].map(who => api(who, '/my-profile')));
    const publicChapter = chapter('<p>Herkese açık bölüm.</p>');
    publicChapter.status = 'published';
    const supporterChapter = chapter('<p>Yalnızca doğrulanmış Web IBAN üyelerine açık bölüm.</p>');
    supporterChapter.status = 'supporter';
    const supporterDoc = { ...doc(), cover: 'preset:forest', supporterMode: true, chapters: [publicChapter, supporterChapter] };
    let supporterBook = await save(a, randomUUID(), supporterDoc, 0);
    supporterBook = await publish(a, supporterBook);
    const supportRead = async (who) => api(who, `/authored-books/${supporterBook.id}`);
    const authorView = await supportRead(a);
    const publicView = await supportRead(null);
    const nonMemberView = await supportRead(supporter);
    assert.ok(authorView.chapters.some(item => item.id === supporterChapter.id), 'the author can read their own supporter chapter');
    assert.ok(!publicView.chapters.some(item => item.id === supporterChapter.id), 'public readers cannot read supporter chapters');
    assert.ok(!nonMemberView.chapters.some(item => item.id === supporterChapter.id), 'regular accounts cannot read supporter chapters');

    const addMembership = async (who, storeOrigin = false) => {
      const applicationId = randomUUID();
      await pool.query('DELETE FROM premium_memberships WHERE user_id=$1', [who.id]);
      await pool.query(`INSERT INTO premium_applications(id,user_id,plan_name,status,created_at)
        VALUES($1,$2,'Test membership','active',clock_timestamp())`, [applicationId, who.id]);
      await pool.query(`INSERT INTO premium_memberships(user_id,application_id,source,status,expires_at,verified_at,
          product_id,product_identifier,store_transaction_id,store_original_transaction_id)
        VALUES($1,$2,'paid','active',clock_timestamp()+interval '10 days',clock_timestamp(),$3,$4,$5,$6)`,
      [who.id, applicationId, storeOrigin ? 'store-product' : null, storeOrigin ? 'store-product-id' : null,
        storeOrigin ? `store-tx-${who.id}` : null, storeOrigin ? `store-original-${who.id}` : null]);
    };
    await addMembership(supporter);
    await addMembership(storeMember, true);
    const verifiedWebView = await supportRead(supporter);
    const storeView = await supportRead(storeMember);
    assert.ok(verifiedWebView.chapters.some(item => item.id === supporterChapter.id), 'verified Web IBAN Premium membership unlocks supporter chapters');
    assert.ok(!storeView.chapters.some(item => item.id === supporterChapter.id), 'store-origin Premium does not unlock Web IBAN supporter chapters');

    const shareIds = [randomUUID(), randomUUID()];
    const firstShare = await api(a, `/writer-books/${supporterBook.id}/share-intents`, 'POST',
      { intentId: shareIds[0], platform: 'instagram', chapterId: null });
    assert.equal(firstShare.shareCount, 1);
    assert.equal(firstShare.rank, 1);
    assert.equal(firstShare.countsAsShareIntent, true);
    const replayedShare = await api(a, `/writer-books/${supporterBook.id}/share-intents`, 'POST',
      { intentId: shareIds[0], platform: 'instagram', chapterId: null });
    assert.equal(replayedShare.shareCount, 1, 'retrying the same intent must not double-count it');
    await api(a, `/writer-books/${supporterBook.id}/share-intents`, 'POST',
      { intentId: shareIds[0], platform: 'tiktok', chapterId: null }, 409);
    await api(a, `/writer-books/${supporterBook.id}/share-intents`, 'POST',
      { intentId: randomUUID(), platform: 'telegram', chapterId: null }, 400);
    await api(a, `/writer-books/${supporterBook.id}/share-intents`, 'POST',
      { intentId: shareIds[1], platform: 'tiktok', chapterId: null });
    const currentRanking = await api(a, '/writer-share-ranking');
    assert.equal(currentRanking.ownRank, 1);
    assert.equal(currentRanking.ownShareCount, 2);
    assert.equal(currentRanking.rewardDurationDays, 7);
    assert.equal(new Date(currentRanking.monthStart).getUTCDate(), 1);

    const priorMonth = (await pool.query(`SELECT (date_trunc('month',clock_timestamp() AT TIME ZONE 'UTC')::date-interval '1 month')::date AS month_start`)).rows[0].month_start;
    for (const [who, count] of [[a, 4], [supporter, 3], [storeMember, 2], [previousWinner, 1]]) {
      for (let index = 0; index < count; index++) {
        await pool.query(`INSERT INTO writer_share_intents(user_id,book_id,chapter_id,intent_id,platform,month_start,created_at)
          VALUES($1,$2,NULL,$3,'instagram',$4,$5)`,
        [who.id, supporterBook.id, randomUUID(), priorMonth, new Date(Date.now() + index)]);
      }
    }
    const priorRanking = await api(a, '/writer-share-ranking');
    assert.deepEqual(priorRanking.rewardWinners.map(item => item.authorId), [a.id, supporter.id, storeMember.id]);
    assert.equal(priorRanking.rewardDurationDays, 7);

    const rewardSchema = `writer_reward_clock_${randomUUID().replaceAll('-', '')}`;
    const quotedRewardSchema = `"${rewardSchema}"`;
    const rewardDb = await pool.connect();
    try {
      await rewardDb.query(`CREATE SCHEMA ${quotedRewardSchema}`);
      await rewardDb.query(`CREATE TABLE ${quotedRewardSchema}.writer_reward_test_clock (
        singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
        instant timestamptz NOT NULL
      )`);
      await rewardDb.query(`INSERT INTO ${quotedRewardSchema}.writer_reward_test_clock(singleton,instant)
        VALUES(true,'2026-08-01T00:00:00.000Z')`);
      await rewardDb.query(`CREATE FUNCTION ${quotedRewardSchema}.clock_timestamp() RETURNS timestamptz
        LANGUAGE sql STABLE AS $$
          SELECT instant FROM ${quotedRewardSchema}.writer_reward_test_clock WHERE singleton
        $$`);
      await rewardDb.query(`CREATE TABLE ${quotedRewardSchema}.writer_share_intents (
        user_id text NOT NULL, month_start date NOT NULL, created_at timestamptz NOT NULL
      )`);
      await rewardDb.query(`SET search_path TO ${quotedRewardSchema},pg_catalog,public`);

      const rewardMonthStart = '2026-07-01';
      for (const [who, count] of [[a, 4], [supporter, 3], [storeMember, 2], [previousWinner, 1]]) {
        for (let index = 0; index < count; index++) {
          await rewardDb.query(`INSERT INTO writer_share_intents(user_id,month_start,created_at)
            VALUES($1,$2,$3)`,
          [who.id, rewardMonthStart, new Date(Date.UTC(2026, 6, 1, 0, 0, index))]);
        }
      }

      const rewardActive = async who => (await rewardDb.query(
        `SELECT ${writerShareRewardPremiumSql('$1')} AS active`, [who.id],
      )).rows[0].active;
      assert.equal(await rewardActive(a), true, 'the previous month’s first-place winner receives Premium at the UTC window start');
      assert.equal(await activePremiumMembership(a.id, rewardDb), true,
        'share-reward Premium counts as active Premium during the reward window');
      assert.equal(await rewardActive(supporter), true, 'the previous month’s second-place winner receives Premium');
      assert.equal(await rewardActive(storeMember), true, 'the previous month’s third-place winner receives Premium');
      assert.equal(await rewardActive(previousWinner), false, 'the previous month’s fourth-place author receives no reward');

      const rewardedReader = await authoredBook(supporterBook.id, storeMember.id, rewardDb);
      assert.ok(!rewardedReader.chapters.some(item => item.id === supporterChapter.id),
        'share-reward Premium does not grant access to supporter chapters');

      await rewardDb.query(`UPDATE writer_reward_test_clock SET instant='2026-08-07T23:59:59.999Z' WHERE singleton`);
      assert.equal(await rewardActive(a), true, 'the reward remains active through the final millisecond of day seven');
      await rewardDb.query(`UPDATE writer_reward_test_clock SET instant='2026-08-08T00:00:00.000Z' WHERE singleton`);
      for (const who of [a, supporter, storeMember, previousWinner]) {
        assert.equal(await rewardActive(who), false, 'the reward expires exactly at the seven-day UTC boundary');
      }
      assert.equal(await activePremiumMembership(a.id, rewardDb), false,
        'share-reward Premium no longer counts as active at the exact expiry instant');

    } finally {
      await rewardDb.query('RESET search_path').catch(() => {});
      await pool.query(`DROP SCHEMA IF EXISTS ${quotedRewardSchema} CASCADE`);
      rewardDb.release();
    }
    console.log('PASS Web IBAN supporter access, excluded store memberships, idempotent share intents and monthly top-three rewards');
    console.log('PASS deterministic seven-day UTC Premium reward window and supporter-chapter access boundary');
   console.log('PASS optional review queue, publication without approval and revision-bound review decisions');

  const deltaId = randomUUID(), deltaDoc = { ...doc(), cover: 'preset:forest',
    chapters: Array.from({ length: 100 }, (_, i) => ({ ...chapter('<p>' + 'x'.repeat(40_000) + '</p>'), title: `Bölüm ${i}` })) };
  let deltaBook = await save(a, deltaId, deltaDoc, 0);
  deltaBook = await publish(a, deltaBook);
  const releasedRevision = deltaBook.revision;
  const deltaInput = { expectedRevision: deltaBook.revision, saveId: randomUUID(),
    upserts: [{ ...deltaBook.document.chapters[50], html: '<p>Yalnızca değişen metin<script>bad()</script></p>' }], deletedChapterIds: [] };
  const patch = (who, input, expected = 200, headers = {}) => api(who, `/writer-books/${deltaId}`, 'PATCH', input, expected, headers);
  await patch(null, deltaInput, 401);
  await patch(b, deltaInput, 404);
  await patch(b, deltaInput, 401, { 'X-Afilli-Actor': a.id });
  const receipt = await patch(a, deltaInput);
  assert.equal(receipt.revision, releasedRevision + 1);
  assert.equal(receipt.saveId, deltaInput.saveId); assert.equal(receipt.document, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(receipt)) < 250);
  assert.deepEqual(await patch(a, deltaInput), receipt); // Response lost after commit.
  await patch(a, { ...deltaInput, upserts: [] }, 409);
  await patch(a, { ...deltaInput, saveId: randomUUID() }, 409);
  await save(a, deltaId, deltaDoc, releasedRevision, randomUUID(), 409); // Old full client cannot overwrite newer delta.
  const raced = await Promise.all([0, 1].map(() => patch(a, { ...deltaInput, expectedRevision: receipt.revision, saveId: randomUUID() })
    .then(value => ({ ok: true, value })).catch(error => ({ ok: false, error }))));
  assert.equal(raced.filter(r => r.ok).length, 1);
  assert.equal(raced.find(r => !r.ok).error.actual, 409);
  const privateDelta = await api(a, `/writer-books/${deltaId}`);
  assert.equal(privateDelta.revision, receipt.revision + 1);
  assert.equal(privateDelta.document.chapters[49].html, deltaDoc.chapters[49].html);
  assert.ok(!privateDelta.document.chapters[50].html.includes('bad'));
  assert.equal((await api(null, `/authored-books/${deltaId}`)).chapters[50].html, deltaDoc.chapters[50].html);
  let revisionDelta = privateDelta.revision;
  const modify = async (fields, expected = 200) => {
    const result = await patch(a, { expectedRevision: revisionDelta, saveId: randomUUID(), upserts: [], deletedChapterIds: [], ...fields }, expected);
    if (expected === 200) revisionDelta = result.revision;
    else assert.equal((await api(a, `/writer-books/${deltaId}`)).revision, revisionDelta);
    return result;
  };
  const ids = deltaDoc.chapters.map(c => c.id);
  await modify({ upserts: [deltaDoc.chapters[0], deltaDoc.chapters[0]] }, 400);
  await modify({ deletedChapterIds: [ids[0]] }, 400);
  await modify({ deletedChapterIds: [randomUUID()], chapterOrder: ids }, 400);
  await modify({ deletedChapterIds: [ids[0]], upserts: [deltaDoc.chapters[0]], chapterOrder: ids }, 400);
  await modify({ chapterOrder: [ids[0], ...ids.slice(0, -1)] }, 400);
  await modify({ chapterOrder: ids.slice(1) }, 400);
  await modify({ upserts: [{ ...deltaDoc.chapters[0], html: '<p>' + 'x'.repeat(50_001) + '</p>' }] }, 400);
  await modify({ upserts: [{ ...deltaDoc.chapters[0], html: `<p><img src="/api/writer-media/${randomUUID()}"></p>` }] }, 403);
  const extra = chapter();
  await modify({ upserts: [extra] }, 400);
  await modify({ deletedChapterIds: [ids[0]], upserts: [extra], chapterOrder: [extra.id, ...ids.slice(1).reverse()] });
  let ordered = await api(a, `/writer-books/${deltaId}`);
  assert.deepEqual(ordered.document.chapters.map(c => c.id), [extra.id, ...ids.slice(1).reverse()]);
  const { chapters: _chapters, ...meta } = ordered.document;
  await modify({ metadata: { ...meta, description: '', title: 'Yeni özel ad', cover: null } });
  ordered = await api(a, `/writer-books/${deltaId}`);
  assert.equal(ordered.document.cover, null); assert.equal(ordered.document.description, '');
  assert.equal((await api(null, `/authored-books/${deltaId}`)).title, deltaDoc.title);
  // The old full-save route remains usable after deltas, with the current revision.
  const fullAgain = await save(a, deltaId, ordered.document, revisionDelta);
  await patch(a, { ...deltaInput, expectedRevision: revisionDelta, saveId: randomUUID() }, 409);
  await api(a, `/writer-books/${deltaId}`, 'DELETE', { expectedRevision: fullAgain.revision }, 204);
  await patch(a, deltaInput, 410);
  await patch(b, deltaInput, 404);
  await save(a, deltaId, deltaDoc, 0, randomUUID(), 410);
  console.log('PASS real 100-chapter delta save, compact ack, same-ID replay, concurrent CAS, actor isolation, sanitization, immutable publication, structural validation, full-client compatibility and delete tombstone');
  if (process.argv.includes('--delta-only')) return;

  const photo = await sharp({ create: { width: 64, height: 96, channels: 3, background: '#a47249' } }).png().toBuffer();
  const image = await upload(a, photo), media = `/api/writer-media/${image.id}`;
  assert.equal((await fetch('http://localhost:80' + media)).status, 404);
  const privateImage = await fetch('http://localhost:80' + media, { headers: { Authorization: `Bearer ${await token(a)}` } });
  assert.equal(privateImage.status, 200);
  const sealed = Buffer.from(await privateImage.arrayBuffer());
  assert.equal((await sharp(sealed).metadata()).width, 64);
  await api(b, `/writer-media/${image.id}/access`, 'GET', undefined, 404);
  const reservation = randomUUID(), reservationPath = `/writer-uploads/${image.id}/reservations/${reservation}`;
  await api(null, reservationPath, 'PUT', undefined, 401);
  await api(null, reservationPath, 'DELETE', undefined, 401);
  await api(b, reservationPath, 'PUT', undefined, 404);
  await api(b, reservationPath, 'DELETE', undefined, 404);
  await api(b, reservationPath, 'PUT', undefined, 401, { 'X-Afilli-Actor': a.id });
  await api(a, reservationPath, 'PUT', undefined, 204);
  await api(a, reservationPath, 'PUT', undefined, 204);
  await api(a, reservationPath, 'DELETE', undefined, 204);
  await api(a, reservationPath, 'DELETE', undefined, 204);
  await pool.query('UPDATE writer_uploads SET deleting_at=now() WHERE id=$1', [image.id]);
  await api(a, `/writer-media/${image.id}/access`, 'GET', undefined, 404);
  await api(a, `/writer-uploads/${image.id}/complete`, 'POST', {}, 410);
  await api(b, `/writer-uploads/${image.id}/complete`, 'POST', {}, 404);
  await api(a, reservationPath, 'PUT', undefined, 410);
  await api(a, reservationPath, 'DELETE', undefined, 410);
  assert.equal((await fetch('http://localhost:80' + media, { headers: { Authorization: `Bearer ${await token(a)}` } })).status, 404);
  await pool.query('UPDATE writer_uploads SET deleting_at=NULL WHERE id=$1', [image.id]);
  await save(b, randomUUID(), { ...doc(), cover: media }, 0, randomUUID(), 403);
  book = await save(a, id, { ...payload, cover: media }, book.revision);
  book = await publish(a, book);
  assert.equal(book.publication, 'published');
  assert.equal((await api(null, '/published-books')).find(row => row.id === id).body, '');
  assert.equal((await fetch('http://localhost:80' + media)).status, 200);
  await api(b, `/writer-media/${image.id}/access`, 'GET', undefined, 404);
  // A still-valid source PUT cannot alter the sealed published image.
  await fetch(image.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: await sharp(photo).negate().png().toBuffer() });
  await api(a, `/writer-uploads/${image.id}/complete`, 'POST', {});
  assert.deepEqual(Buffer.from(await (await fetch('http://localhost:80' + media)).arrayBuffer()), sealed);
  const publicBefore = await api(null, `/authored-books/${id}`);
  const privateDoc = { ...book.document, title: 'Henüz duyurulmamış yeni ad', chapters: book.document.chapters.map(ch => ({ ...ch, html: '<p>GİZLİ YENİ METİN</p>' })) };
  book = await save(a, id, privateDoc, book.revision);
  assert.equal((await api(null, `/authored-books/${id}`)).title, publicBefore.title);
  assert.equal((await api(a, `/authored-books/${id}`)).title, publicBefore.title);
  assert.equal((await api(a, `/writer-books/${id}`)).document.title, privateDoc.title);
  console.log('PASS actual image upload/sealing, private media ACL and immutable last-published reader/feed snapshots');

  await api(b, `/authored-books/${id}/like`, 'PUT', { liked: true });
  await api(b, `/authored-books/${id}/like`, 'PUT', { liked: true });
  const commentId = randomUUID(), first = await api(b, `/authored-books/${id}/comments`, 'POST', { clientId: commentId, body: 'Gerçek yorum', chapterId: book.document.chapters[0].id });
  assert.equal((await api(b, `/authored-books/${id}/comments`, 'POST', { clientId: commentId, body: 'Gerçek yorum', chapterId: book.document.chapters[0].id })).id, first.id);
  let read = await api(b, `/authored-books/${id}`);
  assert.equal(read.readCount, 1); assert.equal(read.likeCount, 1); assert.equal(read.commentCount, 1); assert.equal(read.liked, true);
  const post = await api(a, '/bulletins', 'POST', { clientId: randomUUID(), body: '', photoIds: [], bookId: id }, 201);
   if (process.argv.includes('--soft-delete-only')) {
     const beforeDelete = await pool.query('SELECT book_id,body,photo_ids FROM bulletins WHERE id=$1', [post.id]);
      const firstChapter = { ...book.document.chapters[0], title: 'Bölüm 1' };
      const secondChapter = { ...chapter('<p>İkinci bölüm, aynı kitaplığın diğer cihazında da korunmalı.</p>'), title: 'Bölüm 2', image: null };
      book = await save(a, id, { ...book.document, chapters: [firstChapter, secondChapter] }, book.revision);
      const webLibrary = await api(a, '/writer-books');
      assert.equal(webLibrary.find(item => item.id === id)?.chapterCount, 2, 'the web-created test book should expose both saved chapters');
      const androidLibraryBook = await api(a, `/writer-books/${id}`);
      assert.deepEqual(androidLibraryBook.document.chapters, [firstChapter, secondChapter],
        'the Android client API must receive the same ordered chapter contents');
     await api(a, `/writer-books/${id}`, 'DELETE', { expectedRevision: book.revision }, 204);
      assert.equal((await api(a, '/writer-books')).some(item => item.id === id), false,
        'a soft-deleted book must disappear from the active library');
      const trashBook = (await api(a, '/writer-books/deleted')).find(item => item.id === id);
      assert.equal(trashBook?.chapterCount, 2, 'the deleted book remains recoverable with both chapters');
     const archivedState = await pool.query('SELECT book_id,body,photo_ids FROM bulletins WHERE id=$1', [post.id]);
     assert.deepEqual(archivedState.rows[0], beforeDelete.rows[0], 'deleting a book must not mutate its bulletin');
     assert.equal((await pool.query('SELECT count(*)::int AS count FROM authored_books WHERE id=$1', [id])).rows[0].count, 1);
     await api(null, `/authored-books/${id}`, 'GET', undefined, 404);
      await api(a, `/writer-books/${id}/restore`, 'POST');
      const restored = await api(a, `/writer-books/${id}`);
      assert.deepEqual(restored.document, book.document, 'restoration must return both original chapters');
      assert.equal(restored.sourcePlatform, expectedOrigin, 'restoration must preserve the original client origin');
      assert.equal((await api(a, '/writer-books')).find(item => item.id === id)?.chapterCount, 2,
        'the restored manuscript returns to the active library with both chapters');
     assert.equal((await pool.query('SELECT book_id FROM bulletins WHERE id=$1', [post.id])).rows[0].book_id, id);
     assert.equal((await api(null, `/authored-books/${id}`)).id, id);
     console.log('PASS soft deletion keeps bulletin content and book links intact, and restore returns the original manuscript');
     return;
   }
  await api(b, `/bulletins/${post.id}/like`, 'PUT', { liked: true });
  await api(b, `/bulletins/${post.id}/comments`, 'POST', { body: 'Bülten yorumu korunmalı' }, 201);
   const inboxAfterLike = await api(a, '/social-notifications');
    assert.equal(inboxAfterLike.filter(row => row.bookId === id).length, 2);
  const second = chapter('<p>İkinci bölüm, ayrı yayın.</p>'); second.title = 'İkinci bölüm';
  book = await save(a, id, { ...book.document, chapters: [second, ...book.document.chapters] }, book.revision);
  book = await publish(a, book, 'publishChapter', second.id);
  read = await api(null, `/authored-books/${id}`);
  assert.equal(read.title, publicBefore.title);
  assert.deepEqual(read.chapters.map(ch => ch.id), [second.id, document.chapters[0].id]);
  assert.equal(read.chapters[1].html, publicBefore.chapters[0].html);
  assert.equal((await api(a, '/social-notifications')).filter(row => row.bookId === id).length, 2);
  book = await publish(a, book, 'draftChapter', document.chapters[0].id);
  assert.equal((await api(null, `/authored-books/${id}/comments`)).length, 0);
  assert.equal((await api(a, `/authored-books/${id}/comments`)).length, 1);
  book = await publish(a, book, 'unpublish');
  await api(null, `/authored-books/${id}`, 'GET', undefined, 404);
  assert.equal((await fetch('http://localhost:80' + media)).status, 404);
  const feed = await api(null, '/bulletins');
  assert.equal(feed.items.find(row => row.id === post.id).book, null);
  book = await publish(a, book);
  read = await api(b, `/authored-books/${id}`);
   assert.equal(read.likeCount, 1);
   assert.equal(read.commentCount, 0, 'comments on a chapter removed from the public release stay hidden from readers');
  const beforeStaleDelete = await api(a, `/writer-books/${id}`);
  await api(a, `/writer-books/${id}`, 'DELETE', { expectedRevision: book.revision - 1 }, 409);
  const afterStaleDelete = await api(a, `/writer-books/${id}`);
  assert.equal(afterStaleDelete.revision, beforeStaleDelete.revision);
  assert.deepEqual(afterStaleDelete.document, beforeStaleDelete.document);
  const persistedAfterStaleDelete = await pool.query(
    'SELECT writer_revision,writer_data FROM authored_books WHERE id=$1 AND author_id=$2',
    [id, a.id],
  );
  assert.equal(persistedAfterStaleDelete.rowCount, 1, 'a stale delete must leave the authored book in the database');
  assert.equal(persistedAfterStaleDelete.rows[0].writer_revision, beforeStaleDelete.revision);
  assert.deepEqual(persistedAfterStaleDelete.rows[0].writer_data, beforeStaleDelete.document);
  const staleDeleteTombstone = await pool.query('SELECT 1 FROM writer_book_deletions WHERE book_id=$1', [id]);
  assert.equal(staleDeleteTombstone.rowCount, 0, 'a rejected stale delete must not create a deletion tombstone');
  await api(a, `/writer-books/${id}`, 'DELETE', { expectedRevision: book.revision }, 204);
  await save(a, id, document, 0, randomUUID(), 410);
  const deletedPost = (await api(null, '/bulletins')).items.find(row => row.id === post.id);
  assert.equal(deletedPost.book, null); assert.equal(deletedPost.likeCount, 1); assert.equal(deletedPost.commentCount, 1);
   const archivedBook = await pool.query('SELECT writer_data,deleted_at,writer_revision,source_platform FROM authored_books WHERE id=$1 AND author_id=$2', [id, a.id]);
   assert.equal(archivedBook.rowCount, 1, 'deleting a book must retain its row and manuscript');
   assert.equal(archivedBook.rows[0].source_platform, 'app');
   assert.ok(archivedBook.rows[0].deleted_at);
   assert.deepEqual(archivedBook.rows[0].writer_data, book.document);
   assert.equal((await pool.query('SELECT book_id,body,photo_ids FROM bulletins WHERE id=$1', [post.id])).rows[0].book_id, id,
     'the bulletin keeps its original book relationship while the book is archived');
   assert.equal((await api(a, '/writer-books')).some(row => row.id === id), false);
   assert.equal((await api(a, '/writer-books/deleted')).find(row => row.id === id)?.title, book.document.title);
   await api(null, `/authored-books/${id}`, 'GET', undefined, 404);
   await api(a, `/writer-books/${id}`, 'DELETE', { expectedRevision: book.revision }, 204); // lost-response retry is idempotent
   const restored = await api(a, `/writer-books/${id}/restore`, 'POST');
   assert.deepEqual(restored.document, book.document);
   assert.equal(restored.sourcePlatform, 'app');
   assert.ok((await api(a, '/writer-books')).some(row => row.id === id));
   assert.equal((await api(null, '/bulletins')).items.find(row => row.id === post.id).book?.id, id);
   await api(a, `/writer-books/${id}/restore`, 'POST', undefined, 404);
  const neverCreated = randomUUID();
  await api(a, `/writer-books/${neverCreated}`, 'DELETE', { expectedRevision: 0 }, 204);
  await save(a, neverCreated, document, 0, randomUUID(), 410);
   console.log('PASS cross-platform source metadata, preserved manuscript and bulletin links, private soft delete, restore, and idempotent delete');

  const legacyId = randomUUID(), legacyBody = 'a'.repeat(49_999) + '😀' + '\n<& son satır';
  await pool.query('INSERT INTO authored_books(id,author_id,local_id,title,body) VALUES($1,$2,$3,$4,$5)', [legacyId, a.id, 'legacy-' + legacyId, 'Eski kitap', legacyBody]);
  const legacy = await api(a, `/writer-books/${legacyId}`);
  assert.equal(legacy.updatedAt, null);
   assert.equal(legacy.sourcePlatform, null, 'legacy book origins remain unknown instead of being inferred');
  assert.equal(legacy.document.chapters.map(ch => plain(ch.html)).join(''), legacyBody);
  assert.ok(legacy.document.chapters.every(ch => plain(ch.html).length <= 50_000));
  assert.equal((await api(a, `/writer-books/${legacyId}`)).document.chapters[0].id, legacy.document.chapters[0].id);
  assert.ok(!cleanHtml('<p onclick="alert(1)">Güvenli <strong>metin</strong><script>alert(1)</script><a href="javascript:alert(1)">bağlantı</a></p>').includes('alert'));
  console.log('PASS lossless stable legacy chapter conversion and unsafe markup sanitization');
  }
  const spelling = await api(a, '/writer-spelling', 'POST', { text: 'Merhaba dünya. Kitpa okumayı seviyorum.' });
  assert.ok(spelling.some(issue => issue.word === 'Kitpa' && issue.suggestions.length > 0));
  await api(null, '/writer-spelling', 'POST', { text: 'merhaba' }, 401);
  const voiceId = randomUUID();
  await api(a, '/writer-voice', 'POST', { clientId: voiceId, audioBase64: 'AAAA', mimeType: 'audio/wav', consent: false }, 400);
  const voice = await api(null, '/writer-voice');
  assert.equal(voice.available, true, 'Configured voice decoder must be available');
  const wave = Buffer.alloc(44 + 32_000); wave.write('RIFF'); wave.writeUInt32LE(wave.length - 8, 4); wave.write('WAVEfmt ', 8); wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22); wave.writeUInt32LE(16000, 24); wave.writeUInt32LE(32000, 28); wave.writeUInt16LE(2, 32); wave.writeUInt16LE(16, 34); wave.write('data', 36); wave.writeUInt32LE(32000, 40);
  await api(a, '/writer-voice', 'POST', { clientId: voiceId, audioBase64: wave.toString('base64'), mimeType: 'audio/wav', consent: true }, 400);
  assert.equal(Number((await pool.query('SELECT count(*) FROM writer_voice_requests WHERE owner_id=$1', [a.id])).rows[0].count), 0);
  if (process.argv.includes('--paid-voice')) {
    const input = { clientId: randomUUID(), audioBase64: (await readFile(new URL('../../generated-artifacts/writer-voice.wav', import.meta.url))).toString('base64'), mimeType: 'audio/wav', consent: true };
    const transcript = await api(a, '/writer-voice', 'POST', input);
    assert.ok(transcript.text.trim().length > 0);
    assert.deepEqual(await api(a, '/writer-voice', 'POST', input), transcript);
    assert.equal(Number((await pool.query('SELECT count(*) FROM writer_voice_requests WHERE owner_id=$1', [a.id])).rows[0].count), 1);
    console.log('PASS actual approved transcription roundtrip and cached same-recording replay without another transcription request');
  }
  console.log('PASS real Turkish dictionary, microphone consent and pre-billing silence rejection');
} finally {
  const ids = actors.map(value => value.id);
  for (const id of images) for (const suffix of ['source', 'image']) await writerObject(`${id}/${suffix}`).delete({ ignoreNotFound: true }).catch(() => {});
  for (const [table, condition] of [
    ['social_notifications', 'recipient_id=ANY($1) OR actor_id=ANY($1)'], ['profile_follows', 'follower_id=ANY($1) OR followed_id=ANY($1)'],
    ['bulletin_notifications', 'recipient_id=ANY($1) OR actor_id=ANY($1)'], ['bulletin_likes', 'user_id=ANY($1)'],
    ['bulletins', 'author_id=ANY($1)'], ['writer_likes', 'user_id=ANY($1)'], ['writer_comments', 'author_id=ANY($1)'],
    ['book_reads', 'reader_id=ANY($1)'], ['authored_books', 'author_id=ANY($1)'], ['writer_uploads', 'owner_id=ANY($1)'],
    ['writer_voice_requests', 'owner_id=ANY($1)'], ['writer_voice_usage', 'user_id=ANY($1)'], ['writer_book_deletions', 'owner_id=ANY($1)'],
    ['afilli_auth_codes', 'user_id=ANY($1)'], ['afilli_auth_sessions', 'user_id=ANY($1)'],
    ['afilli_auth_accounts', 'user_id=ANY($1)'], ['community_users', 'id=ANY($1)'],
  ]) await pool.query(`DELETE FROM ${table} WHERE ${condition}`, [ids]);
  for (const who of actors) await clerkClient.users.deleteUser(who.id).catch(() => {});
  await pool.end();
}
}
await verify();
