import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import {
  claimDailyRewardInTransaction,
  itemById,
  purchaseWalletItemInTransaction,
} from '../src/lib/wallet.ts';
import { transaction } from '../src/lib/community.ts';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Istanbul reward-boundary tests are restricted to the development database.');
}

const schema = `wallet_clock_test_${randomUUID().replaceAll('-', '')}`;
const quotedSchema = `"${schema}"`;
const userId = `wallet-clock-${randomUUID()}`;
const client = await pool.connect();
let schemaCreated = false;
let transactionOpen = false;

async function verifyConcurrentMidnightClaims() {
  const concurrentSchema = `wallet_clock_race_${randomUUID().replaceAll('-', '')}`;
  const quotedConcurrentSchema = `"${concurrentSchema}"`;
  const concurrentUserId = `wallet-clock-race-${randomUUID()}`;
  const firstClient = await pool.connect();
  const waitingClients = await Promise.all(Array.from({ length: 4 }, () => pool.connect()));
  let concurrentSchemaCreated = false;
  let firstTransactionOpen = false;
  const waitingTransactionsOpen = waitingClients.map(() => false);
  const waitingClaims = [];
  const claimAndCommit = async (waitingClient, index) => {
    try {
      const result = await claimDailyRewardInTransaction(concurrentUserId, waitingClient);
      await waitingClient.query('COMMIT');
      waitingTransactionsOpen[index] = false;
      return result;
    } catch (error) {
      if (waitingTransactionsOpen[index]) {
        await waitingClient.query('ROLLBACK');
        waitingTransactionsOpen[index] = false;
      }
      throw error;
    }
  };

  try {
    await pool.query(`CREATE SCHEMA ${quotedConcurrentSchema}`);
    concurrentSchemaCreated = true;
    await pool.query(`CREATE TABLE ${quotedConcurrentSchema}.wallet_test_clock (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      instant timestamptz NOT NULL
    )`);
    await pool.query(`CREATE FUNCTION ${quotedConcurrentSchema}.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql STABLE AS $$
        SELECT instant FROM ${quotedConcurrentSchema}.wallet_test_clock WHERE singleton
      $$`);
    await pool.query(`CREATE TABLE ${quotedConcurrentSchema}.community_users (
      id text PRIMARY KEY,
      nickname text NOT NULL
    )`);
    await pool.query(`CREATE TABLE ${quotedConcurrentSchema}.afilli_wallets (
      user_id text PRIMARY KEY REFERENCES ${quotedConcurrentSchema}.community_users(id) ON DELETE CASCADE,
      balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE TABLE ${quotedConcurrentSchema}.afilli_wallet_ledger (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id text NOT NULL REFERENCES ${quotedConcurrentSchema}.community_users(id) ON DELETE CASCADE,
      entry_type text NOT NULL,
      delta integer NOT NULL,
      balance_after integer NOT NULL,
      local_day date,
      idempotency_key text NOT NULL,
      description text NOT NULL,
      CONSTRAINT wallet_race_owner_key UNIQUE (user_id,idempotency_key)
    )`);
    await pool.query(`CREATE UNIQUE INDEX wallet_race_daily_once
      ON ${quotedConcurrentSchema}.afilli_wallet_ledger(user_id,local_day)
      WHERE entry_type='daily_reward'`);
    await pool.query(`INSERT INTO ${quotedConcurrentSchema}.wallet_test_clock(singleton,instant)
      VALUES(true,'2026-05-14T20:59:59.999Z')`);
    await pool.query(`INSERT INTO ${quotedConcurrentSchema}.community_users(id,nickname)
      VALUES($1,'Synthetic concurrent boundary')`, [concurrentUserId]);
    await pool.query(`INSERT INTO ${quotedConcurrentSchema}.afilli_wallets(user_id,balance)
      VALUES($1,0)`, [concurrentUserId]);

    await firstClient.query('BEGIN');
    firstTransactionOpen = true;
    await firstClient.query(`SET LOCAL search_path TO ${quotedConcurrentSchema},pg_catalog,public`);
    const beforeMidnight = await claimDailyRewardInTransaction(concurrentUserId, firstClient);
    assert.deepEqual(
      { day: beforeMidnight.dailyRewardDay, awarded: beforeMidnight.awarded, balance: beforeMidnight.balance },
      { day: '2026-05-14', awarded: 1, balance: 1 },
      'The claim holding the wallet lock must use the pre-midnight Istanbul date.',
    );

    for (const [index, waitingClient] of waitingClients.entries()) {
      await waitingClient.query('BEGIN');
      waitingTransactionsOpen[index] = true;
      await waitingClient.query(`SET LOCAL search_path TO ${quotedConcurrentSchema},pg_catalog,public`);
      waitingClaims.push(claimAndCommit(waitingClient, index));
    }

    // Do not move the simulated clock until every concurrent claim is blocked on the wallet row.
    let lockedPids = new Set();
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const waitEvents = await pool.query(`SELECT pid,wait_event_type
        FROM pg_stat_activity WHERE pid=ANY($1::int[])`, [waitingClients.map((waitingClient) => waitingClient.processID)]);
      lockedPids = new Set(waitEvents.rows
        .filter((row) => row.wait_event_type === 'Lock')
        .map((row) => row.pid));
      if (lockedPids.size === waitingClients.length) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(lockedPids.size, waitingClients.length,
      'Every competing claim must be waiting on PostgreSQL row locking before the clock advances.');

    await pool.query(`UPDATE ${quotedConcurrentSchema}.wallet_test_clock
      SET instant='2026-05-14T21:00:00.001Z' WHERE singleton`);
    await firstClient.query('COMMIT');
    firstTransactionOpen = false;

    const afterMidnightClaims = await Promise.all(waitingClaims);
    assert.ok(afterMidnightClaims.every((claim) => claim.dailyRewardDay === '2026-05-15'),
      'Every claim released after Istanbul midnight must use the new local date.');
    assert.ok(afterMidnightClaims.every((claim) => claim.claimedToday));
    assert.equal(afterMidnightClaims.filter((claim) => claim.awarded === 1).length, 1,
      'Only one of the claims waiting across midnight may earn the new day reward.');
    assert.equal(afterMidnightClaims.filter((claim) => claim.awarded === 0).length, waitingClients.length - 1);
    assert.ok(afterMidnightClaims.every((claim) => claim.balance === 2),
      'All callers must observe the same final balance without a duplicate increase.');
    const ledger = await pool.query(`SELECT to_char(local_day,'YYYY-MM-DD') AS day,delta,balance_after AS "balanceAfter"
      FROM ${quotedConcurrentSchema}.afilli_wallet_ledger
      WHERE user_id=$1 AND entry_type='daily_reward' ORDER BY local_day`, [concurrentUserId]);
    assert.deepEqual(ledger.rows, [
      { day: '2026-05-14', delta: 1, balanceAfter: 1 },
      { day: '2026-05-15', delta: 1, balanceAfter: 2 },
    ]);
    const countsByDay = await pool.query(`SELECT count(*)::int AS count
      FROM ${quotedConcurrentSchema}.afilli_wallet_ledger
      WHERE user_id=$1 AND entry_type='daily_reward' GROUP BY local_day ORDER BY local_day`, [concurrentUserId]);
    assert.deepEqual(countsByDay.rows.map((row) => row.count), [1, 1],
      'There must be at most one reward ledger entry for each Istanbul date.');
    const finalBalance = await pool.query(`SELECT balance FROM ${quotedConcurrentSchema}.afilli_wallets WHERE user_id=$1`,
      [concurrentUserId]);
    assert.equal(finalBalance.rows[0].balance, 2);
  } finally {
    // Release the first transaction before awaiting a possibly blocked second claim.
    // Otherwise an assertion failure above could leave cleanup waiting on its own lock.
    if (firstTransactionOpen) {
      await firstClient.query('ROLLBACK');
      firstTransactionOpen = false;
    }
    await Promise.all(waitingClaims.map((claim) => claim.catch(() => {})));
    for (const [index, waitingClient] of waitingClients.entries()) {
      if (waitingTransactionsOpen[index]) await waitingClient.query('ROLLBACK');
      waitingClient.release();
    }
    firstClient.release();
    if (concurrentSchemaCreated) await pool.query(`DROP SCHEMA ${quotedConcurrentSchema} CASCADE`);
  }
}

