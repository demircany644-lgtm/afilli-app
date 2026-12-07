import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ensureRootTreasury } from '../src/lib/root-treasury.ts';

function fakeDb(initialBalance = null) {
  let balance = initialBalance;
  let insertAttempts = 0;

  return {
    get balance() { return balance; },
    get insertAttempts() { return insertAttempts; },
    async query(sql) {
      assert.match(sql, /INSERT INTO afilli_root_treasury\(singleton,balance\) VALUES\(true,0\) ON CONFLICT\(singleton\) DO NOTHING/);
      insertAttempts += 1;
      // Model the primary-key conflict: a seed only inserts when the row is absent.
      if (balance === null) balance = 0;
      return { rows: [], rowCount: 1 };
    },
  };
}

test('missing treasury singleton is initialized with the zero default', async () => {
  const db = fakeDb();

  await ensureRootTreasury(db);

  assert.equal(db.balance, 0);
  assert.equal(db.insertAttempts, 1);
});

test('existing treasury balance is preserved by initialization', async () => {
  const db = fakeDb(475);

  await ensureRootTreasury(db);

  assert.equal(db.balance, 475);
  assert.equal(db.insertAttempts, 1);
});
