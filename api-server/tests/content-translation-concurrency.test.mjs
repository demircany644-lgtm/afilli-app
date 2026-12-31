import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  accountTranslationLockKey,
  createPublicSeoTranslationLock,
  translateForAccount,
  withAccountTranslationLocks,
} from '../src/lib/content-translation.ts';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function createSharedAdvisoryDatabase() {
  const heldLocks = new Map();
  const firstWaiter = deferred();
  let waitingCount = 0;
  return {
    connect: async () => {
      const ownedLocks = new Set();
      return {
        async query(sql, values = []) {
          const key = values[0];
          if (sql.includes('pg_advisory_lock')) {
            while (heldLocks.has(key)) {
              waitingCount += 1;
              if (waitingCount === 1) firstWaiter.resolve();
              await heldLocks.get(key).released;
            }
            let release;
            const released = new Promise(resolve => { release = resolve; });
            heldLocks.set(key, { released, release });
            ownedLocks.add(key);
          } else if (sql.includes('pg_advisory_unlock')) {
            const lock = heldLocks.get(key);
            if (!ownedLocks.delete(key) || !lock) throw new Error('Unlock attempted by a non-owner.');
            heldLocks.delete(key);
            lock.release();
          } else {
            throw new Error(`Unexpected lock query: ${sql}`);
          }
          return { rows: [] };
        },
        release() {
          for (const key of ownedLocks) {
            const lock = heldLocks.get(key);
            if (lock) {
              heldLocks.delete(key);
              lock.release();
            }
          }
          ownedLocks.clear();
        },
      };
    },
    waitForFirstWaiter: () => firstWaiter.promise,
  };
}

test('concurrent account misses for one source and target share one translation', async () => {
  const cache = new Map();
  const translationStarted = deferred();
  const allowTranslationToFinish = deferred();
  let modelCalls = 0;

  async function request(userId, target, sourceHash, sourceText) {
    const key = accountTranslationLockKey(userId, target, sourceHash);
    return withAccountTranslationLocks([key], async () => {
      const cached = cache.get(key);
      if (cached) return cached;
      modelCalls += 1;
      translationStarted.resolve();
      await allowTranslationToFinish.promise;
      const result = `${sourceText} translated`;
      cache.set(key, result);
      return result;
    });
  }

  const first = request('account-1', 'de', 'same-source-hash', 'Hello');
  await translationStarted.promise;
  const second = request('account-1', 'de', 'same-source-hash', 'Hello');
  allowTranslationToFinish.resolve();
  assert.deepEqual(await Promise.all([first, second]), ['Hello translated', 'Hello translated']);
  assert.equal(modelCalls, 1);
});

