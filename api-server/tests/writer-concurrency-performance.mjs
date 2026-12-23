import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { pool } from '@workspace/db';
import { authoredBook, patchWriter, publishWriter, saveWriter, writerRow } from '../src/lib/writer-service.ts';

// Like writer-performance.mjs, this uses real logged PostgreSQL tables copied
// into a unique schema. Only synthetic fixtures are inserted; the schema is
// dropped in finally, including when an assertion fails.
const schema = `writer_concurrency_${randomUUID().replaceAll('-', '')}`;
const owner = `writer-concurrency-owner-${randomUUID()}`;
const concurrency = integerArg('--concurrency=', 6, 2, 8);
const rounds = integerArg('--rounds=', 4, 1, 20);
const chapterCount = 100;
const chapterChars = 40_000;
const records = [];
let schemaCreated = false;
let seed = 42;
let batchSequence = 0;

function integerArg(prefix, fallback, min, max) {
  const arg = process.argv.find(value => value.startsWith(prefix));
  if (!arg) return fallback;
  const value = Number(arg.slice(prefix.length));
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${prefix.slice(0, -1)} must be an integer from ${min} to ${max}`);
  }
  return value;
}

function text(length) {
  let value = '';
  while (value.length < length) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    value += seed.toString(36) + ' ';
  }
  return value.slice(0, length);
}

function documentFor(label) {
  return {
    title: `Concurrent ${label}`,
    description: 'Synthetic concurrency fixture',
    genres: ['Roman'],
    ageRating: 'all',
    language: 'Türkçe',
    completion: 'ongoing',
    cover: 'preset:forest',
    chapters: Array.from({ length: chapterCount }, (_, index) => ({
      id: randomUUID(),
      title: `Chapter ${index + 1}`,
      html: `<p>${text(chapterChars)}</p>`,
      status: 'draft',
    })),
  };
}

function changedChapter(chapter, marker) {
  return { ...chapter, html: `<p>${marker} ${text(chapterChars - marker.length - 1)}</p>` };
}

function percentile(values, fraction) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)];
}

const ms = value => Number(value.toFixed(3));
function summarize(scenario, samples) {
  const failures = samples.filter(sample => sample.outcome !== 'success');
  const conflicts = failures.filter(sample => sample.status === 409);
  const unexpected = failures.filter(sample => sample.status !== 409);
  const batches = [...new Map(samples.map(sample => [sample.batchId, {
    size: sample.batchSize, elapsedMs: sample.batchElapsedMs,
  }])).values()];
  const batchRates = batches.map(batch => batch.size / (batch.elapsedMs / 1000));
  return {
    scenario,
    operations: samples.length,
    batches: batches.length,
    successes: samples.length - failures.length,
    failures: failures.length,
    conflicts: conflicts.length,
    unexpectedErrors: unexpected.length,
    failureRatePct: ms(failures.length / samples.length * 100),
    unexpectedErrorRatePct: ms(unexpected.length / samples.length * 100),
    serviceP50Ms: ms(percentile(samples.map(sample => sample.serviceMs), 0.50)),
    serviceP95Ms: ms(percentile(samples.map(sample => sample.serviceMs), 0.95)),
    elapsedP50Ms: ms(percentile(samples.map(sample => sample.elapsedMs), 0.50)),
    elapsedP95Ms: ms(percentile(samples.map(sample => sample.elapsedMs), 0.95)),
    lockWaitP50Ms: ms(percentile(samples.map(sample => sample.lockWaitMs), 0.50)),
    lockWaitP95Ms: ms(percentile(samples.map(sample => sample.lockWaitMs), 0.95)),
    batchP50Ms: ms(percentile(batches.map(batch => batch.elapsedMs), 0.50)),
    batchP95Ms: ms(percentile(batches.map(batch => batch.elapsedMs), 0.95)),
    batchThroughputP50OpsPerSec: ms(percentile(batchRates, 0.50)),
    batchThroughputP95OpsPerSec: ms(percentile(batchRates, 0.95)),
  };
}

async function installIsolatedSchema() {
  const client = await pool.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    schemaCreated = true;
    await client.query('BEGIN');
    try {
      await client.query(`SET LOCAL search_path TO ${schema},public`);
      for (const table of [
        'authored_books',
        'writer_uploads',
        'writer_media_refs',
        'writer_book_deletions',
        'writer_book_reviews',
        'writer_book_series',
        'writer_book_series_books',
        'bulletins',
        'notified_book_chapters',
        'book_subscriptions',
        'social_notifications',
        'community_users',
        'writer_comments',
        'writer_comment_nodes',
        'writer_likes',
        'book_reads',
      ]) {
        await client.query(`CREATE TABLE ${table} (LIKE public.${table} INCLUDING ALL)`);
      }
      await client.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [owner, 'Synthetic writer load test']);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
  } finally {
    client.release();
  }
}

async function seedBook(id, document) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL search_path TO ${schema},public`);
    await client.query(`INSERT INTO authored_books(
      id,author_id,local_id,title,body,cover,genre,writer_data,published_data,publication,writer_revision,created_at,writer_updated_at
    ) VALUES($1::uuid,$2,$1::text,$3,'',$4,'Roman',$5::jsonb,NULL,'draft',1,now(),now())`,
    [id, owner, document.title, document.cover, document]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function seedApprovedReview(id, document, revision = 1) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL search_path TO ${schema},public`);
    await client.query(`INSERT INTO writer_book_reviews(
      book_id,owner_id,revision,document,status,copyright_accepted_at,reviewer_id,reviewed_at
    ) VALUES($1,$2,$3,$4,'approved',now(),$2,now())`, [id, owner, revision, document]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function updateApprovedReview(id, document, revision) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL search_path TO ${schema},public`);
    const result = await client.query(`UPDATE writer_book_reviews SET revision=$2,document=$3
      WHERE book_id=$1 AND status='approved'`, [id, revision, document]);
    assert.equal(result.rowCount, 1, 'publication race fixture has a matching approved review');
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function withIsolatedRead(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query(`SET LOCAL search_path TO ${schema},public`);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function readBook(id) {
  return withIsolatedRead(client => writerRow(id, client));
}

async function runConcurrent(scenario, tasks) {
  assert.ok(tasks.length > 0);
  const clients = await Promise.all(tasks.map(() => pool.connect()));
  const activeClients = new Set();
  try {
    for (const client of clients) {
      await client.query('BEGIN');
      activeClients.add(client);
      await client.query(`SET LOCAL search_path TO ${schema},public`);
      await client.query("SET LOCAL statement_timeout='120s'");
      await client.query("SET LOCAL lock_timeout='60s'");
    }

    let startTogether;
    const startGate = new Promise(resolve => { startTogether = resolve; });
    let ready = 0;
    const batchId = `${scenario}-${++batchSequence}`;
    let batchStart = 0;
    const pending = tasks.map(async (task, index) => {
      const client = clients[index];
      const lockWaitMs = { value: 0 };
      const db = {
        query: async (sql, params) => {
          if (typeof sql === 'string' && sql.includes('pg_advisory_xact_lock')) {
            const lockStart = performance.now();
            try {
              const result = await client.query(sql, params);
              lockWaitMs.value += performance.now() - lockStart;
              return result;
            } catch (error) {
              lockWaitMs.value += performance.now() - lockStart;
              throw error;
            }
          }
          return client.query(sql, params);
        },
      };
      ready++;
      if (ready === tasks.length) {
        batchStart = performance.now();
        startTogether();
      }
      await startGate;

      const serviceStart = performance.now();
      try {
        const value = await task.run(db);
        const serviceMs = performance.now() - serviceStart;
        await client.query('COMMIT');
        activeClients.delete(client);
        const result = {
          scenario, label: task.label, type: task.type, bookId: task.bookId,
          outcome: 'success', status: 200, revision: value?.revision ?? null,
          serviceMs: ms(serviceMs), elapsedMs: ms(performance.now() - serviceStart),
          lockWaitMs: ms(lockWaitMs.value), errorCode: null,
        };
        return result;
      } catch (error) {
        const serviceMs = performance.now() - serviceStart;
        await client.query('ROLLBACK').catch(() => {});
        activeClients.delete(client);
        return {
          scenario, label: task.label, type: task.type, bookId: task.bookId,
          outcome: error?.status === 409 ? 'conflict' : 'error',
          status: error?.status ?? null, revision: null,
          serviceMs: ms(serviceMs), elapsedMs: ms(performance.now() - serviceStart),
          lockWaitMs: ms(lockWaitMs.value), errorCode: error?.code ?? null,
        };
      }
    });
    const results = await Promise.all(pending);
    const batchElapsedMs = ms(performance.now() - batchStart);
    for (const result of results) {
      result.batchId = batchId;
      result.batchSize = tasks.length;
      result.batchElapsedMs = batchElapsedMs;
    }
    records.push(...results);
    return results;
  } finally {
    for (const client of clients) {
      if (activeClients.has(client)) await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  }
}

function assertSingleWinner(scenario, results, expectedCount) {
  const winners = results.filter(result => result.outcome === 'success');
  const conflicts = results.filter(result => result.status === 409);
  assert.equal(winners.length, 1,
    `${scenario} must have one winner; results=${JSON.stringify(results.map(({ label, outcome, status }) => ({ label, outcome, status })))}`);
  assert.equal(conflicts.length, expectedCount - 1,
    `${scenario} losers must be revision conflicts; results=${JSON.stringify(results.map(({ label, outcome, status }) => ({ label, outcome, status })))}`);
  assert.equal(results.length, expectedCount);
}

async function racePutAndPatch(bookId, round) {
  const current = await readBook(bookId);
  const expectedRevision = current.writer_revision;
  const tasks = Array.from({ length: concurrency }, (_, index) => {
    const marker = `put-patch-r${round}-op${index}`;
    if (index % 2 === 0) {
      const document = structuredClone(current.writer_data);
      document.description = marker;
      return {
        scenario: 'same-book-put-patch-race',
        label: `PUT round ${round + 1} op ${index + 1}`,
        type: 'PUT',
        bookId,
        marker,
        run: db => saveWriter(db, bookId, owner, {
          document, expectedRevision, saveId: randomUUID(), localId: current.local_id,
        }),
      };
    }
    const input = {
      expectedRevision,
      saveId: randomUUID(),
      upserts: [changedChapter(current.writer_data.chapters[0], marker)],
      deletedChapterIds: [],
    };
    return {
      scenario: 'same-book-put-patch-race',
      label: `PATCH round ${round + 1} op ${index + 1}`,
      type: 'PATCH',
      bookId,
      marker,
      run: db => patchWriter(db, bookId, owner, input),
    };
  });
  const results = await runConcurrent('same-book-put-patch-race', tasks);
  assertSingleWinner(`same-book PUT/PATCH round ${round + 1}`, results, concurrency);
  const winnerIndex = results.findIndex(result => result.outcome === 'success');
  const winner = tasks[winnerIndex];
  const saved = await readBook(bookId);
  assert.equal(saved.writer_revision, expectedRevision + 1);
  if (winner.type === 'PUT') assert.equal(saved.writer_data.description, winner.marker);
  else assert.ok(saved.writer_data.chapters[0].html.includes(winner.marker));
  return saved;
}

async function idempotencyRound(bookId, round, type) {
  const current = await readBook(bookId);
  const expectedRevision = current.writer_revision;
  const saveId = randomUUID();
  let input;
  let document;
  let taskFactory;
  if (type === 'PATCH') {
    input = {
      expectedRevision,
      saveId,
      upserts: [changedChapter(current.writer_data.chapters[1], `patch-idem-${round}`)],
      deletedChapterIds: [],
    };
    taskFactory = index => ({
      scenario: 'patch-idempotency-replay',
      label: `PATCH retry ${round + 1}.${index + 1}`,
      type,
      bookId,
      run: db => patchWriter(db, bookId, owner, input),
    });
  } else {
    document = structuredClone(current.writer_data);
    document.description = `put-idem-${round}`;
    input = { document, expectedRevision, saveId, localId: current.local_id };
    taskFactory = index => ({
      scenario: 'put-idempotency-replay',
      label: `PUT retry ${round + 1}.${index + 1}`,
      type,
      bookId,
      run: db => saveWriter(db, bookId, owner, input),
    });
  }

  const duplicateResults = await runConcurrent(
    type === 'PATCH' ? 'patch-idempotency-replay' : 'put-idempotency-replay',
    Array.from({ length: concurrency }, (_, index) => taskFactory(index)),
  );
  assert.ok(duplicateResults.every(result => result.outcome === 'success'),
    `${type} exact retries must all be acknowledged: ${JSON.stringify(duplicateResults.map(({ outcome, status }) => ({ outcome, status })))}`);
  assert.ok(duplicateResults.every(result => result.revision === expectedRevision + 1),
    `${type} exact retries must return the same next revision`);
  const afterReplay = await readBook(bookId);
  assert.equal(afterReplay.writer_revision, expectedRevision + 1, `${type} retries must write only one revision`);

  const changedInput = type === 'PATCH'
    ? { ...input, upserts: [changedChapter(current.writer_data.chapters[1], `different-idem-${round}`)] }
    : { ...input, document: { ...document, description: `different-idem-${round}` } };
  const mismatch = await runConcurrent(type === 'PATCH' ? 'patch-idempotency-mismatch' : 'put-idempotency-mismatch', [{
    scenario: type === 'PATCH' ? 'patch-idempotency-mismatch' : 'put-idempotency-mismatch',
    label: `${type} changed payload reusing ID ${round + 1}`,
    type,
    bookId,
    run: db => type === 'PATCH'
      ? patchWriter(db, bookId, owner, changedInput)
      : saveWriter(db, bookId, owner, changedInput),
  }]);
  assert.equal(mismatch[0].status, 409, `${type} must reject a changed payload using a saved ID`);
  assert.equal((await readBook(bookId)).writer_revision, expectedRevision + 1,
    `${type} changed retry must not modify the saved revision`);
}

async function main() {
  await installIsolatedSchema();
  const independentBooks = Array.from({ length: concurrency }, (_, index) => ({
    id: randomUUID(),
    document: documentFor(`independent-${index + 1}`),
  }));
  const putPatchBook = { id: randomUUID(), document: documentFor('put-patch-race') };
  const publicationBook = { id: randomUUID(), document: documentFor('publication-race') };
  const patchIdempotencyBook = { id: randomUUID(), document: documentFor('patch-idempotency') };
  const putIdempotencyBook = { id: randomUUID(), document: documentFor('put-idempotency') };
  for (const fixture of [
    ...independentBooks, putPatchBook, publicationBook, patchIdempotencyBook, putIdempotencyBook,
  ]) {
    await seedBook(fixture.id, fixture.document);
  }
  await seedApprovedReview(publicationBook.id, publicationBook.document);

  const revisions = independentBooks.map(() => 1);
  for (let round = 0; round < rounds; round++) {
    const tasks = independentBooks.map((book, index) => ({
      scenario: 'different-books-concurrent-patch',
      label: `Book ${index + 1} round ${round + 1}`,
      type: 'PATCH',
      bookId: book.id,
      run: db => patchWriter(db, book.id, owner, {
        expectedRevision: revisions[index],
        saveId: randomUUID(),
        upserts: [changedChapter(book.document.chapters[round], `independent-${index}-${round}`)],
        deletedChapterIds: [],
      }),
    }));
    const batch = await runConcurrent('different-books-concurrent-patch', tasks);
    assert.equal(batch.filter(result => result.outcome === 'success').length, concurrency,
      `Different-book saves in round ${round + 1} should all succeed: ${JSON.stringify(batch.map(({ outcome, status }) => ({ outcome, status })))}`);
    batch.forEach((result, index) => { revisions[index] = result.revision; });
  }

  for (let round = 0; round < rounds; round++) await racePutAndPatch(putPatchBook.id, round);

  const publicationRow = await readBook(publicationBook.id);
  const publicationRevision = publicationRow.writer_revision;
  const publicationTasks = Array.from({ length: concurrency }, (_, index) => {
    if (index % 2 === 0) {
      const input = {
        expectedRevision: publicationRevision,
        saveId: randomUUID(),
        upserts: [changedChapter(publicationRow.writer_data.chapters[2], `publish-race-patch-${index}`)],
        deletedChapterIds: [],
      };
      return {
        scenario: 'save-publish-race',
        label: `PATCH race ${index + 1}`,
        type: 'PATCH',
        bookId: publicationBook.id,
        run: db => patchWriter(db, publicationBook.id, owner, input),
      };
    }
    return {
      scenario: 'save-publish-race',
      label: `PUBLISH race ${index + 1}`,
      type: 'PUBLISH',
      bookId: publicationBook.id,
      run: db => publishWriter(db, publicationBook.id, owner, {
        expectedRevision: publicationRevision, action: 'publish',
      }),
    };
  });
  const publicationRace = await runConcurrent('save-publish-race', publicationTasks);
  assertSingleWinner('save/publication race', publicationRace, concurrency);
  assert.equal((await readBook(publicationBook.id)).writer_revision, publicationRevision + 1);

  let afterRace = await readBook(publicationBook.id);
  if (afterRace.publication !== 'published') {
    await updateApprovedReview(publicationBook.id, afterRace.writer_data, afterRace.writer_revision);
    const publish = await runConcurrent('publish-after-save-won-race', [{
      scenario: 'publish-after-save-won-race',
      label: 'Publish using the winning save revision',
      type: 'PUBLISH',
      bookId: publicationBook.id,
      run: db => publishWriter(db, publicationBook.id, owner, {
        expectedRevision: afterRace.writer_revision, action: 'publish',
      }),
    }]);
    assert.equal(publish[0].outcome, 'success');
    afterRace = await readBook(publicationBook.id);
  }
  assert.equal(afterRace.publication, 'published');
  assert.ok(afterRace.published_data);
  const releaseBefore = structuredClone(afterRace.published_data);
  const publicBefore = await withIsolatedRead(client => authoredBook(publicationBook.id, null, client));

  const postReleasePatch = await runConcurrent('post-publish-private-save', [{
    scenario: 'post-publish-private-save',
    label: 'Edit the private draft after publication',
    type: 'PATCH',
    bookId: publicationBook.id,
    run: db => patchWriter(db, publicationBook.id, owner, {
      expectedRevision: afterRace.writer_revision,
      saveId: randomUUID(),
      upserts: [changedChapter(afterRace.writer_data.chapters[3], 'private-after-release')],
      deletedChapterIds: [],
    }),
  }]);
  assert.equal(postReleasePatch[0].outcome, 'success');
  const afterPrivateEdit = await readBook(publicationBook.id);
  assert.deepEqual(afterPrivateEdit.published_data, releaseBefore,
    'A private save after publishing must not mutate the immutable release snapshot');
  const publicAfter = await withIsolatedRead(client => authoredBook(publicationBook.id, null, client));
  assert.deepEqual(publicAfter.chapters, publicBefore.chapters, 'Public readers must keep seeing the unchanged release');
  assert.equal(publicAfter.title, publicBefore.title);
  assert.equal(publicAfter.body, publicBefore.body);

  for (let round = 0; round < rounds; round++) {
    await idempotencyRound(patchIdempotencyBook.id, round, 'PATCH');
    await idempotencyRound(putIdempotencyBook.id, round, 'PUT');
  }

  const summaries = [...new Set(records.map(result => result.scenario))]
    .map(scenario => summarize(scenario, records.filter(result => result.scenario === scenario)));
  const unexpectedErrors = records.filter(result => result.outcome === 'error');
  assert.equal(unexpectedErrors.length, 0,
    `Unexpected concurrent-operation errors: ${JSON.stringify(unexpectedErrors.map(({ scenario, label, status, errorCode }) => ({ scenario, label, status, errorCode })))}`);

  const report = {
    runAt: new Date().toISOString(),
    database: 'Real PostgreSQL; unique logged test schema; synthetic fixtures only',
    setup: { concurrency, rounds, chaptersPerBook: chapterCount, charactersPerChapter: chapterChars },
    timing: {
      serviceMs: 'from entering the real writer service until its result; matches the existing sequential benchmark scope',
      elapsedMs: 'service call plus transaction commit or rollback',
      lockWaitMs: 'wall time awaiting each real pg_advisory_xact_lock query',
      percentile: 'nearest rank',
    },
    summaries,
    operations: records,
  };
  console.table(summaries);
  console.table(records.map(({ scenario, label, type, outcome, status, serviceMs, elapsedMs, lockWaitMs, revision }) => ({
    scenario, label, type, outcome, status, serviceMs, elapsedMs, lockWaitMs, revision,
  })));
  const out = process.argv.find(value => value.startsWith('--out='))?.slice(6);
  if (out) await writeFile(out, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ runAt: report.runAt, setup: report.setup, summaries }, null, 2));
}

try {
  await main();
} finally {
  try {
    if (schemaCreated) {
      const cleanup = await pool.connect();
      try {
        await cleanup.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        console.log(`Dropped isolated test schema ${schema}.`);
      } finally {
        cleanup.release();
      }
    }
  } finally {
    await pool.end();
  }
}
