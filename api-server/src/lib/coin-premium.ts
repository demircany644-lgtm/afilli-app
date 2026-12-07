import { pool, type PoolClient } from '@workspace/db';
import { fail } from './community';
import { COIN_PREMIUM_PASS_DURATION_DAYS, COIN_PREMIUM_PASS_PRICE } from './coin-premium-shared';

export { COIN_PREMIUM_PASS_DURATION_DAYS, COIN_PREMIUM_PASS_PRICE } from './coin-premium-shared';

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
  void userId;
  void idempotencyKey;
  return fail(
    410,
    'Coin Premium kartı kullanımdan kaldırıldı. Mevcut Premium süreleri bitiş tarihine kadar geçerlidir.',
    'COIN_FEATURE_RETIRED',
  );
}

/** Kept as a compatibility symbol for old internal callers; new purchases are retired. */
export async function purchaseCoinPremiumPassInTransaction(
  userId: string,
  idempotencyKey: string,
  db: PoolClient,
) {
  void userId;
  void idempotencyKey;
  void db;
  return fail(
    410,
    'Coin Premium kartı kullanımdan kaldırıldı. Mevcut Premium süreleri bitiş tarihine kadar geçerlidir.',
    'COIN_FEATURE_RETIRED',
  );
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
