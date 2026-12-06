import { pool, type PoolClient } from '@workspace/db';
import { fail, transaction } from './community';
import { ensureWallet } from './wallet';
import { COIN_PREMIUM_PASS_DURATION_DAYS, COIN_PREMIUM_PASS_PRICE } from './coin-premium-shared';

export { COIN_PREMIUM_PASS_DURATION_DAYS, COIN_PREMIUM_PASS_PRICE } from './coin-premium-shared';
const COIN_PREMIUM_PASS_DURATION = `${COIN_PREMIUM_PASS_DURATION_DAYS} days`;

type Db = PoolClient | typeof pool;
type PassRow = {
  id: string;
  price: number;
  startedAt: Date;
  expiresAt: Date;
  createdAt: Date;
  status: 'active' | 'expired' | 'revoked';
};

function passRecord(row: PassRow) {
  return {
    ...row,
    price: COIN_PREMIUM_PASS_PRICE,
    status: row.status,
    startedAt: new Date(row.startedAt),
    expiresAt: new Date(row.expiresAt),
    createdAt: new Date(row.createdAt),
  };
}

export async function purchaseCoinPremiumPass(userId: string, idempotencyKey: string) {
  return transaction((db) => purchaseCoinPremiumPassInTransaction(userId, idempotencyKey, db));
}

/** Debits Coin and records the pass in the same transaction. Caller supplies an isolated client in tests. */
export async function purchaseCoinPremiumPassInTransaction(
  userId: string,
  idempotencyKey: string,
  db: PoolClient,
) {
  if (typeof idempotencyKey !== 'string' || idempotencyKey.trim().length < 1 || idempotencyKey.length > 120) {
    return fail(400, 'Satın alma tekrar anahtarı geçersiz.');
  }

  await ensureWallet(userId, db);
  const wallet = (await db.query<{ balance: number }>(
    'SELECT balance FROM afilli_wallets WHERE user_id=$1 FOR UPDATE', [userId],
  )).rows[0];
  const previous = (await db.query<PassRow>(`SELECT id,price,started_at AS "startedAt",
      expires_at AS "expiresAt",created_at AS "createdAt",
      CASE WHEN status='revoked' THEN 'revoked' WHEN expires_at>now() THEN 'active' ELSE 'expired' END AS status
    FROM coin_premium_passes WHERE user_id=$1 AND idempotency_key=$2`,
  [userId, idempotencyKey])).rows[0];
  if (previous) {
    if (previous.price !== COIN_PREMIUM_PASS_PRICE) return fail(409, 'Bu tekrar anahtarı farklı bir satın alımda kullanılmış.');
    return { purchase: passRecord(previous), balance: wallet.balance, replayed: true };
  }
  const previousLedger = (await db.query<{ entryType: string }>(`SELECT entry_type AS "entryType"
    FROM afilli_wallet_ledger WHERE user_id=$1 AND idempotency_key=$2`, [userId, idempotencyKey])).rows[0];
  if (previousLedger) return fail(409, 'Bu tekrar anahtarı başka bir cüzdan işleminde kullanılmış.');
  if (wallet.balance < COIN_PREMIUM_PASS_PRICE) {
    return fail(409, `Premium Pass için ${COIN_PREMIUM_PASS_PRICE - wallet.balance} Afilli daha gerekiyor.`, 'INSUFFICIENT_AFFILLI');
  }

  const balance = (await db.query<{ balance: number }>(`UPDATE afilli_wallets
    SET balance=balance-$2,updated_at=clock_timestamp() WHERE user_id=$1 RETURNING balance`,
  [userId, COIN_PREMIUM_PASS_PRICE])).rows[0].balance;
  const ledger = (await db.query<{ id: string }>(`INSERT INTO afilli_wallet_ledger
    (user_id,entry_type,delta,balance_after,idempotency_key,description)
    VALUES($1,'coin_premium_purchase',$2,$3,$4,'30 günlük Afilli Premium Pass')
    RETURNING id`,
  [userId, -COIN_PREMIUM_PASS_PRICE, balance, idempotencyKey])).rows[0];
  const term = (await db.query<{ startedAt: Date; expiresAt: Date }>(`SELECT
      greatest(clock_timestamp(),coalesce(max(expires_at),clock_timestamp())) AS "startedAt",
      greatest(clock_timestamp(),coalesce(max(expires_at),clock_timestamp()))+$2::interval AS "expiresAt"
    FROM coin_premium_passes
    WHERE user_id=$1 AND status='active' AND expires_at>clock_timestamp()`,
  [userId, COIN_PREMIUM_PASS_DURATION])).rows[0];
  const purchase = (await db.query<PassRow>(`INSERT INTO coin_premium_passes
      (user_id,price,idempotency_key,wallet_ledger_id,started_at,expires_at)
    VALUES($1,$2,$3,$4,$5,$6)
    RETURNING id,price,started_at AS "startedAt",expires_at AS "expiresAt",
      created_at AS "createdAt",status`,
  [userId, COIN_PREMIUM_PASS_PRICE, idempotencyKey, ledger.id, term.startedAt, term.expiresAt])).rows[0];
  return { purchase: passRecord(purchase), balance, replayed: false };
}

export async function coinPremiumPassAccount(userId: string, db: Db = pool) {
  const result = await db.query<PassRow>(`SELECT id,price,started_at AS "startedAt",
      expires_at AS "expiresAt",created_at AS "createdAt",
      CASE WHEN status='revoked' THEN 'revoked' WHEN expires_at>now() THEN 'active' ELSE 'expired' END AS status
    FROM coin_premium_passes WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 10`, [userId]);
  const purchases = result.rows.map(passRecord);
  const current = purchases.find((purchase) => purchase.status === 'active');
  return {
    active: !!current,
    expiresAt: current?.expiresAt ?? null,
    purchases,
  };
}

export async function adminCoinPremiumPassList(offset: number) {
  const [passes, count] = await Promise.all([
    pool.query<PassRow & { userId: string; nickname: string; email: string; ledgerId: string }>(`SELECT
        cp.id,cp.user_id AS "userId",u.nickname,coalesce(a.email,'') AS email,cp.price,
        cp.started_at AS "startedAt",cp.expires_at AS "expiresAt",cp.created_at AS "createdAt",
        CASE WHEN cp.status='revoked' THEN 'revoked' WHEN cp.expires_at>now() THEN 'active' ELSE 'expired' END AS status,
        cp.wallet_ledger_id AS "ledgerId"
      FROM coin_premium_passes cp JOIN community_users u ON u.id=cp.user_id
      LEFT JOIN afilli_auth_accounts a ON a.user_id=cp.user_id
      ORDER BY cp.created_at DESC,cp.id DESC LIMIT 25 OFFSET $1`, [offset]),
    pool.query<{ total: number }>('SELECT count(*)::int AS total FROM coin_premium_passes'),
  ]);
  const total = count.rows[0].total;
  return {
    items: passes.rows.map((row) => ({ ...passRecord(row), userId: row.userId, nickname: row.nickname,
      email: row.email, ledgerId: row.ledgerId })),
    total,
    nextOffset: offset + 25 < total ? offset + 25 : null,
  };
}
