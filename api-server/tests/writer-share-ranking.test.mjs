import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { activePremiumMembership, writerShareRewardPremiumSql } from '../src/lib/premium-features.ts';
import { getWriterShareRanking } from '../src/lib/writer-new-features.ts';

if (process.env.NODE_ENV === 'production' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Synthetic development schema only; production is not supported');
}

const requireDb = createRequire(new URL('../../db/package.json', import.meta.url));
const { Pool } = requireDb('pg');
const pool = new Pool();
test.after(async () => {
  await pool.end();
});

test('monthly reward ties use earliest share time, then author ID, with a stable repeated order', async () => {
  const schema = `writer_rank_tie_${randomUUID().replaceAll('-', '')}`;
  const quotedSchema = `"${schema}"`;
  const db = await pool.connect();

  try {
    await db.query(`CREATE SCHEMA ${quotedSchema}`);
    await db.query(`CREATE TABLE ${quotedSchema}.writer_rank_test_clock (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      instant timestamptz NOT NULL
    )`);
    await db.query(`INSERT INTO ${quotedSchema}.writer_rank_test_clock(singleton,instant)
      VALUES(true,'2026-08-01T00:00:00.000Z')`);
    await db.query(`CREATE FUNCTION ${quotedSchema}.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql STABLE AS $$
        SELECT instant FROM ${quotedSchema}.writer_rank_test_clock WHERE singleton
      $$`);
    await db.query(`CREATE TABLE ${quotedSchema}.writer_share_intents (
      user_id text NOT NULL, month_start date NOT NULL, created_at timestamptz NOT NULL
    )`);
    await db.query(`CREATE TABLE ${quotedSchema}.community_users (
      id text PRIMARY KEY, nickname text NOT NULL
    )`);
    await db.query(`SET search_path TO ${quotedSchema},pg_catalog,public`);

    const authors = [
      { id: 'tie-z-earliest', nickname: 'Earliest', firstShareDay: 1 },
      { id: 'tie-a-same-time', nickname: 'Same time A', firstShareDay: 2 },
      { id: 'tie-b-same-time', nickname: 'Same time B', firstShareDay: 2 },
      { id: 'tie-m-latest', nickname: 'Latest', firstShareDay: 3 },
    ];
    for (const author of authors) {
      await db.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [author.id, author.nickname]);
      for (const minute of [0, 1]) {
        await db.query(`INSERT INTO writer_share_intents(user_id,month_start,created_at)
          VALUES($1,'2026-07-01',$2)`, [
          author.id,
          new Date(Date.UTC(2026, 6, author.firstShareDay, 0, minute)),
        ]);
      }
    }

    const expectedWinners = ['tie-z-earliest', 'tie-a-same-time', 'tie-b-same-time'];
    const first = await getWriterShareRanking('tie-current-viewer', db);
    assert.deepEqual(first.rewardWinners.map((winner) => winner.authorId), expectedWinners,
      'earlier first-share time outranks a lexicographically smaller author ID; identical times use author ID');
    assert.deepEqual(first.rewardWinners.map((winner) => winner.shareCount), [2, 2, 2],
      'all ranked authors have equal monthly share counts');
    assert.deepEqual(first.rewardWinners.map((winner) => winner.rank), [1, 2, 3]);

    const repeated = await getWriterShareRanking('tie-current-viewer', db);
    assert.deepEqual(repeated.rewardWinners.map((winner) => winner.authorId), expectedWinners,
      'the same ranking query returns the same order');
  } finally {
    await db.query('RESET search_path').catch(() => {});
    await db.query(`DROP SCHEMA IF EXISTS ${quotedSchema} CASCADE`).catch(() => {});
    db.release();
  }
});

test('December top-three authors qualify at the January UTC reward-window start', async () => {
  const schema = `writer_year_rollover_${randomUUID().replaceAll('-', '')}`;
  const quotedSchema = `"${schema}"`;
  const db = await pool.connect();

  try {
    await db.query(`CREATE SCHEMA ${quotedSchema}`);
    await db.query(`CREATE TABLE ${quotedSchema}.writer_reward_test_clock (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      instant timestamptz NOT NULL
    )`);
    await db.query(`INSERT INTO ${quotedSchema}.writer_reward_test_clock(singleton,instant)
      VALUES(true,'2026-01-01T00:00:00.000Z')`);
    await db.query(`CREATE FUNCTION ${quotedSchema}.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql STABLE AS $$
        SELECT instant FROM ${quotedSchema}.writer_reward_test_clock WHERE singleton
      $$`);
    await db.query(`CREATE TABLE ${quotedSchema}.writer_share_intents (
      user_id text NOT NULL, month_start date NOT NULL, created_at timestamptz NOT NULL
    )`);
    await db.query(`CREATE TABLE ${quotedSchema}.community_users (
      id text PRIMARY KEY, nickname text NOT NULL
    )`);
    await db.query(`SET search_path TO ${quotedSchema},pg_catalog,public`);

    const authors = [
      { id: 'dec-first', nickname: 'December first', month: '2025-12-01', count: 3, firstDay: 1 },
      { id: 'dec-second', nickname: 'December second', month: '2025-12-01', count: 2, firstDay: 2 },
      { id: 'dec-third', nickname: 'December third', month: '2025-12-01', count: 1, firstDay: 3 },
      { id: 'dec-fourth', nickname: 'December fourth', month: '2025-12-01', count: 1, firstDay: 4 },
      { id: 'november-high', nickname: 'November high', month: '2025-11-01', count: 12, firstDay: 1 },
      { id: 'january-high', nickname: 'January high', month: '2026-01-01', count: 20, firstDay: 1 },
    ];

    for (const author of authors) {
      await db.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [author.id, author.nickname]);
      const [year, month] = author.month.split('-').map(Number);
      for (let index = 0; index < author.count; index++) {
        await db.query(`INSERT INTO writer_share_intents(user_id,month_start,created_at)
          VALUES($1,$2,$3)`, [
          author.id,
          author.month,
          new Date(Date.UTC(year, month - 1, author.firstDay, 0, index)),
        ]);
      }
    }

    const ranking = await getWriterShareRanking('january-viewer', db);
    const expectedDecemberWinners = ['dec-first', 'dec-second', 'dec-third'];
    assert.equal(ranking.monthStart.toISOString(), '2026-01-01T00:00:00.000Z',
      'the fixed clock is in January of the next year');
    assert.deepEqual(ranking.rewardWinners.map((winner) => winner.authorId), expectedDecemberWinners,
      'the January response selects December winners and ignores larger November and January totals');

    const rewardActive = async (userId) => (await db.query(
      `SELECT ${writerShareRewardPremiumSql('$1')} AS active`, [userId],
    )).rows[0].active;
    for (const userId of expectedDecemberWinners) {
      assert.equal(await rewardActive(userId), true, `${userId} receives the reward at January 1 UTC`);
      assert.equal(await activePremiumMembership(userId, db), true,
        `${userId}'s January rollover reward counts as active Premium`);
    }
    for (const userId of ['dec-fourth', 'november-high', 'january-high']) {
      assert.equal(await rewardActive(userId), false, `${userId} is not eligible from another rank or month`);
      assert.equal(await activePremiumMembership(userId, db), false,
        `${userId} does not receive Premium from another rank or month`);
    }
  } finally {
    await db.query('RESET search_path').catch(() => {});
    await db.query(`DROP SCHEMA IF EXISTS ${quotedSchema} CASCADE`).catch(() => {});
    db.release();
  }
});