async function verifyFailedLedgerWriteRollsBack() {
  const rollbackSchema = `wallet_reward_rollback_${randomUUID().replaceAll('-', '')}`;
  const quotedRollbackSchema = `"${rollbackSchema}"`;
  const rollbackUserId = `wallet-reward-rollback-${randomUUID()}`;
  let schemaCreated = false;

  try {
    await pool.query(`CREATE SCHEMA ${quotedRollbackSchema}`);
    schemaCreated = true;
    await pool.query(`CREATE TABLE ${quotedRollbackSchema}.wallet_test_clock (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      instant timestamptz NOT NULL
    )`);
    await pool.query(`CREATE FUNCTION ${quotedRollbackSchema}.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql STABLE AS $$
        SELECT instant FROM ${quotedRollbackSchema}.wallet_test_clock WHERE singleton
      $$`);
    await pool.query(`CREATE TABLE ${quotedRollbackSchema}.community_users (
      id text PRIMARY KEY,
      nickname text NOT NULL
    )`);
    await pool.query(`CREATE TABLE ${quotedRollbackSchema}.afilli_wallets (
      user_id text PRIMARY KEY REFERENCES ${quotedRollbackSchema}.community_users(id) ON DELETE CASCADE,
      balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE TABLE ${quotedRollbackSchema}.afilli_wallet_ledger (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id text NOT NULL REFERENCES ${quotedRollbackSchema}.community_users(id) ON DELETE CASCADE,
      entry_type text NOT NULL,
      delta integer NOT NULL,
      balance_after integer NOT NULL,
      local_day date,
      idempotency_key text NOT NULL,
      description text NOT NULL,
      CONSTRAINT wallet_rollback_owner_key UNIQUE (user_id,idempotency_key)
    )`);
    await pool.query(`CREATE UNIQUE INDEX wallet_rollback_daily_once
      ON ${quotedRollbackSchema}.afilli_wallet_ledger(user_id,local_day)
      WHERE entry_type='daily_reward'`);
    await pool.query(`CREATE TABLE ${quotedRollbackSchema}.wallet_test_failure (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      fail_ledger_insert boolean NOT NULL
    )`);
    await pool.query(`CREATE FUNCTION ${quotedRollbackSchema}.reject_reward_ledger_insert() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.entry_type='daily_reward' AND
          (SELECT fail_ledger_insert FROM ${quotedRollbackSchema}.wallet_test_failure WHERE singleton)
        THEN
          RAISE EXCEPTION 'synthetic daily reward ledger failure';
        END IF;
        RETURN NEW;
      END;
      $$`);
    await pool.query(`CREATE TRIGGER wallet_rollback_fail_ledger
      BEFORE INSERT ON ${quotedRollbackSchema}.afilli_wallet_ledger
      FOR EACH ROW EXECUTE FUNCTION ${quotedRollbackSchema}.reject_reward_ledger_insert()`);

    await pool.query(`INSERT INTO ${quotedRollbackSchema}.wallet_test_clock(singleton,instant)
      VALUES(true,'2026-05-14T20:59:59.999Z')`);
    await pool.query(`INSERT INTO ${quotedRollbackSchema}.community_users(id,nickname)
      VALUES($1,'Synthetic rollback fixture')`, [rollbackUserId]);
    await pool.query(`INSERT INTO ${quotedRollbackSchema}.afilli_wallets(user_id,balance)
      VALUES($1,0)`, [rollbackUserId]);
    await pool.query(`INSERT INTO ${quotedRollbackSchema}.wallet_test_failure(singleton,fail_ledger_insert)
      VALUES(true,true)`);

    await assert.rejects(
      transaction(async (db) => {
        await db.query(`SET LOCAL search_path TO ${quotedRollbackSchema},pg_catalog,public`);
        return claimDailyRewardInTransaction(rollbackUserId, db);
      }),
      /synthetic daily reward ledger failure/,
      'The injected ledger failure must abort the reward transaction.',
    );

    const afterFailure = await pool.query(`SELECT
        (SELECT balance FROM ${quotedRollbackSchema}.afilli_wallets WHERE user_id=$1) AS balance,
        (SELECT count(*)::int FROM ${quotedRollbackSchema}.afilli_wallet_ledger WHERE user_id=$1) AS ledger_count`,
    [rollbackUserId]);
    assert.deepEqual(afterFailure.rows[0], { balance: 0, ledger_count: 0 },
      'The wallet increment and failed ledger insert must both roll back.');

    await pool.query(`UPDATE ${quotedRollbackSchema}.wallet_test_failure
      SET fail_ledger_insert=false WHERE singleton`);
    const retry = await transaction(async (db) => {
      await db.query(`SET LOCAL search_path TO ${quotedRollbackSchema},pg_catalog,public`);
      return claimDailyRewardInTransaction(rollbackUserId, db);
    });
    assert.deepEqual(
      { day: retry.dailyRewardDay, awarded: retry.awarded, balance: retry.balance },
      { day: '2026-05-14', awarded: 1, balance: 1 },
      'A retry after the fault is cleared must award exactly one point.',
    );

    const replay = await transaction(async (db) => {
      await db.query(`SET LOCAL search_path TO ${quotedRollbackSchema},pg_catalog,public`);
      return claimDailyRewardInTransaction(rollbackUserId, db);
    });
    assert.deepEqual(
      { awarded: replay.awarded, balance: replay.balance, replayed: replay.replayed },
      { awarded: 0, balance: 1, replayed: true },
      'A second retry on the same Istanbul day must not award another point.',
    );
    const finalState = await pool.query(`SELECT
        (SELECT balance FROM ${quotedRollbackSchema}.afilli_wallets WHERE user_id=$1) AS balance,
        (SELECT count(*)::int FROM ${quotedRollbackSchema}.afilli_wallet_ledger WHERE user_id=$1) AS ledger_count`,
    [rollbackUserId]);
    assert.deepEqual(finalState.rows[0], { balance: 1, ledger_count: 1 });
    const ledger = await pool.query(`SELECT entry_type AS "entryType",delta,balance_after AS "balanceAfter",
        to_char(local_day,'YYYY-MM-DD') AS day
      FROM ${quotedRollbackSchema}.afilli_wallet_ledger WHERE user_id=$1`, [rollbackUserId]);
    assert.deepEqual(ledger.rows, [
      { entryType: 'daily_reward', delta: 1, balanceAfter: 1, day: '2026-05-14' },
    ]);
  } finally {
    if (schemaCreated) await pool.query(`DROP SCHEMA ${quotedRollbackSchema} CASCADE`);
  }
}