test('translateForAccount rechecks its persistent cache after another request finishes', async () => {
  const cache = new Map();
  const modelStarted = deferred();
  const allowModelToFinish = deferred();
  const secondInitialCacheRead = deferred();
  let initialCacheReads = 0;
  let modelCalls = 0;
  const cacheKey = (userId, target, sourceHash) => `${userId}:${target}:${sourceHash}`;
  const database = {
    async query(sql, values = []) {
      const statement = String(sql);
      if (statement.includes('translation_consent')) return { rows: [{ translation_consent: true }] };
      if (statement.includes('FROM account_translations')) {
        if (statement.includes('source_hash=ANY')) {
          initialCacheReads += 1;
          if (initialCacheReads === 2) secondInitialCacheRead.resolve();
        }
        const [userId, target, hashes] = values;
        return {
          rows: hashes.flatMap(hash => {
            const row = cache.get(cacheKey(userId, target, hash));
            return row ? [row] : [];
          }),
        };
      }
      throw new Error(`Unexpected query: ${statement}`);
    },
    async connect() {
      return {
        async query(sql, values = []) {
          const statement = String(sql);
          if (statement.includes('translation_consent')) return { rows: [{ translation_consent: true }] };
          if (statement.includes('INSERT INTO account_translations')) {
            const [userId, sourceHash, target, sourceLanguage, translatedText] = values;
            cache.set(cacheKey(userId, target, sourceHash), {
              source_hash: sourceHash,
              source_language: sourceLanguage,
              translated_text: translatedText,
            });
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };
  const translator = async (target, items) => {
    modelCalls += 1;
    modelStarted.resolve();
    await allowModelToFinish.promise;
    return items.map(item => ({
      id: item.id,
      text: `${item.text} translated to ${target}`,
      sourceLanguage: 'en',
    }));
  };

  const request = () => translateForAccount(
    'account-shared', 'de', [{ id: 'message-1', text: 'Hello' }], translator, database,
  );
  const first = request();
  await modelStarted.promise;
  const second = request();
  await secondInitialCacheRead.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(modelCalls, 1, 'the second request waits on the account/source/target lock');
  allowModelToFinish.resolve();
  const results = await Promise.all([first, second]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(results[0][0].text, 'Hello translated to de');
  assert.equal(modelCalls, 1);
});

test('different account, source, or target keys do not wait for one another', async () => {
  const allTranslationsStarted = deferred();
  const finishTranslations = deferred();
  let started = 0;
  const keys = [
    accountTranslationLockKey('account-1', 'de', 'shared-source'),
    accountTranslationLockKey('account-2', 'de', 'shared-source'),
    accountTranslationLockKey('account-1', 'fr', 'shared-source'),
    accountTranslationLockKey('account-1', 'de', 'other-source'),
  ];
  const requests = keys.map(key => withAccountTranslationLocks([key], async () => {
    started += 1;
    if (started === keys.length) allTranslationsStarted.resolve();
    await finishTranslations.promise;
    return key;
  }));
  await allTranslationsStarted.promise;
  assert.equal(started, keys.length);
  finishTranslations.resolve();
  assert.deepEqual(await Promise.all(requests), keys);
});

test('account translation consent is checked before a cache miss can call the model', async () => {
  const queries = [];
  const database = {
    async query(sql) {
      queries.push(String(sql));
      return { rows: [{ translation_consent: false }] };
    },
    async connect() {
      throw new Error('A denied request must not open a cache-write transaction.');
    },
  };
  let modelCalls = 0;
  const result = await translateForAccount(
    'account-no-consent',
    'de',
    [{ id: 'message-1', text: 'Hello' }],
    async () => {
      modelCalls += 1;
      return [];
    },
    database,
  );
  assert.deepEqual(result, [{ id: 'message-1', text: 'Hello', sourceLanguage: 'und' }]);
  assert.equal(modelCalls, 0);
  assert.equal(queries.length, 1);
  assert.match(queries[0], /SELECT translation_consent FROM community_users WHERE id=\$1/);
});

test('separate API processes share one database lock for a translation key', async () => {
  const database = createSharedAdvisoryDatabase();
  const processOneLock = createPublicSeoTranslationLock(database.connect);
  const processTwoLock = createPublicSeoTranslationLock(database.connect);
  const cache = new Map();
  const translationStarted = deferred();
  const allowTranslationToFinish = deferred();
  let modelCalls = 0;

  async function request(lock, target, contentKey, sourceText) {
    return lock([JSON.stringify([target, contentKey])], async () => {
      const cacheKey = `${target}:${contentKey}`;
      const cached = cache.get(cacheKey);
      if (cached) return cached;
      modelCalls += 1;
      translationStarted.resolve();
      await allowTranslationToFinish.promise;
      const result = `${sourceText} translated`;
      cache.set(cacheKey, result);
      return result;
    });
  }

  const first = request(processOneLock, 'tr', 'book-1:title', 'Hello');
  await translationStarted.promise;
  const second = request(processTwoLock, 'tr', 'book-1:title', 'Hello');
  await database.waitForFirstWaiter();
  allowTranslationToFinish.resolve();
  assert.deepEqual(await Promise.all([first, second]), ['Hello translated', 'Hello translated']);
  assert.equal(modelCalls, 1);
});

test('separate API processes do not wait on unrelated database keys', async () => {
  const database = createSharedAdvisoryDatabase();
  const processOneLock = createPublicSeoTranslationLock(database.connect);
  const processTwoLock = createPublicSeoTranslationLock(database.connect);
  const bothTranslationsStarted = deferred();
  const finishTranslations = deferred();
  let started = 0;

  async function translate(lock, contentKey) {
    return lock([JSON.stringify(['tr', contentKey])], async () => {
      started += 1;
      if (started === 2) bothTranslationsStarted.resolve();
      await finishTranslations.promise;
      return contentKey;
    });
  }

  const first = translate(processOneLock, 'book-1:title');
  const second = translate(processTwoLock, 'book-2:title');
  await bothTranslationsStarted.promise;
  assert.equal(started, 2);
  finishTranslations.resolve();
  assert.deepEqual(await Promise.all([first, second]), ['book-1:title', 'book-2:title']);
});

test('public SEO cache reads and model calls stay inside the target/content lock', async () => {
  const source = await readFile(new URL('../src/lib/content-translation.ts', import.meta.url), 'utf8');
  const schema = await readFile(new URL('../src/lib/locale-schema.ts', import.meta.url), 'utf8');
  const lockStart = source.indexOf('return withPublicSeoTranslationLocks(');
  const cacheRead = source.indexOf('SELECT content_key,source_hash,source_language,translated_text', lockStart);
  const modelCall = source.indexOf('await translator(target, batch.map', lockStart);
  const lockEnd = source.indexOf('\n  );', modelCall);
  assert.ok(lockStart >= 0);
  assert.ok(cacheRead > lockStart, 'the cache is checked after acquiring the key lock');
  assert.ok(modelCall > cacheRead, 'a waiting request rechecks the cache before calling the model');
  assert.ok(lockEnd > modelCall, 'the key lock covers translation and persistence');
  assert.match(source, /pg_advisory_lock\(hashtextextended/);
  assert.match(source, /JSON\.stringify\(\[target, segment\.contentKey\]\)/);
  assert.match(schema, /PRIMARY KEY \(content_key,target_language\)/);
});
