import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { premiumAccount } from '../src/lib/premium.ts';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Historical Coin Premium checks are restricted to development synthetic data.');
}

const userId = `retired_coin_pass_${randomUUID().replaceAll('-', '')}`;
const key = `historical-${randomUUID()}`;
let inserted = false;

try {
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [userId, 'Synthetic legacy pass']);
  inserted = true;
  await pool.query('INSERT INTO afilli_wallets(user_id,balance) VALUES($1,0)', [userId]);
  const ledger = await pool.query(`INSERT INTO afilli_wallet_ledger
    (user_id,entry_type,delta,balance_after,idempotency_key,description)
    VALUES($1,'coin_premium_purchase',-700,0,$2,'Synthetic historical pass fixture')
    RETURNING id`, [userId, key]);
  await pool.query(`INSERT INTO coin_premium_passes
    (user_id,price,idempotency_key,wallet_ledger_id,started_at,expires_at)
    VALUES($1,700,$2,$3,now()-interval '1 day',now()+interval '29 days')`,
  [userId, key, ledger.rows[0].id]);

  const active = await premiumAccount(userId);
  assert.equal(active.active, true);
  assert.equal(active.coinPass.active, true);
  assert.equal(active.coinPass.purchases.length, 1);
  assert.equal(active.coinPass.purchases[0].status, 'active');

  await pool.query(`UPDATE coin_premium_passes SET expires_at=now()-interval '1 second' WHERE user_id=$1`, [userId]);
  const expired = await premiumAccount(userId);
  assert.equal(expired.coinPass.active, false);
  assert.equal(expired.coinPass.purchases[0].status, 'expired');
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM coin_premium_passes WHERE user_id=$1', [userId])).rows[0].count, 1,
    'Expired historic pass data must remain stored.');

  console.log('PASS synthetic historical entitlement checks: existing Coin Premium access remains valid until expiry; expired pass history is retained.');
} finally {
  if (inserted) {
    await pool.query('DELETE FROM community_users WHERE id=$1', [userId]);
  }
  await pool.end();
}