async function verifyIndependentWalletClaims() {
  const isolationSchema = `wallet_user_isolation_${randomUUID().replaceAll('-', '')}`;
  const quotedIsolationSchema = `"${isolationSchema}"`;
  const lockedUserId = `wallet-user-locked-${randomUUID()}`;
  const independentUserId = `wallet-user-independent-${randomUUID()}`;
  const lockClient = await pool.connect();
  const blockedClient = await pool.connect();
  const independentClient = await pool.connect();
  let schemaCreated = false;
  let lockTransactionOpen = false;
  let blockedTransactionOpen = false;
  let independentTransactionOpen = false;
  let blockedClaim = null;
  let independentClaim = null;

  try {
    await pool.query(`CREATE SCHEMA ${quotedIsolationSchema}`);
    schemaCreated = true;
    await pool.query(`CREATE TABLE ${quotedIsolationSchema}.wallet_test_clock (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      instant timestamptz NOT NULL
    )`);
    await pool.query(`CREATE FUNCTION ${quotedIsolationSchema}.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql STABLE AS $$
        SELECT instant FROM ${quotedIsolationSchema}.wallet_test_clock WHERE singleton
      $$`);
    await pool.query(`CREATE TABLE ${quotedIsolationSchema}.community_users (
      id text PRIMARY KEY,
      nickname text NOT NULL
    )`);
    await pool.query(`CREATE TABLE ${quotedIsolationSchema}.afilli_wallets (
      user_id text PRIMARY KEY REFERENCES ${quotedIsolationSchema}.community_users(id) ON DELETE CASCADE,
      balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE TABLE ${quotedIsolationSchema}.afilli_wallet_ledger (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id text NOT NULL REFERENCES ${quotedIsolationSchema}.community_users(id) ON DELETE CASCADE,
      entry_type text NOT NULL,
      delta integer NOT NULL,
      balance_after integer NOT NULL,
      local_day date,
      idempotency_key text NOT NULL,
      description text NOT NULL,
      CONSTRAINT wallet_isolation_owner_key UNIQUE (user_id,idempotency_key)
    )`);
    await pool.query(`CREATE UNIQUE INDEX wallet_isolation_daily_once
      ON ${quotedIsolationSchema}.afilli_wallet_ledger(user_id,local_day)
      WHERE entry_type='daily_reward'`);
    await pool.query(`INSERT INTO ${quotedIsolationSchema}.wallet_test_clock(singleton,instant)
      VALUES(true,'2026-05-14T21:00:00.001Z')`);
    await pool.query(`INSERT INTO ${quotedIsolationSchema}.community_users(id,nickname)
      VALUES($1,'Synthetic locked account'),($2,'Synthetic independent account')`,
    [lockedUserId, independentUserId]);
    await pool.query(`INSERT INTO ${quotedIsolationSchema}.afilli_wallets(user_id,balance)
      VALUES($1,0),($2,0)`, [lockedUserId, independentUserId]);

    await lockClient.query('BEGIN');
    lockTransactionOpen = true;
    await lockClient.query(`SET LOCAL search_path TO ${quotedIsolationSchema},pg_catalog,public`);
    await lockClient.query("SET LOCAL statement_timeout = '10000ms'");
    await lockClient.query(
      'SELECT balance FROM afilli_wallets WHERE user_id=$1 FOR UPDATE',
      [lockedUserId],
    );

    await blockedClient.query('BEGIN');
    blockedTransactionOpen = true;
    await blockedClient.query(`SET LOCAL search_path TO ${quotedIsolationSchema},pg_catalog,public`);
    await blockedClient.query("SET LOCAL statement_timeout = '10000ms'");
    blockedClaim = claimDailyRewardInTransaction(lockedUserId, blockedClient)
      .then((value) => ({ value }), (error) => ({ error }));

    const lockDeadline = Date.now() + 5000;
    let blockedOnWallet = false;
    while (Date.now() < lockDeadline) {
      const activity = await pool.query(
        'SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1',
        [blockedClient.processID],
      );
      if (activity.rows[0]?.wait_event_type === 'Lock') {
        blockedOnWallet = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(blockedOnWallet, true,
      'The first account claim must be waiting on its held wallet row lock.');

    await independentClient.query('BEGIN');
    independentTransactionOpen = true;
    await independentClient.query(`SET LOCAL search_path TO ${quotedIsolationSchema},pg_catalog,public`);
    await independentClient.query("SET LOCAL statement_timeout = '5000ms'");
    independentClaim = claimDailyRewardInTransaction(independentUserId, independentClient);
    let timeoutHandle;
    const independentResult = await Promise.race([
      independentClaim,
      new Promise((_, reject) => {
        timeoutHandle = setTimeout(
          () => reject(new Error('The independent account waited on another user’s wallet lock.')),
          3000,
        );
      }),
    ]).finally(() => clearTimeout(timeoutHandle));
    assert.deepEqual(
      { day: independentResult.dailyRewardDay, awarded: independentResult.awarded, balance: independentResult.balance },
      { day: '2026-05-15', awarded: 1, balance: 1 },
      'The second account must claim while the first account remains blocked.',
    );
    await independentClient.query('COMMIT');
    independentTransactionOpen = false;

    const firstAccountStateWhileLocked = await pool.query(`SELECT
        (SELECT balance FROM ${quotedIsolationSchema}.afilli_wallets WHERE user_id=$1) AS balance,
        (SELECT count(*)::int FROM ${quotedIsolationSchema}.afilli_wallet_ledger WHERE user_id=$1) AS ledger_count`,
    [lockedUserId]);
    assert.deepEqual(firstAccountStateWhileLocked.rows[0], { balance: 0, ledger_count: 0 });
    const secondAccountState = await pool.query(`SELECT
        (SELECT balance FROM ${quotedIsolationSchema}.afilli_wallets WHERE user_id=$1) AS balance,
        (SELECT count(*)::int FROM ${quotedIsolationSchema}.afilli_wallet_ledger WHERE user_id=$1) AS ledger_count`,
    [independentUserId]);
    assert.deepEqual(secondAccountState.rows[0], { balance: 1, ledger_count: 1 });

    await lockClient.query('COMMIT');
    lockTransactionOpen = false;
    const firstClaim = await blockedClaim;
    if (firstClaim.error) throw firstClaim.error;
    assert.deepEqual(
      { day: firstClaim.value.dailyRewardDay, awarded: firstClaim.value.awarded, balance: firstClaim.value.balance },
      { day: '2026-05-15', awarded: 1, balance: 1 },
      'The account that waited must still receive its own single reward.',
    );
    await blockedClient.query('COMMIT');
    blockedTransactionOpen = false;

    const finalState = await pool.query(`SELECT user_id AS "userId",balance,
        (SELECT count(*)::int FROM ${quotedIsolationSchema}.afilli_wallet_ledger l
          WHERE l.user_id=w.user_id AND l.entry_type='daily_reward') AS "ledgerCount"
      FROM ${quotedIsolationSchema}.afilli_wallets w
      WHERE user_id=ANY($1::text[]) ORDER BY user_id`,
    [[lockedUserId, independentUserId]]);
    assert.deepEqual(finalState.rows, [
      { userId: independentUserId, balance: 1, ledgerCount: 1 },
      { userId: lockedUserId, balance: 1, ledgerCount: 1 },
    ].sort((a, b) => a.userId.localeCompare(b.userId)));
  } finally {
    if (lockTransactionOpen) await lockClient.query('ROLLBACK');
    await Promise.all([
      blockedClaim?.then(() => {}, () => {}) ?? Promise.resolve(),
      independentClaim?.then(() => {}, () => {}) ?? Promise.resolve(),
    ]);
    if (blockedTransactionOpen) await blockedClient.query('ROLLBACK');
    if (independentTransactionOpen) await independentClient.query('ROLLBACK');
    lockClient.release();
    blockedClient.release();
    independentClient.release();
    if (schemaCreated) await pool.query(`DROP SCHEMA ${quotedIsolationSchema} CASCADE`);
  }
}

async function verifyConcurrentCosmeticPurchaseReplay() {
  const purchaseSchema = `wallet_purchase_race_${randomUUID().replaceAll('-', '')}`;
  const quotedPurchaseSchema = `"${purchaseSchema}"`;
  const purchaseUserId = `wallet-purchase-race-${randomUUID()}`;
  const idempotencyKey = `cosmetic-purchase-${randomUUID()}`;
  const item = itemById('profile_frame_gold');
  assert.ok(item, 'The synthetic purchase item must exist in the wallet catalog.');

  const firstClient = await pool.connect();
  const replayClient = await pool.connect();
  let schemaCreated = false;
  let firstTransactionOpen = false;
  let replayTransactionOpen = false;
  let replayAttempt;

  try {
    await pool.query(`CREATE SCHEMA ${quotedPurchaseSchema}`);
    schemaCreated = true;
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.community_users (
      id text PRIMARY KEY,
      nickname text NOT NULL
    )`);
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.afilli_wallets (
      user_id text PRIMARY KEY REFERENCES ${quotedPurchaseSchema}.community_users(id) ON DELETE CASCADE,
      balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.afilli_wallet_ledger (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id text NOT NULL REFERENCES ${quotedPurchaseSchema}.community_users(id) ON DELETE CASCADE,
      entry_type text NOT NULL,
      delta integer NOT NULL,
      balance_after integer NOT NULL,
      item_id text,
      idempotency_key text NOT NULL,
      description text NOT NULL,
      CONSTRAINT wallet_purchase_race_owner_key UNIQUE (user_id,idempotency_key)
    )`);
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.afilli_wallet_owned_items (
      user_id text NOT NULL REFERENCES ${quotedPurchaseSchema}.community_users(id) ON DELETE CASCADE,
      item_id text NOT NULL,
      source_ledger_id uuid NOT NULL REFERENCES ${quotedPurchaseSchema}.afilli_wallet_ledger(id) ON DELETE CASCADE,
      PRIMARY KEY (user_id,item_id)
    )`);
    await pool.query(`INSERT INTO ${quotedPurchaseSchema}.community_users(id,nickname)
      VALUES($1,'Synthetic cosmetic purchase race')`, [purchaseUserId]);
    await pool.query(`INSERT INTO ${quotedPurchaseSchema}.afilli_wallets(user_id,balance)
      VALUES($1,20)`, [purchaseUserId]);

    await firstClient.query('BEGIN');
    firstTransactionOpen = true;
    await firstClient.query(`SET LOCAL search_path TO ${quotedPurchaseSchema},pg_catalog,public`);
    const firstPurchase = await purchaseWalletItemInTransaction(
      purchaseUserId, item, idempotencyKey, firstClient,
    );
    assert.equal(firstPurchase.replayed, false);

    await replayClient.query('BEGIN');
    replayTransactionOpen = true;
    await replayClient.query(`SET LOCAL search_path TO ${quotedPurchaseSchema},pg_catalog,public`);
    replayAttempt = purchaseWalletItemInTransaction(
      purchaseUserId, item, idempotencyKey, replayClient,
    ).then((value) => ({ value }), (error) => ({ error }));

    const lockDeadline = Date.now() + 5000;
    let replayBlockedOnWallet = false;
    while (Date.now() < lockDeadline) {
      const activity = await pool.query(
        'SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1',
        [replayClient.processID],
      );
      if (activity.rows[0]?.wait_event_type === 'Lock') {
        replayBlockedOnWallet = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(replayBlockedOnWallet, true,
      'The duplicate purchase must wait on the wallet row held by the first transaction.');

    await firstClient.query('COMMIT');
    firstTransactionOpen = false;
    const replayOutcome = await replayAttempt;
    if (replayOutcome.error) throw replayOutcome.error;
    assert.equal(replayOutcome.value.replayed, true,
      'After the first purchase commits, the competing request must be a safe replay.');
    assert.equal(replayOutcome.value.balance, 20 - item.price);
    await replayClient.query('COMMIT');
    replayTransactionOpen = false;

    const finalState = await pool.query(`SELECT
        (SELECT balance FROM ${quotedPurchaseSchema}.afilli_wallets WHERE user_id=$1) AS balance,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_ledger
          WHERE user_id=$1 AND entry_type='purchase') AS purchase_count,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_ledger
          WHERE user_id=$1 AND idempotency_key=$2) AS idempotency_count,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_owned_items
          WHERE user_id=$1 AND item_id=$3) AS ownership_count`,
    [purchaseUserId, idempotencyKey, item.id]);
    assert.deepEqual(finalState.rows[0], {
      balance: 20 - item.price,
      purchase_count: 1,
      idempotency_count: 1,
      ownership_count: 1,
    }, 'The concurrent replay must create exactly one charge, ledger entry, and ownership record.');

    const linkedOwnership = await pool.query(`SELECT o.source_ledger_id AS "ledgerId",l.delta,l.item_id AS "itemId"
      FROM ${quotedPurchaseSchema}.afilli_wallet_owned_items o
      JOIN ${quotedPurchaseSchema}.afilli_wallet_ledger l ON l.id=o.source_ledger_id
      WHERE o.user_id=$1 AND o.item_id=$2`, [purchaseUserId, item.id]);
    assert.equal(linkedOwnership.rows.length, 1);
    assert.equal(linkedOwnership.rows[0].delta, -item.price);
    assert.equal(linkedOwnership.rows[0].itemId, item.id);
    assert.ok(linkedOwnership.rows[0]?.ledgerId,
      'The single ownership record must reference the single purchase ledger entry.');
  } finally {
    if (firstTransactionOpen) await firstClient.query('ROLLBACK');
    await replayAttempt?.then(() => {}, () => {});
    if (replayTransactionOpen) await replayClient.query('ROLLBACK');
    firstClient.release();
    replayClient.release();
    if (schemaCreated) await pool.query(`DROP SCHEMA ${quotedPurchaseSchema} CASCADE`);
  }
}

async function verifyConcurrentSameCosmeticDifferentKeys() {
  const purchaseSchema = `wallet_same_cosmetic_race_${randomUUID().replaceAll('-', '')}`;
  const quotedPurchaseSchema = `"${purchaseSchema}"`;
  const purchaseUserId = `wallet-same-cosmetic-${randomUUID()}`;
  const firstKey = `cosmetic-first-${randomUUID()}`;
  const secondKey = `cosmetic-second-${randomUUID()}`;
  const item = itemById('profile_frame_gold');
  assert.ok(item, 'The synthetic cosmetic must exist in the wallet catalog.');
  const initialBalance = item.price + 10;

  const firstClient = await pool.connect();
  const secondClient = await pool.connect();
  let schemaCreated = false;
  let firstTransactionOpen = false;
  let secondTransactionOpen = false;
  let secondAttempt;

  try {
    await pool.query(`CREATE SCHEMA ${quotedPurchaseSchema}`);
    schemaCreated = true;
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.community_users (
      id text PRIMARY KEY,
      nickname text NOT NULL
    )`);
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.afilli_wallets (
      user_id text PRIMARY KEY REFERENCES ${quotedPurchaseSchema}.community_users(id) ON DELETE CASCADE,
      balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.afilli_wallet_ledger (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id text NOT NULL REFERENCES ${quotedPurchaseSchema}.community_users(id) ON DELETE CASCADE,
      entry_type text NOT NULL,
      delta integer NOT NULL,
      balance_after integer NOT NULL,
      item_id text,
      idempotency_key text NOT NULL,
      description text NOT NULL,
      CONSTRAINT wallet_same_cosmetic_owner_key UNIQUE (user_id,idempotency_key)
    )`);
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.afilli_wallet_owned_items (
      user_id text NOT NULL REFERENCES ${quotedPurchaseSchema}.community_users(id) ON DELETE CASCADE,
      item_id text NOT NULL,
      source_ledger_id uuid NOT NULL REFERENCES ${quotedPurchaseSchema}.afilli_wallet_ledger(id) ON DELETE CASCADE,
      PRIMARY KEY (user_id,item_id)
    )`);
    await pool.query(`INSERT INTO ${quotedPurchaseSchema}.community_users(id,nickname)
      VALUES($1,'Synthetic concurrent same cosmetic')`, [purchaseUserId]);
    await pool.query(`INSERT INTO ${quotedPurchaseSchema}.afilli_wallets(user_id,balance)
      VALUES($1,$2)`, [purchaseUserId, initialBalance]);

    await firstClient.query('BEGIN');
    firstTransactionOpen = true;
    await firstClient.query(`SET LOCAL search_path TO ${quotedPurchaseSchema},pg_catalog,public`);
    const firstPurchase = await purchaseWalletItemInTransaction(
      purchaseUserId, item, firstKey, firstClient,
    );
    assert.equal(firstPurchase.replayed, false);
    assert.equal(firstPurchase.balance, initialBalance - item.price);

    await secondClient.query('BEGIN');
    secondTransactionOpen = true;
    await secondClient.query(`SET LOCAL search_path TO ${quotedPurchaseSchema},pg_catalog,public`);
    secondAttempt = purchaseWalletItemInTransaction(
      purchaseUserId, item, secondKey, secondClient,
    ).then((value) => ({ value }), (error) => ({ error }));

    const lockDeadline = Date.now() + 5000;
    let secondBlockedOnWallet = false;
    while (Date.now() < lockDeadline) {
      const activity = await pool.query(
        'SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1',
        [secondClient.processID],
      );
      if (activity.rows[0]?.wait_event_type === 'Lock') {
        secondBlockedOnWallet = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(secondBlockedOnWallet, true,
      'The second device request must wait while the first purchase owns the wallet lock.');

    await firstClient.query('COMMIT');
    firstTransactionOpen = false;
    const secondOutcome = await secondAttempt;
    assert.ok(secondOutcome.error, 'A different key must not permit buying an already-owned cosmetic.');
    assert.equal(secondOutcome.error.status, 409);
    assert.equal(secondOutcome.error.code, 'ALREADY_OWNED');
    await secondClient.query('ROLLBACK');
    secondTransactionOpen = false;

    const finalState = await pool.query(`SELECT
        (SELECT balance FROM ${quotedPurchaseSchema}.afilli_wallets WHERE user_id=$1) AS balance,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_ledger
          WHERE user_id=$1 AND entry_type='purchase') AS purchase_count,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_ledger
          WHERE user_id=$1 AND idempotency_key=ANY($2::text[])) AS request_key_count,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_owned_items
          WHERE user_id=$1 AND item_id=$3) AS ownership_count,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_owned_items o
          JOIN ${quotedPurchaseSchema}.afilli_wallet_ledger l ON l.id=o.source_ledger_id
          WHERE o.user_id=$1 AND o.item_id=$3 AND l.idempotency_key=$4) AS linked_count`,
    [purchaseUserId, [firstKey, secondKey], item.id, firstKey]);
    assert.deepEqual(finalState.rows[0], {
      balance: initialBalance - item.price,
      purchase_count: 1,
      request_key_count: 1,
      ownership_count: 1,
      linked_count: 1,
    }, 'The duplicate ownership attempt must not charge, record, or grant the item a second time.');
  } finally {
    if (firstTransactionOpen) await firstClient.query('ROLLBACK');
    await secondAttempt?.then(() => {}, () => {});
    if (secondTransactionOpen) await secondClient.query('ROLLBACK');
    firstClient.release();
    secondClient.release();
    if (schemaCreated) await pool.query(`DROP SCHEMA ${quotedPurchaseSchema} CASCADE`);
  }
}

