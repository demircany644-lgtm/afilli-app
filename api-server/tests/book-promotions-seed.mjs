import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getBookPromotionSettings } from '../src/lib/book-promotions.ts';

function fakeDb(initialSettings = null) {
  let settings = initialSettings;
  let seedAttempts = 0;
  return {
    get seedAttempts() { return seedAttempts; },
    async query(sql) {
      if (sql.includes('to_regclass')) return { rows: [{ ok: true }] };
      if (sql.includes('FROM book_promotion_settings')) return { rows: settings ? [settings] : [] };
      if (sql.includes('INSERT INTO book_promotion_settings')) {
        assert.match(sql, /VALUES\(true,true,ARRAY\[3,7,15,30\]\) ON CONFLICT\(id\) DO NOTHING/);
        seedAttempts += 1;
        settings ??= {
          enabled: true,
          allowedDurations: [3, 7, 15, 30],
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        };
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected query in fake database: ${sql}`);
    },
  };
}

test('missing promotion settings are restored from the existing schema seed', async () => {
  const db = fakeDb();
  const first = await getBookPromotionSettings(db);
  const second = await getBookPromotionSettings(db);

  assert.equal(db.seedAttempts, 1, 'Concurrent-safe seed should only run while the singleton is absent.');
  assert.equal(first.enabled, true, 'Seed preserves the existing migration default.');
  assert.deepEqual(first.allowedDurations, [3, 7, 15, 30]);
  assert.deepEqual(first.paidPrices, [
    { durationDays: 3, priceKurus: null },
    { durationDays: 7, priceKurus: null },
    { durationDays: 10, priceKurus: null },
  ]);
  assert.equal(first.checkoutAvailable, false);
  assert.deepEqual(second, first);
});

test('existing administrator settings are never overwritten by the idempotent seed', async () => {
  const settings = {
    enabled: false,
    allowedDurations: [7, 30],
    updatedAt: new Date('2026-03-01T00:00:00.000Z'),
  };
  const db = fakeDb(settings);

  const result = await getBookPromotionSettings(db);

  assert.equal(db.seedAttempts, 0);
  assert.equal(result.enabled, false);
  assert.deepEqual(result.allowedDurations, [7, 30]);
  assert.deepEqual(result.paidPrices, [
    { durationDays: 3, priceKurus: null },
    { durationDays: 7, priceKurus: null },
    { durationDays: 10, priceKurus: null },
  ]);
  assert.equal(result.checkoutAvailable, false);
});