async function verifyConcurrentIdempotencyKeyCannotSwitchProducts() {
  const purchaseSchema = `wallet_key_product_race_${randomUUID().replaceAll('-', '')}`;
  const quotedPurchaseSchema = `"${purchaseSchema}"`;
  const purchaseUserId = `wallet-key-product-${randomUUID()}`;
  const idempotencyKey = `single-product-key-${randomUUID()}`;
  const firstItem = itemById('profile_frame_rose');
  const secondItem = itemById('profile_background_linen');
  assert.ok(firstItem && secondItem && firstItem.id !== secondItem.id,
    'The synthetic purchases must refer to two different catalog products.');
  const initialBalance = firstItem.price + secondItem.price + 10;

  const firstClient = await pool.connect();
  const secondClient = await pool.connect();
  let schemaCreated = false;
  let firstTransactionOpen = false;
  let secondTransactionOpen = false;
  let secondAttempt;

  try {
    await pool.query(`CREATE SCHEMA ${quotedPurchaseSchema}`);
    schemaCreated = true;
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.community_users (
      id text PRIMARY KEY,
      nickname text NOT NULL
    )`);
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.afilli_wallets (
      user_id text PRIMARY KEY REFERENCES ${quotedPurchaseSchema}.community_users(id) ON DELETE CASCADE,
      balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.afilli_wallet_ledger (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id text NOT NULL REFERENCES ${quotedPurchaseSchema}.community_users(id) ON DELETE CASCADE,
      entry_type text NOT NULL,
      delta integer NOT NULL,
      balance_after integer NOT NULL,
      item_id text,
      idempotency_key text NOT NULL,
      description text NOT NULL,
      CONSTRAINT wallet_key_product_owner_key UNIQUE (user_id,idempotency_key)
    )`);
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.afilli_wallet_owned_items (
      user_id text NOT NULL REFERENCES ${quotedPurchaseSchema}.community_users(id) ON DELETE CASCADE,
      item_id text NOT NULL,
      source_ledger_id uuid NOT NULL REFERENCES ${quotedPurchaseSchema}.afilli_wallet_ledger(id) ON DELETE CASCADE,
      PRIMARY KEY (user_id,item_id)
    )`);
    await pool.query(`INSERT INTO ${quotedPurchaseSchema}.community_users(id,nickname)
      VALUES($1,'Synthetic concurrent key product mismatch')`, [purchaseUserId]);
    await pool.query(`INSERT INTO ${quotedPurchaseSchema}.afilli_wallets(user_id,balance)
      VALUES($1,$2)`, [purchaseUserId, initialBalance]);

    await firstClient.query('BEGIN');
    firstTransactionOpen = true;
    await firstClient.query(`SET LOCAL search_path TO ${quotedPurchaseSchema},pg_catalog,public`);
    const firstPurchase = await purchaseWalletItemInTransaction(
      purchaseUserId, firstItem, idempotencyKey, firstClient,
    );
    assert.equal(firstPurchase.replayed, false);

    await secondClient.query('BEGIN');
    secondTransactionOpen = true;
    await secondClient.query(`SET LOCAL search_path TO ${quotedPurchaseSchema},pg_catalog,public`);
    secondAttempt = purchaseWalletItemInTransaction(
      purchaseUserId, secondItem, idempotencyKey, secondClient,
    ).then((value) => ({ value }), (error) => ({ error }));

    const lockDeadline = Date.now() + 5000;
    let secondBlockedOnWallet = false;
    while (Date.now() < lockDeadline) {
      const activity = await pool.query(
        'SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1',
        [secondClient.processID],
      );
      if (activity.rows[0]?.wait_event_type === 'Lock') {
        secondBlockedOnWallet = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(secondBlockedOnWallet, true,
      'The competing product request must wait until the first use of the key commits.');

    await firstClient.query('COMMIT');
    firstTransactionOpen = false;
    const secondOutcome = await secondAttempt;
    assert.ok(secondOutcome.error, 'The same key must not identify a second product purchase.');
    assert.equal(secondOutcome.error.status, 409);
    assert.equal(secondOutcome.error.message, 'Bu tekrar kimliği başka bir işlemde kullanılmış.');
    await secondClient.query('ROLLBACK');
    secondTransactionOpen = false;

    const finalState = await pool.query(`SELECT
        (SELECT balance FROM ${quotedPurchaseSchema}.afilli_wallets WHERE user_id=$1) AS balance,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_ledger
          WHERE user_id=$1 AND entry_type='purchase') AS purchase_count,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_ledger
          WHERE user_id=$1 AND idempotency_key=$2) AS key_count,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_owned_items
          WHERE user_id=$1) AS ownership_count,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_ledger
          WHERE user_id=$1 AND item_id=$3) AS first_item_count,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_ledger
          WHERE user_id=$1 AND item_id=$4) AS second_item_count`,
    [purchaseUserId, idempotencyKey, firstItem.id, secondItem.id]);
    assert.deepEqual(finalState.rows[0], {
      balance: initialBalance - firstItem.price,
      purchase_count: 1,
      key_count: 1,
      ownership_count: 1,
      first_item_count: 1,
      second_item_count: 0,
    }, 'The mismatch must not charge for or record the second product.');
    const ownedItems = await pool.query(`SELECT item_id AS "itemId"
      FROM ${quotedPurchaseSchema}.afilli_wallet_owned_items WHERE user_id=$1`, [purchaseUserId]);
    assert.deepEqual(ownedItems.rows, [{ itemId: firstItem.id }]);
  } finally {
    if (firstTransactionOpen) await firstClient.query('ROLLBACK');
    await secondAttempt?.then(() => {}, () => {});
    if (secondTransactionOpen) await secondClient.query('ROLLBACK');
    firstClient.release();
    secondClient.release();
    if (schemaCreated) await pool.query(`DROP SCHEMA ${quotedPurchaseSchema} CASCADE`);
  }
}

async function verifyConcurrentDifferentCosmeticPurchasesCannotOverspend() {
  const purchaseSchema = `wallet_purchase_balance_${randomUUID().replaceAll('-', '')}`;
  const quotedPurchaseSchema = `"${purchaseSchema}"`;
  const purchaseUserId = `wallet-purchase-balance-${randomUUID()}`;
  const roseKey = `purchase-rose-${randomUUID()}`;
  const goldKey = `purchase-gold-${randomUUID()}`;
  const roseItem = itemById('profile_frame_rose');
  const goldItem = itemById('profile_frame_gold');
  assert.ok(roseItem && goldItem, 'Both synthetic cosmetic items must exist in the wallet catalog.');
  assert.ok(roseItem.price > goldItem.price);
  const initialBalance = roseItem.price;

  const roseClient = await pool.connect();
  const goldClient = await pool.connect();
  let schemaCreated = false;
  let roseTransactionOpen = false;
  let goldTransactionOpen = false;
  let goldAttempt;

  try {
    await pool.query(`CREATE SCHEMA ${quotedPurchaseSchema}`);
    schemaCreated = true;
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.community_users (
      id text PRIMARY KEY,
      nickname text NOT NULL
    )`);
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.afilli_wallets (
      user_id text PRIMARY KEY REFERENCES ${quotedPurchaseSchema}.community_users(id) ON DELETE CASCADE,
      balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.afilli_wallet_ledger (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id text NOT NULL REFERENCES ${quotedPurchaseSchema}.community_users(id) ON DELETE CASCADE,
      entry_type text NOT NULL,
      delta integer NOT NULL,
      balance_after integer NOT NULL,
      item_id text,
      idempotency_key text NOT NULL,
      description text NOT NULL,
      CONSTRAINT wallet_purchase_balance_owner_key UNIQUE (user_id,idempotency_key)
    )`);
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.afilli_wallet_owned_items (
      user_id text NOT NULL REFERENCES ${quotedPurchaseSchema}.community_users(id) ON DELETE CASCADE,
      item_id text NOT NULL,
      source_ledger_id uuid NOT NULL REFERENCES ${quotedPurchaseSchema}.afilli_wallet_ledger(id) ON DELETE CASCADE,
      PRIMARY KEY (user_id,item_id)
    )`);
    await pool.query(`INSERT INTO ${quotedPurchaseSchema}.community_users(id,nickname)
      VALUES($1,'Synthetic competing cosmetic purchases')`, [purchaseUserId]);
    await pool.query(`INSERT INTO ${quotedPurchaseSchema}.afilli_wallets(user_id,balance)
      VALUES($1,$2)`, [purchaseUserId, initialBalance]);

    await roseClient.query('BEGIN');
    roseTransactionOpen = true;
    await roseClient.query(`SET LOCAL search_path TO ${quotedPurchaseSchema},pg_catalog,public`);
    const rosePurchase = await purchaseWalletItemInTransaction(
      purchaseUserId, roseItem, roseKey, roseClient,
    );
    assert.equal(rosePurchase.replayed, false);
    assert.equal(rosePurchase.balance, 0);

    await goldClient.query('BEGIN');
    goldTransactionOpen = true;
    await goldClient.query(`SET LOCAL search_path TO ${quotedPurchaseSchema},pg_catalog,public`);
    goldAttempt = purchaseWalletItemInTransaction(
      purchaseUserId, goldItem, goldKey, goldClient,
    ).then((value) => ({ value }), (error) => ({ error }));

    const lockDeadline = Date.now() + 5000;
    let goldBlockedOnWallet = false;
    while (Date.now() < lockDeadline) {
      const activity = await pool.query(
        'SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1',
        [goldClient.processID],
      );
      if (activity.rows[0]?.wait_event_type === 'Lock') {
        goldBlockedOnWallet = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(goldBlockedOnWallet, true,
      'The second distinct product purchase must wait for the first wallet transaction.');

    await roseClient.query('COMMIT');
    roseTransactionOpen = false;
    const goldOutcome = await goldAttempt;
    assert.ok(goldOutcome.error, 'The second product must fail when the remaining balance is insufficient.');
    assert.equal(goldOutcome.error.status, 409);
    assert.equal(goldOutcome.error.code, 'INSUFFICIENT_AFFILLI');
    await goldClient.query('ROLLBACK');
    goldTransactionOpen = false;

    const finalState = await pool.query(`SELECT
        (SELECT balance FROM ${quotedPurchaseSchema}.afilli_wallets WHERE user_id=$1) AS balance,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_ledger
          WHERE user_id=$1 AND entry_type='purchase') AS purchase_count,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_ledger
          WHERE user_id=$1 AND idempotency_key=ANY($2::text[])) AS requested_key_count,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_owned_items
          WHERE user_id=$1) AS ownership_count,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_owned_items o
          JOIN ${quotedPurchaseSchema}.afilli_wallet_ledger l ON l.id=o.source_ledger_id
          WHERE o.user_id=$1 AND l.entry_type='purchase' AND l.delta=-${roseItem.price}) AS linked_purchase_count`,
    [purchaseUserId, [roseKey, goldKey]]);
    assert.deepEqual(finalState.rows[0], {
      balance: 0,
      purchase_count: 1,
      requested_key_count: 1,
      ownership_count: 1,
      linked_purchase_count: 1,
    }, 'Only the affordable cosmetic may debit the wallet, create a ledger entry, and grant ownership.');

    const purchasedItems = await pool.query(`SELECT item_id AS "itemId"
      FROM ${quotedPurchaseSchema}.afilli_wallet_owned_items WHERE user_id=$1`, [purchaseUserId]);
    assert.deepEqual(purchasedItems.rows, [{ itemId: roseItem.id }]);
    assert.ok(finalState.rows[0].balance >= 0);
  } finally {
    if (roseTransactionOpen) await roseClient.query('ROLLBACK');
    await goldAttempt?.then(() => {}, () => {});
    if (goldTransactionOpen) await goldClient.query('ROLLBACK');
    roseClient.release();
    goldClient.release();
    if (schemaCreated) await pool.query(`DROP SCHEMA ${quotedPurchaseSchema} CASCADE`);
  }
}

async function verifyDifferentUsersPurchaseIndependently() {
  const purchaseSchema = `wallet_purchase_independent_${randomUUID().replaceAll('-', '')}`;
  const quotedPurchaseSchema = `"${purchaseSchema}"`;
  const firstUserId = `wallet-purchase-first-${randomUUID()}`;
  const secondUserId = `wallet-purchase-second-${randomUUID()}`;
  const sharedKey = `shared-purchase-key-${randomUUID()}`;
  const firstItem = itemById('profile_background_linen');
  const secondItem = itemById('username_color_gold');
  assert.ok(firstItem && secondItem, 'Each synthetic account must have a valid cosmetic to purchase.');
  const firstBalance = firstItem.price + 4;
  const secondBalance = secondItem.price + 6;

  const firstClient = await pool.connect();
  const secondClient = await pool.connect();
  let schemaCreated = false;
  let firstTransactionOpen = false;
  let secondTransactionOpen = false;
  let secondPurchaseAttempt;

  try {
    await pool.query(`CREATE SCHEMA ${quotedPurchaseSchema}`);
    schemaCreated = true;
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.community_users (
      id text PRIMARY KEY,
      nickname text NOT NULL
    )`);
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.afilli_wallets (
      user_id text PRIMARY KEY REFERENCES ${quotedPurchaseSchema}.community_users(id) ON DELETE CASCADE,
      balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.afilli_wallet_ledger (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id text NOT NULL REFERENCES ${quotedPurchaseSchema}.community_users(id) ON DELETE CASCADE,
      entry_type text NOT NULL,
      delta integer NOT NULL,
      balance_after integer NOT NULL,
      item_id text,
      idempotency_key text NOT NULL,
      description text NOT NULL,
      CONSTRAINT wallet_purchase_independent_owner_key UNIQUE (user_id,idempotency_key)
    )`);
    await pool.query(`CREATE TABLE ${quotedPurchaseSchema}.afilli_wallet_owned_items (
      user_id text NOT NULL REFERENCES ${quotedPurchaseSchema}.community_users(id) ON DELETE CASCADE,
      item_id text NOT NULL,
      source_ledger_id uuid NOT NULL REFERENCES ${quotedPurchaseSchema}.afilli_wallet_ledger(id) ON DELETE CASCADE,
      PRIMARY KEY (user_id,item_id)
    )`);
    await pool.query(`INSERT INTO ${quotedPurchaseSchema}.community_users(id,nickname)
      VALUES($1,'Synthetic independent buyer one'),($2,'Synthetic independent buyer two')`,
    [firstUserId, secondUserId]);
    await pool.query(`INSERT INTO ${quotedPurchaseSchema}.afilli_wallets(user_id,balance)
      VALUES($1,$3),($2,$4)`, [firstUserId, secondUserId, firstBalance, secondBalance]);

    await firstClient.query('BEGIN');
    firstTransactionOpen = true;
    await firstClient.query(`SET LOCAL search_path TO ${quotedPurchaseSchema},pg_catalog,public`);
    const firstPurchase = await purchaseWalletItemInTransaction(
      firstUserId, firstItem, sharedKey, firstClient,
    );
    assert.equal(firstPurchase.replayed, false);
    assert.equal(firstPurchase.balance, firstBalance - firstItem.price);

    // Keep the first account's wallet row locked while the second account purchases.
    await secondClient.query('BEGIN');
    secondTransactionOpen = true;
    await secondClient.query(`SET LOCAL search_path TO ${quotedPurchaseSchema},pg_catalog,public`);
    let timeoutHandle;
    secondPurchaseAttempt = purchaseWalletItemInTransaction(
      secondUserId, secondItem, sharedKey, secondClient,
    );
    const secondPurchase = await Promise.race([
      secondPurchaseAttempt,
      new Promise((_, reject) => {
        timeoutHandle = setTimeout(
          () => reject(new Error('A different account waited on the first account’s wallet lock.')),
          3000,
        );
      }),
    ]).finally(() => clearTimeout(timeoutHandle));
    assert.equal(secondPurchase.replayed, false);
    assert.equal(secondPurchase.balance, secondBalance - secondItem.price);
    await secondClient.query('COMMIT');
    secondTransactionOpen = false;

    const firstUserWhileLocked = await pool.query(`SELECT
        (SELECT balance FROM ${quotedPurchaseSchema}.afilli_wallets WHERE user_id=$1) AS balance,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_ledger WHERE user_id=$1) AS ledger_count,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_owned_items WHERE user_id=$1) AS ownership_count`,
    [firstUserId]);
    assert.deepEqual(firstUserWhileLocked.rows[0], {
      balance: firstBalance,
      ledger_count: 0,
      ownership_count: 0,
    }, 'The held first purchase remains uncommitted while the other user finishes.');
    const secondUserAfterPurchase = await pool.query(`SELECT
        (SELECT balance FROM ${quotedPurchaseSchema}.afilli_wallets WHERE user_id=$1) AS balance,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_ledger
          WHERE user_id=$1 AND item_id=$2 AND idempotency_key=$3) AS ledger_count,
        (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_owned_items
          WHERE user_id=$1 AND item_id=$2) AS ownership_count`,
    [secondUserId, secondItem.id, sharedKey]);
    assert.deepEqual(secondUserAfterPurchase.rows[0], {
      balance: secondBalance - secondItem.price,
      ledger_count: 1,
      ownership_count: 1,
    });

    await firstClient.query('COMMIT');
    firstTransactionOpen = false;
    for (const [userId, item, originalBalance] of [
      [firstUserId, firstItem, firstBalance],
      [secondUserId, secondItem, secondBalance],
    ]) {
      const state = await pool.query(`SELECT
          (SELECT balance FROM ${quotedPurchaseSchema}.afilli_wallets WHERE user_id=$1) AS balance,
          (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_ledger
            WHERE user_id=$1 AND item_id=$2 AND idempotency_key=$3) AS ledger_count,
          (SELECT count(*)::int FROM ${quotedPurchaseSchema}.afilli_wallet_owned_items
            WHERE user_id=$1 AND item_id=$2) AS ownership_count`,
      [userId, item.id, sharedKey]);
      assert.deepEqual(state.rows[0], {
        balance: originalBalance - item.price,
        ledger_count: 1,
        ownership_count: 1,
      }, `User ${userId} must have only their own committed charge and cosmetic.`);
    }

    const sharedKeyLedger = await pool.query(`SELECT user_id AS "userId",item_id AS "itemId",delta
      FROM ${quotedPurchaseSchema}.afilli_wallet_ledger
      WHERE idempotency_key=$1 AND entry_type='purchase' ORDER BY user_id`, [sharedKey]);
    assert.deepEqual(sharedKeyLedger.rows, [
      { userId: firstUserId, itemId: firstItem.id, delta: -firstItem.price },
      { userId: secondUserId, itemId: secondItem.id, delta: -secondItem.price },
    ].sort((a, b) => a.userId.localeCompare(b.userId)),
    'A shared idempotency key must create one separate purchase per owner, without cross-account replay.');

    const allOwnership = await pool.query(`SELECT user_id AS "userId",item_id AS "itemId"
      FROM ${quotedPurchaseSchema}.afilli_wallet_owned_items ORDER BY user_id`);
    assert.deepEqual(allOwnership.rows, [
      { userId: firstUserId, itemId: firstItem.id },
      { userId: secondUserId, itemId: secondItem.id },
    ].sort((a, b) => a.userId.localeCompare(b.userId)));
  } finally {
    if (firstTransactionOpen) await firstClient.query('ROLLBACK');
    await secondPurchaseAttempt?.then(() => {}, () => {});
    if (secondTransactionOpen) await secondClient.query('ROLLBACK');
    firstClient.release();
    secondClient.release();
    if (schemaCreated) await pool.query(`DROP SCHEMA ${quotedPurchaseSchema} CASCADE`);
  }
}

async function verifyDailyRewardAndPurchaseInterleavings() {
  const fixtureSchema = `wallet_reward_purchase_${randomUUID().replaceAll('-', '')}`;
  const quotedFixtureSchema = `"${fixtureSchema}"`;
  const rewardFirstUserId = `wallet-reward-first-${randomUUID()}`;
  const purchaseFirstUserId = `wallet-purchase-first-${randomUUID()}`;
  const item = itemById('profile_frame_rose');
  assert.ok(item, 'The synthetic cosmetic item must exist in the wallet catalog.');
  const rewardDay = '2026-06-10';

  let schemaCreated = false;
  const userIds = [rewardFirstUserId, purchaseFirstUserId];

  try {
    await pool.query(`CREATE SCHEMA ${quotedFixtureSchema}`);
    schemaCreated = true;
    await pool.query(`CREATE TABLE ${quotedFixtureSchema}.wallet_test_clock (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      instant timestamptz NOT NULL
    )`);
    await pool.query(`CREATE FUNCTION ${quotedFixtureSchema}.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql STABLE AS $$
        SELECT instant FROM ${quotedFixtureSchema}.wallet_test_clock WHERE singleton
      $$`);
    await pool.query(`CREATE TABLE ${quotedFixtureSchema}.community_users (
      id text PRIMARY KEY,
      nickname text NOT NULL
    )`);
    await pool.query(`CREATE TABLE ${quotedFixtureSchema}.afilli_wallets (
      user_id text PRIMARY KEY REFERENCES ${quotedFixtureSchema}.community_users(id) ON DELETE CASCADE,
      balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE TABLE ${quotedFixtureSchema}.afilli_wallet_ledger (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id text NOT NULL REFERENCES ${quotedFixtureSchema}.community_users(id) ON DELETE CASCADE,
      entry_type text NOT NULL,
      delta integer NOT NULL,
      balance_after integer NOT NULL,
      item_id text,
      local_day date,
      idempotency_key text NOT NULL,
      description text NOT NULL,
      CONSTRAINT wallet_reward_purchase_owner_key UNIQUE (user_id,idempotency_key)
    )`);
    await pool.query(`CREATE UNIQUE INDEX wallet_reward_purchase_daily_once
      ON ${quotedFixtureSchema}.afilli_wallet_ledger(user_id,local_day)
      WHERE entry_type='daily_reward'`);
    await pool.query(`CREATE TABLE ${quotedFixtureSchema}.afilli_wallet_owned_items (
      user_id text NOT NULL REFERENCES ${quotedFixtureSchema}.community_users(id) ON DELETE CASCADE,
      item_id text NOT NULL,
      source_ledger_id uuid NOT NULL REFERENCES ${quotedFixtureSchema}.afilli_wallet_ledger(id) ON DELETE CASCADE,
      PRIMARY KEY (user_id,item_id)
    )`);
    await pool.query(`INSERT INTO ${quotedFixtureSchema}.wallet_test_clock(singleton,instant)
      VALUES(true,'2026-06-09T21:00:00.001Z')`);
    await pool.query(`INSERT INTO ${quotedFixtureSchema}.community_users(id,nickname)
      VALUES($1,'Synthetic reward then purchase'),($2,'Synthetic purchase then reward')`,
    userIds);
    await pool.query(`INSERT INTO ${quotedFixtureSchema}.afilli_wallets(user_id,balance)
      VALUES($1,$3),($2,$3)`, [rewardFirstUserId, purchaseFirstUserId, item.price]);

    const runInterleaving = async (userId, firstKind, secondKind) => {
      const firstClient = await pool.connect();
      const secondClient = await pool.connect();
      let firstTransactionOpen = false;
      let secondTransactionOpen = false;
      let secondAttempt;

      const execute = (kind, db, key) => kind === 'reward'
        ? claimDailyRewardInTransaction(userId, db)
        : purchaseWalletItemInTransaction(userId, item, key, db);

      try {
        await firstClient.query('BEGIN');
        firstTransactionOpen = true;
        await firstClient.query(`SET LOCAL search_path TO ${quotedFixtureSchema},pg_catalog,public`);
        const firstResult = await execute(firstKind, firstClient, `purchase-${firstKind}-${randomUUID()}`);
        if (firstKind === 'reward') assert.equal(firstResult.awarded, 1);
        else assert.equal(firstResult.replayed, false);

        await secondClient.query('BEGIN');
        secondTransactionOpen = true;
        await secondClient.query(`SET LOCAL search_path TO ${quotedFixtureSchema},pg_catalog,public`);
        secondAttempt = execute(secondKind, secondClient, `purchase-${secondKind}-${randomUUID()}`)
          .then((value) => ({ value }), (error) => ({ error }));

        const lockDeadline = Date.now() + 5000;
        let secondBlockedOnWallet = false;
        while (Date.now() < lockDeadline) {
          const activity = await pool.query(
            'SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1',
            [secondClient.processID],
          );
          if (activity.rows[0]?.wait_event_type === 'Lock') {
            secondBlockedOnWallet = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.equal(secondBlockedOnWallet, true,
          `The ${secondKind} operation must wait for the same user's first ${firstKind} operation.`);

        await firstClient.query('COMMIT');
        firstTransactionOpen = false;
        const secondOutcome = await secondAttempt;
        if (secondOutcome.error) throw secondOutcome.error;
        if (secondKind === 'reward') assert.equal(secondOutcome.value.awarded, 1);
        else assert.equal(secondOutcome.value.replayed, false);
        await secondClient.query('COMMIT');
        secondTransactionOpen = false;
      } finally {
        if (firstTransactionOpen) await firstClient.query('ROLLBACK');
        await secondAttempt?.then(() => {}, () => {});
        if (secondTransactionOpen) await secondClient.query('ROLLBACK');
        firstClient.release();
        secondClient.release();
      }
    };

    // Both operations can complete in either lock order because the starting balance
    // exactly covers the cosmetic; the reward remains available as the final balance.
    await runInterleaving(rewardFirstUserId, 'reward', 'purchase');
    await runInterleaving(purchaseFirstUserId, 'purchase', 'reward');

    for (const userId of userIds) {
      const result = await pool.query(`SELECT
          (SELECT balance FROM ${quotedFixtureSchema}.afilli_wallets WHERE user_id=$1) AS balance,
          (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallet_ledger
            WHERE user_id=$1 AND entry_type='daily_reward') AS reward_count,
          (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallet_ledger
            WHERE user_id=$1 AND entry_type='purchase' AND item_id=$2) AS purchase_count,
          (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallet_owned_items
            WHERE user_id=$1 AND item_id=$2) AS ownership_count,
          (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallet_owned_items o
            JOIN ${quotedFixtureSchema}.afilli_wallet_ledger l ON l.id=o.source_ledger_id
            WHERE o.user_id=$1 AND o.item_id=$2 AND l.entry_type='purchase') AS linked_count,
          (SELECT to_char(local_day,'YYYY-MM-DD') FROM ${quotedFixtureSchema}.afilli_wallet_ledger
            WHERE user_id=$1 AND entry_type='daily_reward') AS reward_day`,
      [userId, item.id]);
      assert.deepEqual(result.rows[0], {
        balance: 1,
        reward_count: 1,
        purchase_count: 1,
        ownership_count: 1,
        linked_count: 1,
        reward_day: rewardDay,
      }, `Reward and purchase must each apply once for ${userId}, independent of lock order.`);
    }

    const finalBalances = await pool.query(`SELECT user_id AS "userId",balance
      FROM ${quotedFixtureSchema}.afilli_wallets WHERE user_id=ANY($1::text[])`, [userIds]);
    assert.ok(finalBalances.rows.every((row) => row.balance >= 0));
  } finally {
    if (schemaCreated) await pool.query(`DROP SCHEMA ${quotedFixtureSchema} CASCADE`);
  }
}

async function verifyPurchaseAndAccountDeletionRaceLeavesNoOrphans() {
  const fixtureSchema = `wallet_delete_race_${randomUUID().replaceAll('-', '')}`;
  const quotedFixtureSchema = `"${fixtureSchema}"`;
  const purchaseFirstUserId = `wallet-delete-purchase-first-${randomUUID()}`;
  const deleteFirstUserId = `wallet-delete-first-${randomUUID()}`;
  const item = itemById('profile_frame_gold');
  assert.ok(item, 'The synthetic cosmetic must exist in the wallet catalog.');
  let schemaCreated = false;

  const assertUserDataRemoved = async (userId, message) => {
    const state = await pool.query(`SELECT
        (SELECT count(*)::int FROM ${quotedFixtureSchema}.community_users WHERE id=$1) AS user_count,
        (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallets WHERE user_id=$1) AS wallet_count,
        (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallet_ledger WHERE user_id=$1) AS ledger_count,
        (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallet_owned_items WHERE user_id=$1) AS ownership_count`,
    [userId]);
    assert.deepEqual(state.rows[0], {
      user_count: 0,
      wallet_count: 0,
      ledger_count: 0,
      ownership_count: 0,
    }, message);
  };

  try {
    await pool.query(`CREATE SCHEMA ${quotedFixtureSchema}`);
    schemaCreated = true;
    await pool.query(`CREATE TABLE ${quotedFixtureSchema}.community_users (
      id text PRIMARY KEY,
      nickname text NOT NULL
    )`);
    await pool.query(`CREATE TABLE ${quotedFixtureSchema}.afilli_wallets (
      user_id text PRIMARY KEY REFERENCES ${quotedFixtureSchema}.community_users(id) ON DELETE CASCADE,
      balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE TABLE ${quotedFixtureSchema}.afilli_wallet_ledger (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id text NOT NULL REFERENCES ${quotedFixtureSchema}.community_users(id) ON DELETE CASCADE,
      entry_type text NOT NULL,
      delta integer NOT NULL,
      balance_after integer NOT NULL,
      item_id text,
      local_day date,
      idempotency_key text NOT NULL,
      description text NOT NULL,
      CONSTRAINT wallet_delete_race_owner_key UNIQUE (user_id,idempotency_key)
    )`);
    await pool.query(`CREATE TABLE ${quotedFixtureSchema}.afilli_wallet_owned_items (
      user_id text NOT NULL REFERENCES ${quotedFixtureSchema}.community_users(id) ON DELETE CASCADE,
      item_id text NOT NULL,
      source_ledger_id uuid NOT NULL REFERENCES ${quotedFixtureSchema}.afilli_wallet_ledger(id) ON DELETE CASCADE,
      PRIMARY KEY (user_id,item_id)
    )`);
    await pool.query(`INSERT INTO ${quotedFixtureSchema}.community_users(id,nickname)
      VALUES($1,'Synthetic purchase before deletion'),($2,'Synthetic deletion before purchase')`,
    [purchaseFirstUserId, deleteFirstUserId]);
    await pool.query(`INSERT INTO ${quotedFixtureSchema}.afilli_wallets(user_id,balance)
      VALUES($1,10),($2,10)`, [purchaseFirstUserId, deleteFirstUserId]);

    // Purchase owns the wallet row first; deletion must wait, then cascade the committed purchase.
    {
      const purchaseClient = await pool.connect();
      const deleteClient = await pool.connect();
      let purchaseTransactionOpen = false;
      let deleteTransactionOpen = false;
      let deleteAttempt;
      try {
        await purchaseClient.query('BEGIN');
        purchaseTransactionOpen = true;
        await purchaseClient.query(`SET LOCAL search_path TO ${quotedFixtureSchema},pg_catalog,public`);
        const purchase = await purchaseWalletItemInTransaction(
          purchaseFirstUserId, item, `delete-race-purchase-first-${randomUUID()}`, purchaseClient,
        );
        assert.equal(purchase.replayed, false);

        await deleteClient.query('BEGIN');
        deleteTransactionOpen = true;
        await deleteClient.query(`SET LOCAL search_path TO ${quotedFixtureSchema},pg_catalog,public`);
        deleteAttempt = deleteClient.query(
          'DELETE FROM community_users WHERE id=$1', [purchaseFirstUserId],
        ).then((value) => ({ value }), (error) => ({ error }));

        const deadline = Date.now() + 5000;
        let deleteBlockedOnPurchase = false;
        while (Date.now() < deadline) {
          const activity = await pool.query(
            'SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1',
            [deleteClient.processID],
          );
          if (activity.rows[0]?.wait_event_type === 'Lock') {
            deleteBlockedOnPurchase = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.equal(deleteBlockedOnPurchase, true,
          'Account deletion must wait while the purchase transaction holds its wallet references.');

        await purchaseClient.query('COMMIT');
        purchaseTransactionOpen = false;
        const deletion = await deleteAttempt;
        if (deletion.error) throw deletion.error;
        assert.equal(deletion.value.rowCount, 1);
        await deleteClient.query('COMMIT');
        deleteTransactionOpen = false;
      } finally {
        if (purchaseTransactionOpen) await purchaseClient.query('ROLLBACK');
        await deleteAttempt?.then(() => {}, () => {});
        if (deleteTransactionOpen) await deleteClient.query('ROLLBACK');
        purchaseClient.release();
        deleteClient.release();
      }
      await assertUserDataRemoved(
        purchaseFirstUserId,
        'After a purchase commits before deletion, the cascading delete must remove the user, wallet, ledger, and ownership.',
      );
    }

    // Deletion wins the row first; a waiting purchase must fail safely after its owner disappears.
    {
      const deleteClient = await pool.connect();
      const purchaseClient = await pool.connect();
      let deleteTransactionOpen = false;
      let purchaseTransactionOpen = false;
      let purchaseAttempt;
      try {
        await deleteClient.query('BEGIN');
        deleteTransactionOpen = true;
        await deleteClient.query(`SET LOCAL search_path TO ${quotedFixtureSchema},pg_catalog,public`);
        const deletion = await deleteClient.query(
          'DELETE FROM community_users WHERE id=$1', [deleteFirstUserId],
        );
        assert.equal(deletion.rowCount, 1);

        await purchaseClient.query('BEGIN');
        purchaseTransactionOpen = true;
        await purchaseClient.query(`SET LOCAL search_path TO ${quotedFixtureSchema},pg_catalog,public`);
        let purchaseSettled = false;
        purchaseAttempt = purchaseWalletItemInTransaction(
          deleteFirstUserId, item, `delete-race-purchase-second-${randomUUID()}`, purchaseClient,
        ).then((value) => ({ value }), (error) => ({ error })).then((result) => {
          purchaseSettled = true;
          return result;
        });

        const deadline = Date.now() + 5000;
        let purchaseBlockedOnDeletion = false;
        while (Date.now() < deadline && !purchaseSettled) {
          const activity = await pool.query(
            'SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1',
            [purchaseClient.processID],
          );
          if (activity.rows[0]?.wait_event_type === 'Lock') {
            purchaseBlockedOnDeletion = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.ok(purchaseBlockedOnDeletion || purchaseSettled,
          'The competing purchase must either wait for deletion or fail before it can commit.');

        await deleteClient.query('COMMIT');
        deleteTransactionOpen = false;
        const purchaseOutcome = await purchaseAttempt;
        assert.ok(purchaseOutcome.error,
          'A purchase cannot succeed after the account deletion transaction has removed its owner.');
        await purchaseClient.query('ROLLBACK');
        purchaseTransactionOpen = false;
      } finally {
        if (deleteTransactionOpen) await deleteClient.query('ROLLBACK');
        await purchaseAttempt?.then(() => {}, () => {});
        if (purchaseTransactionOpen) await purchaseClient.query('ROLLBACK');
        deleteClient.release();
        purchaseClient.release();
      }
      await assertUserDataRemoved(
        deleteFirstUserId,
        'A purchase racing with an earlier account deletion must leave no user, wallet, ledger, or ownership rows.',
      );
    }
  } finally {
    if (schemaCreated) await pool.query(`DROP SCHEMA ${quotedFixtureSchema} CASCADE`);
  }
}

async function verifyFirstConcurrentPurchaseOnLegacyWallet() {
  const fixtureSchema = `wallet_legacy_first_purchase_${randomUUID().replaceAll('-', '')}`;
  const quotedFixtureSchema = `"${fixtureSchema}"`;
  const userId = `wallet-legacy-first-purchase-${randomUUID()}`;
  const idempotencyKey = `legacy-first-purchase-${randomUUID()}`;
  const item = itemById('profile_frame_gold');
  assert.ok(item && item.price === 1, 'The one-point synthetic cosmetic must exist in the wallet catalog.');
  let schemaCreated = false;

  const rewardClient = await pool.connect();
  const firstPurchaseClient = await pool.connect();
  const secondPurchaseClient = await pool.connect();
  let rewardTransactionOpen = false;
  let firstPurchaseTransactionOpen = false;
  let secondPurchaseTransactionOpen = false;
  let firstPurchaseAttempt;
  let secondPurchaseAttempt;

  try {
    await pool.query(`CREATE SCHEMA ${quotedFixtureSchema}`);
    schemaCreated = true;
    await pool.query(`CREATE TABLE ${quotedFixtureSchema}.wallet_test_clock (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      instant timestamptz NOT NULL
    )`);
    await pool.query(`CREATE FUNCTION ${quotedFixtureSchema}.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql STABLE AS $$
        SELECT instant FROM ${quotedFixtureSchema}.wallet_test_clock WHERE singleton
      $$`);
    await pool.query(`CREATE TABLE ${quotedFixtureSchema}.community_users (
      id text PRIMARY KEY,
      nickname text NOT NULL
    )`);
    await pool.query(`CREATE TABLE ${quotedFixtureSchema}.afilli_wallets (
      user_id text PRIMARY KEY REFERENCES ${quotedFixtureSchema}.community_users(id) ON DELETE CASCADE,
      balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE TABLE ${quotedFixtureSchema}.afilli_wallet_ledger (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id text NOT NULL REFERENCES ${quotedFixtureSchema}.community_users(id) ON DELETE CASCADE,
      entry_type text NOT NULL,
      delta integer NOT NULL,
      balance_after integer NOT NULL,
      item_id text,
      local_day date,
      idempotency_key text NOT NULL,
      description text NOT NULL,
      CONSTRAINT wallet_legacy_purchase_owner_key UNIQUE (user_id,idempotency_key)
    )`);
    await pool.query(`CREATE UNIQUE INDEX wallet_legacy_purchase_daily_once
      ON ${quotedFixtureSchema}.afilli_wallet_ledger(user_id,local_day)
      WHERE entry_type='daily_reward'`);
    await pool.query(`CREATE TABLE ${quotedFixtureSchema}.afilli_wallet_owned_items (
      user_id text NOT NULL REFERENCES ${quotedFixtureSchema}.community_users(id) ON DELETE CASCADE,
      item_id text NOT NULL,
      source_ledger_id uuid NOT NULL REFERENCES ${quotedFixtureSchema}.afilli_wallet_ledger(id) ON DELETE CASCADE,
      PRIMARY KEY (user_id,item_id)
    )`);
    await pool.query(`INSERT INTO ${quotedFixtureSchema}.wallet_test_clock(singleton,instant)
      VALUES(true,'2026-06-09T21:00:00.001Z')`);
    await pool.query(`INSERT INTO ${quotedFixtureSchema}.community_users(id,nickname)
      VALUES($1,'Synthetic legacy wallet account')`, [userId]);

    const beforeFirstClaim = await pool.query(
      `SELECT count(*)::int AS count FROM ${quotedFixtureSchema}.afilli_wallets WHERE user_id=$1`,
      [userId],
    );
    assert.equal(beforeFirstClaim.rows[0].count, 0,
      'The legacy account must start with no wallet row.');

    // The first legitimate Afilli award initializes the legacy wallet but remains
    // uncommitted, so both first-purchase requests race the same initial wallet insert.
    await rewardClient.query('BEGIN');
    rewardTransactionOpen = true;
    await rewardClient.query(`SET LOCAL search_path TO ${quotedFixtureSchema},pg_catalog,public`);
    const reward = await claimDailyRewardInTransaction(userId, rewardClient);
    assert.deepEqual(
      { dailyRewardDay: reward.dailyRewardDay, awarded: reward.awarded, balance: reward.balance },
      { dailyRewardDay: '2026-06-10', awarded: 1, balance: 1 },
    );

    await firstPurchaseClient.query('BEGIN');
    firstPurchaseTransactionOpen = true;
    await firstPurchaseClient.query(`SET LOCAL search_path TO ${quotedFixtureSchema},pg_catalog,public`);
    firstPurchaseAttempt = purchaseWalletItemInTransaction(
      userId, item, idempotencyKey, firstPurchaseClient,
    ).then((value) => ({ request: 'first', value }), (error) => ({ request: 'first', error }));

    await secondPurchaseClient.query('BEGIN');
    secondPurchaseTransactionOpen = true;
    await secondPurchaseClient.query(`SET LOCAL search_path TO ${quotedFixtureSchema},pg_catalog,public`);
    secondPurchaseAttempt = purchaseWalletItemInTransaction(
      userId, item, idempotencyKey, secondPurchaseClient,
    ).then((value) => ({ request: 'second', value }), (error) => ({ request: 'second', error }));

    const purchasePids = [firstPurchaseClient.processID, secondPurchaseClient.processID];
    const lockDeadline = Date.now() + 5000;
    let blockedPids = new Set();
    while (Date.now() < lockDeadline) {
      const activity = await pool.query(
        'SELECT pid,wait_event_type FROM pg_stat_activity WHERE pid=ANY($1::int[])',
        [purchasePids],
      );
      blockedPids = new Set(activity.rows
        .filter((row) => row.wait_event_type === 'Lock')
        .map((row) => row.pid));
      if (blockedPids.size === purchasePids.length) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(blockedPids.size, purchasePids.length,
      'Both purchase attempts must wait on the uncommitted initial wallet row.');

    await rewardClient.query('COMMIT');
    rewardTransactionOpen = false;
    const firstCompleted = await Promise.race([firstPurchaseAttempt, secondPurchaseAttempt]);
    if (firstCompleted.error) throw firstCompleted.error;
    assert.equal(firstCompleted.value.replayed, false,
      'The first request to complete must create the initial purchase.');
    assert.equal(firstCompleted.value.balance, 0);
    const firstCompletedClient = firstCompleted.request === 'first'
      ? firstPurchaseClient
      : secondPurchaseClient;
    await firstCompletedClient.query('COMMIT');
    if (firstCompleted.request === 'first') firstPurchaseTransactionOpen = false;
    else secondPurchaseTransactionOpen = false;

    const replayCompleted = await (firstCompleted.request === 'first'
      ? secondPurchaseAttempt
      : firstPurchaseAttempt);
    if (replayCompleted.error) throw replayCompleted.error;
    assert.equal(replayCompleted.value.replayed, true,
      'The competing request must safely replay the first purchase.');
    assert.equal(replayCompleted.value.balance, 0);
    const replayCompletedClient = firstCompleted.request === 'first'
      ? secondPurchaseClient
      : firstPurchaseClient;
    await replayCompletedClient.query('COMMIT');
    if (firstCompleted.request === 'first') secondPurchaseTransactionOpen = false;
    else firstPurchaseTransactionOpen = false;

    const finalState = await pool.query(`SELECT
        (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallets WHERE user_id=$1) AS wallet_count,
        (SELECT balance FROM ${quotedFixtureSchema}.afilli_wallets WHERE user_id=$1) AS balance,
        (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallet_ledger
          WHERE user_id=$1 AND entry_type='purchase') AS purchase_count,
        (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallet_ledger
          WHERE user_id=$1 AND entry_type='daily_reward') AS reward_count,
        (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallet_ledger
          WHERE user_id=$1 AND idempotency_key=$2 AND item_id=$3) AS idempotency_count,
        (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallet_owned_items
          WHERE user_id=$1 AND item_id=$3) AS ownership_count,
        (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallet_owned_items o
          JOIN ${quotedFixtureSchema}.afilli_wallet_ledger l ON l.id=o.source_ledger_id
          WHERE o.user_id=$1 AND o.item_id=$3 AND l.entry_type='purchase') AS linked_count`,
    [userId, idempotencyKey, item.id]);
    assert.deepEqual(finalState.rows[0], {
      wallet_count: 1,
      balance: 0,
      purchase_count: 1,
      reward_count: 1,
      idempotency_count: 1,
      ownership_count: 1,
      linked_count: 1,
    }, 'Concurrent first purchases must create one wallet, one charge ledger, and one ownership record.');
  } finally {
    if (rewardTransactionOpen) await rewardClient.query('ROLLBACK');
    await Promise.all([
      firstPurchaseAttempt?.then(() => {}, () => {}) ?? Promise.resolve(),
      secondPurchaseAttempt?.then(() => {}, () => {}) ?? Promise.resolve(),
    ]);
    if (firstPurchaseTransactionOpen) await firstPurchaseClient.query('ROLLBACK');
    if (secondPurchaseTransactionOpen) await secondPurchaseClient.query('ROLLBACK');
    rewardClient.release();
    firstPurchaseClient.release();
    secondPurchaseClient.release();
    if (schemaCreated) await pool.query(`DROP SCHEMA ${quotedFixtureSchema} CASCADE`);
  }
}

async function verifyRolledBackFirstPurchaseReleasesIdempotencyKey() {
  const fixtureSchema = `wallet_purchase_rollback_${randomUUID().replaceAll('-', '')}`;
  const quotedFixtureSchema = `"${fixtureSchema}"`;
  const userId = `wallet-purchase-rollback-${randomUUID()}`;
  const idempotencyKey = `rollback-first-purchase-${randomUUID()}`;
  const firstItem = itemById('profile_frame_gold');
  const retryItem = itemById('profile_frame_rose');
  assert.ok(firstItem && firstItem.price === 1, 'The first synthetic cosmetic must cost one Afilli.');
  assert.ok(retryItem && retryItem.price === 5, 'The retry product must have its own five-Afilli price.');

  const client = await pool.connect();
  let schemaCreated = false;
  let transactionOpen = false;
  try {
    await pool.query(`CREATE SCHEMA ${quotedFixtureSchema}`);
    schemaCreated = true;
    await pool.query(`CREATE TABLE ${quotedFixtureSchema}.community_users (
      id text PRIMARY KEY,
      nickname text NOT NULL
    )`);
    await pool.query(`CREATE TABLE ${quotedFixtureSchema}.afilli_wallets (
      user_id text PRIMARY KEY REFERENCES ${quotedFixtureSchema}.community_users(id) ON DELETE CASCADE,
      balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await pool.query(`CREATE TABLE ${quotedFixtureSchema}.afilli_wallet_ledger (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id text NOT NULL REFERENCES ${quotedFixtureSchema}.community_users(id) ON DELETE CASCADE,
      entry_type text NOT NULL,
      delta integer NOT NULL,
      balance_after integer NOT NULL,
      item_id text,
      local_day date,
      idempotency_key text NOT NULL,
      description text NOT NULL,
      CONSTRAINT wallet_purchase_rollback_owner_key UNIQUE (user_id,idempotency_key)
    )`);
    await pool.query(`CREATE TABLE ${quotedFixtureSchema}.afilli_wallet_owned_items (
      user_id text NOT NULL REFERENCES ${quotedFixtureSchema}.community_users(id) ON DELETE CASCADE,
      item_id text NOT NULL,
      source_ledger_id uuid NOT NULL REFERENCES ${quotedFixtureSchema}.afilli_wallet_ledger(id) ON DELETE CASCADE,
      PRIMARY KEY (user_id,item_id)
    )`);
    await pool.query(`INSERT INTO ${quotedFixtureSchema}.community_users(id,nickname)
      VALUES($1,'Synthetic rollback wallet')`, [userId]);
    await pool.query(`INSERT INTO ${quotedFixtureSchema}.afilli_wallets(user_id,balance)
      VALUES($1,10)`, [userId]);

    await client.query('BEGIN');
    transactionOpen = true;
    await client.query(`SET LOCAL search_path TO ${quotedFixtureSchema},pg_catalog,public`);
    const rolledBackPurchase = await purchaseWalletItemInTransaction(
      userId, firstItem, idempotencyKey, client,
    );
    assert.deepEqual(
      { itemId: rolledBackPurchase.itemId, price: rolledBackPurchase.price, balance: rolledBackPurchase.balance, replayed: rolledBackPurchase.replayed },
      { itemId: firstItem.id, price: 1, balance: 9, replayed: false },
    );

    await client.query('ROLLBACK');
    transactionOpen = false;
    const afterRollback = await pool.query(`SELECT
        (SELECT balance FROM ${quotedFixtureSchema}.afilli_wallets WHERE user_id=$1) AS balance,
        (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallet_ledger
          WHERE user_id=$1 AND idempotency_key=$2) AS key_count,
        (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallet_owned_items
          WHERE user_id=$1) AS ownership_count`,
    [userId, idempotencyKey]);
    assert.deepEqual(afterRollback.rows[0], { balance: 10, key_count: 0, ownership_count: 0 },
      'Rolling back the first purchase must restore the balance and release its key and ownership.');

    await client.query('BEGIN');
    transactionOpen = true;
    await client.query(`SET LOCAL search_path TO ${quotedFixtureSchema},pg_catalog,public`);
    const retryPurchase = await purchaseWalletItemInTransaction(
      userId, retryItem, idempotencyKey, client,
    );
    assert.deepEqual(
      { itemId: retryPurchase.itemId, price: retryPurchase.price, balance: retryPurchase.balance, replayed: retryPurchase.replayed },
      { itemId: retryItem.id, price: 5, balance: 5, replayed: false },
      'The same user and key must be reusable for a new purchase after the first transaction rolls back.',
    );
    await client.query('COMMIT');
    transactionOpen = false;

    const finalState = await pool.query(`SELECT
        (SELECT balance FROM ${quotedFixtureSchema}.afilli_wallets WHERE user_id=$1) AS balance,
        (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallet_ledger
          WHERE user_id=$1) AS ledger_count,
        (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallet_ledger
          WHERE user_id=$1 AND idempotency_key=$2) AS key_count,
        (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallet_ledger
          WHERE user_id=$1 AND idempotency_key=$2 AND item_id=$3 AND delta=-5 AND balance_after=5) AS retry_entry_count,
        (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallet_ledger
          WHERE user_id=$1 AND item_id=$4) AS rolled_back_item_entry_count,
        (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallet_owned_items
          WHERE user_id=$1 AND item_id=$3) AS retry_ownership_count,
        (SELECT count(*)::int FROM ${quotedFixtureSchema}.afilli_wallet_owned_items
          WHERE user_id=$1 AND item_id=$4) AS rolled_back_item_ownership_count`,
    [userId, idempotencyKey, retryItem.id, firstItem.id]);
    assert.deepEqual(finalState.rows[0], {
      balance: 5,
      ledger_count: 1,
      key_count: 1,
      retry_entry_count: 1,
      rolled_back_item_entry_count: 0,
      retry_ownership_count: 1,
      rolled_back_item_ownership_count: 0,
    }, 'Only the committed retry product may retain a charge, ledger entry, or ownership.');
  } finally {
    if (transactionOpen) await client.query('ROLLBACK');
    client.release();
    if (schemaCreated) await pool.query(`DROP SCHEMA ${quotedFixtureSchema} CASCADE`);
  }
}

try {
  await pool.query(`CREATE SCHEMA ${quotedSchema}`);
  schemaCreated = true;
  await pool.query(`CREATE FUNCTION ${quotedSchema}.clock_timestamp() RETURNS timestamptz
    LANGUAGE sql STABLE AS $$ SELECT current_setting('wallet.test_instant')::timestamptz $$`);

  await client.query('BEGIN');
  transactionOpen = true;
  // The temporary schema shadows only clock_timestamp(); the real wallet tables remain in public.
  // No host clock is changed, and all fixture writes are rolled back.
  await client.query(`SET LOCAL search_path TO ${quotedSchema},pg_catalog,public`);
  await client.query("SET LOCAL TIME ZONE 'America/Los_Angeles'");
  const sessionTimeZone = await client.query("SELECT current_setting('TimeZone') AS timezone");
  assert.equal(sessionTimeZone.rows[0].timezone, 'America/Los_Angeles',
    'The reward boundary must be tested outside the Istanbul session time zone.');
  await client.query('INSERT INTO public.community_users(id,nickname) VALUES($1,$2)', [userId, 'Synthetic reward boundary']);
  const setInstant = async (instant) => client.query(
    "SELECT set_config('wallet.test_instant',$1,true)", [instant],
  );

  await setInstant('2026-05-14T20:59:59.999Z'); // 23:59:59.999 in Istanbul
  const lastSecond = await claimDailyRewardInTransaction(userId, client);
  assert.equal(lastSecond.dailyRewardDay, '2026-05-14');
  assert.equal(lastSecond.awarded, 1);
  assert.equal(lastSecond.balance, 1);

  const sameDayReplay = await claimDailyRewardInTransaction(userId, client);
  assert.equal(sameDayReplay.dailyRewardDay, '2026-05-14');
  assert.equal(sameDayReplay.awarded, 0, 'The prior day cannot be awarded twice.');
  assert.equal(sameDayReplay.replayed, true);

  await setInstant('2026-05-14T21:00:00.001Z'); // 00:00:00.001 on the next Istanbul day
  const afterMidnight = await claimDailyRewardInTransaction(userId, client);
  assert.equal(afterMidnight.dailyRewardDay, '2026-05-15');
  assert.equal(afterMidnight.awarded, 1, 'Exactly one new reward becomes available after Istanbul midnight.');
  assert.equal(afterMidnight.balance, 2);

  const nextDayReplay = await claimDailyRewardInTransaction(userId, client);
  assert.equal(nextDayReplay.dailyRewardDay, '2026-05-15');
  assert.equal(nextDayReplay.awarded, 0);
  assert.equal(nextDayReplay.balance, 2);

  // Skip May 16 and 17 in Istanbul. A later visit earns only the current day's reward.
  await setInstant('2026-05-17T21:00:00.001Z'); // 00:00:00.001 on May 18 in Istanbul
  const afterGap = await claimDailyRewardInTransaction(userId, client);
  assert.equal(afterGap.dailyRewardDay, '2026-05-18');
  assert.equal(afterGap.awarded, 1, 'A multi-day absence awards exactly one point on return.');
  assert.equal(afterGap.balance, 3, 'Missed Istanbul dates do not produce catch-up points.');

  const afterGapReplay = await claimDailyRewardInTransaction(userId, client);
  assert.equal(afterGapReplay.dailyRewardDay, '2026-05-18');
  assert.equal(afterGapReplay.awarded, 0);
  assert.equal(afterGapReplay.balance, 3);

  const ledger = await client.query(`SELECT to_char(local_day,'YYYY-MM-DD') AS day,delta,balance_after AS "balanceAfter"
    FROM public.afilli_wallet_ledger WHERE user_id=$1 AND entry_type='daily_reward' ORDER BY local_day`, [userId]);
  assert.deepEqual(ledger.rows, [
    { day: '2026-05-14', delta: 1, balanceAfter: 1 },
    { day: '2026-05-15', delta: 1, balanceAfter: 2 },
    { day: '2026-05-18', delta: 1, balanceAfter: 3 },
  ]);

  await client.query('ROLLBACK');
  transactionOpen = false;
  await verifyConcurrentMidnightClaims();
  await verifyFailedLedgerWriteRollsBack();
  await verifyIndependentWalletClaims();
  await verifyConcurrentCosmeticPurchaseReplay();
  await verifyConcurrentSameCosmeticDifferentKeys();
  await verifyConcurrentIdempotencyKeyCannotSwitchProducts();
  await verifyConcurrentDifferentCosmeticPurchasesCannotOverspend();
  await verifyDifferentUsersPurchaseIndependently();
  await verifyDailyRewardAndPurchaseInterleavings();
  await verifyPurchaseAndAccountDeletionRaceLeavesNoOrphans();
  await verifyFirstConcurrentPurchaseOnLegacyWallet();
  await verifyRolledBackFirstPurchaseReleasesIdempotencyKey();
  console.log('PASS Istanbul wallet boundaries on real PostgreSQL: reward and purchase races preserve balances, shared keys remain correctly scoped, concurrent purchases initialize one legacy wallet and charge once, rolled-back purchases release their keys, account deletion leaves no wallet orphans, and synthetic schemas are dropped.');
} finally {
  if (transactionOpen) await client.query('ROLLBACK');
  client.release();
  if (schemaCreated) await pool.query(`DROP SCHEMA ${quotedSchema} CASCADE`);
  await pool.end();
}
