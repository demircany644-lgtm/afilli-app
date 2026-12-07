import type { PoolClient } from '@workspace/db';
import { pool } from '@workspace/db';
import { fail, transaction } from './community';

type Db = PoolClient | typeof pool;

export const WALLET_CATALOG = [
  { id: 'writer_badge_writer', category: 'writer_badge', name: 'Yazar Rozeti', description: 'Yazar kimliğini profilinde göster.', price: 100, styleValue: null },
  { id: 'writer_badge_master', category: 'writer_badge', name: 'Usta Yazar', description: 'Yazarlar arasında özel görünüm kazan.', price: 300, styleValue: null },
  { id: 'writer_badge_popular', category: 'writer_badge', name: 'Popüler Yazar', description: 'En özel yazar rozetlerinden birine sahip ol.', price: 500, styleValue: null },
  { id: 'profile_frame_classic', category: 'profile_frame', name: 'Profil çerçevesi · Klasik', description: 'Varsayılan profil çerçevesi.', price: 0, styleValue: 'classic' },
  { id: 'profile_frame_gold', category: 'profile_frame', name: 'Profil çerçevesi · Altın', description: 'Profil fotoğrafı için altın çerçeve.', price: 1, styleValue: 'gold' },
  { id: 'profile_frame_rose', category: 'profile_frame', name: 'Profil çerçevesi · Gül', description: 'Profil fotoğrafı için gül rengi çerçeve.', price: 5, styleValue: 'rose' },
  { id: 'profile_frame_midnight', category: 'profile_frame', name: 'Profil çerçevesi · Gece', description: 'Profil fotoğrafı için gece tonlarında çerçeve.', price: 10, styleValue: 'midnight' },
  { id: 'profile_background_classic', category: 'profile_background', name: 'Profil arka planı · Klasik', description: 'Varsayılan profil arka planı.', price: 0, styleValue: 'classic' },
  { id: 'profile_background_linen', category: 'profile_background', name: 'Profil arka planı · Keten', description: 'Yumuşak keten tonlarında kapak görünümü.', price: 5, styleValue: 'linen' },
  { id: 'profile_background_wine', category: 'profile_background', name: 'Profil arka planı · Bordo', description: 'Bordo tonlarında kapak görünümü.', price: 10, styleValue: 'wine' },
  { id: 'profile_background_starlight', category: 'profile_background', name: 'Profil arka planı · Yıldızlı', description: 'Gece ve yıldız tonlarında kapak görünümü.', price: 15, styleValue: 'starlight' },
  { id: 'chat_effect_none', category: 'chat_effect', name: 'Sohbet efekti · Kapalı', description: 'Varsayılan sohbet görünümü.', price: 0, styleValue: 'none' },
  { id: 'chat_effect_gold', category: 'chat_effect', name: 'Sohbet efekti · Altın', description: 'Mesaj balonları için altın efekt.', price: 5, styleValue: 'gold' },
  { id: 'chat_effect_rose', category: 'chat_effect', name: 'Sohbet efekti · Gül', description: 'Mesaj balonları için gül rengi efekt.', price: 10, styleValue: 'rose' },
  { id: 'chat_effect_violet', category: 'chat_effect', name: 'Sohbet efekti · Menekşe', description: 'Mesaj balonları için menekşe efekt.', price: 15, styleValue: 'violet' },
  { id: 'store_design_classic', category: 'store_design', name: 'Mağaza görünümü · Klasik', description: 'Varsayılan mağaza görünümü.', price: 0, styleValue: 'classic' },
  { id: 'store_design_gold', category: 'store_design', name: 'Mağaza görünümü · Altın', description: 'Altın detaylı mağaza görünümü.', price: 5, styleValue: 'gold' },
  { id: 'store_design_wine', category: 'store_design', name: 'Mağaza görünümü · Bordo', description: 'Bordo tonlarında mağaza görünümü.', price: 10, styleValue: 'wine' },
  { id: 'store_design_midnight', category: 'store_design', name: 'Mağaza görünümü · Gece', description: 'Gece tonlarında mağaza görünümü.', price: 15, styleValue: 'night' },
  { id: 'username_color_default', category: 'username_color', name: 'Kullanıcı adı rengi · Varsayılan', description: 'Varsayılan kullanıcı adı rengi.', price: 0, styleValue: 'default' },
  { id: 'username_color_gold', category: 'username_color', name: 'Kullanıcı adı rengi · Altın', description: 'Altın kullanıcı adı rengi.', price: 5, styleValue: 'gold' },
  { id: 'username_color_wine', category: 'username_color', name: 'Kullanıcı adı rengi · Bordo', description: 'Bordo kullanıcı adı rengi.', price: 5, styleValue: 'wine' },
  { id: 'username_color_rose', category: 'username_color', name: 'Kullanıcı adı rengi · Gül', description: 'Gül rengi kullanıcı adı.', price: 10, styleValue: 'rose' },
  { id: 'username_color_violet', category: 'username_color', name: 'Kullanıcı adı rengi · Menekşe', description: 'Menekşe kullanıcı adı rengi.', price: 15, styleValue: 'violet' },
  { id: 'username_effect_none', category: 'username_effect', name: 'Kullanıcı adı efekti · Kapalı', description: 'Varsayılan kullanıcı adı görünümü.', price: 0, styleValue: 'none' },
  { id: 'username_effect_gold', category: 'username_effect', name: 'Kullanıcı adı efekti · Altın', description: 'Altın kullanıcı adı vurgusu.', price: 5, styleValue: 'gold' },
  { id: 'username_effect_rose', category: 'username_effect', name: 'Kullanıcı adı efekti · Gül', description: 'Gül rengi kullanıcı adı vurgusu.', price: 10, styleValue: 'rose' },
  { id: 'username_effect_violet', category: 'username_effect', name: 'Kullanıcı adı efekti · Menekşe', description: 'Menekşe kullanıcı adı vurgusu.', price: 15, styleValue: 'violet' },
] as const;

export type WalletCatalogItem = typeof WALLET_CATALOG[number];
export type WalletLedgerRow = {
  id: string;
  entryType: 'daily_reward' | 'purchase' | 'coin_premium_purchase' | 'wallet_transfer_out' | 'wallet_transfer_in'
    | 'wallet_transfer_correction_in' | 'wallet_transfer_correction_out' | 'admin_credit' | 'admin_debit' | 'refund';
  delta: number;
  balanceAfter: number;
  itemId: string | null;
  description: string;
  reason: string | null;
  createdAt: Date;
};

export const itemById = (itemId: string) => WALLET_CATALOG.find((item) => item.id === itemId);
const STYLE_PREFIX: Record<string, string> = {
  profile_frame: 'profile_frame',
  profile_background: 'profile_background',
  chat_effect: 'chat_effect',
  store_design: 'store_design',
  username_color: 'username_color',
  username_effect: 'username_effect',
};

export function styleItemId(featureId: string, value: string) {
  const prefix = STYLE_PREFIX[featureId];
  return prefix ? `${prefix}_${value === 'night' ? 'midnight' : value}` : null;
}

export async function ensureWallet(userId: string, db: Db = pool) {
  void userId;
  void db;
  return fail(
    410,
    'Coin ve cüzdan işlemleri kullanımdan kaldırıldı. Eski bakiyeler, sahiplikler ve işlem geçmişi korunuyor.',
    'COIN_FEATURE_RETIRED',
  );
}

async function todayInIstanbul(db: Db) {
  return (await db.query<{ day: string }>(
    `SELECT to_char((clock_timestamp() AT TIME ZONE 'Europe/Istanbul')::date,'YYYY-MM-DD') AS day`,
  )).rows[0].day;
}

function ledgerRecord(row: WalletLedgerRow) {
  return { ...row, createdAt: new Date(row.createdAt).toISOString() };
}

export async function getWalletMe(userId: string, offset = 0) {
  await ensureWallet(userId);
  const [balanceResult, todayResult, ledgerResult, totalResult, ownedResult] = await Promise.all([
    pool.query<{ balance: number }>('SELECT balance FROM afilli_wallets WHERE user_id=$1', [userId]),
    pool.query<{ day: string; claimed: boolean }>(`WITH today AS (
        SELECT (clock_timestamp() AT TIME ZONE 'Europe/Istanbul')::date AS day
      )
      SELECT to_char(today.day,'YYYY-MM-DD') AS day,
        EXISTS(SELECT 1 FROM afilli_wallet_ledger l WHERE l.user_id=$1
          AND l.entry_type='daily_reward' AND l.local_day=today.day) AS claimed FROM today`, [userId]),
    pool.query<WalletLedgerRow>(`SELECT id,entry_type AS "entryType",delta,balance_after AS "balanceAfter",
        item_id AS "itemId",description,reason,created_at AS "createdAt"
      FROM afilli_wallet_ledger WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 25 OFFSET $2`, [userId, offset]),
    pool.query<{ total: number }>('SELECT count(*)::int AS total FROM afilli_wallet_ledger WHERE user_id=$1', [userId]),
    pool.query<{ itemId: string }>('SELECT item_id AS "itemId" FROM afilli_wallet_owned_items WHERE user_id=$1 ORDER BY item_id', [userId]),
  ]);
  const total = totalResult.rows[0].total;
  return {
    balance: balanceResult.rows[0]?.balance ?? 0,
    dailyRewardDay: todayResult.rows[0].day,
    dailyRewardClaimed: todayResult.rows[0].claimed,
    items: ledgerResult.rows.map(ledgerRecord),
    total,
    nextOffset: offset + 25 < total ? offset + 25 : null,
    ownedItems: ownedResult.rows.map((row) => row.itemId),
  };
}

/** Must run inside a transaction so the balance and its ledger entry commit or roll back together. */
export async function claimDailyRewardInTransaction(userId: string, db: PoolClient) {
  await ensureWallet(userId, db);
  const wallet = (await db.query<{ balance: number }>(
    'SELECT balance FROM afilli_wallets WHERE user_id=$1 FOR UPDATE', [userId],
  )).rows[0];
  const day = await todayInIstanbul(db);
  const existing = (await db.query('SELECT 1 FROM afilli_wallet_ledger WHERE user_id=$1 AND entry_type=\'daily_reward\' AND local_day=$2::date', [userId, day])).rowCount;
  if (existing) return { balance: wallet.balance, dailyRewardDay: day, awarded: 0, claimedToday: true, replayed: true };
  const balance = (await db.query<{ balance: number }>(
    'UPDATE afilli_wallets SET balance=balance+1,updated_at=clock_timestamp() WHERE user_id=$1 RETURNING balance',
    [userId],
  )).rows[0].balance;
  await db.query(`INSERT INTO afilli_wallet_ledger
    (user_id,entry_type,delta,balance_after,local_day,idempotency_key,description)
    VALUES($1,'daily_reward',1,$2,$3::date,$4,'Günlük ödül')`,
  [userId, balance, day, `daily:${day}`]);
  return { balance, dailyRewardDay: day, awarded: 1, claimedToday: true, replayed: false };
}

export async function claimDailyReward(userId: string) {
  return transaction((db) => claimDailyRewardInTransaction(userId, db));
}

export async function purchaseWalletItem(userId: string, itemId: string, idempotencyKey: string) {
  const item = itemById(itemId);
  if (!item || item.price <= 0) return fail(400, 'Ücretli bir mağaza ürünü seç.');
  return transaction((db) => purchaseWalletItemInTransaction(userId, item, idempotencyKey, db));
}

/** Transaction body is exported so PostgreSQL race tests can run against an isolated schema. */
export async function purchaseWalletItemInTransaction(
  userId: string,
  item: WalletCatalogItem,
  idempotencyKey: string,
  db: PoolClient,
) {
  await ensureWallet(userId, db);
  const wallet = (await db.query<{ balance: number }>(
    'SELECT balance FROM afilli_wallets WHERE user_id=$1 FOR UPDATE', [userId],
  )).rows[0];
  const previous = (await db.query<{ entryType: string; itemId: string | null }>(
    'SELECT entry_type AS "entryType",item_id AS "itemId" FROM afilli_wallet_ledger WHERE user_id=$1 AND idempotency_key=$2',
    [userId, idempotencyKey],
  )).rows[0];
  if (previous) {
    if (previous.entryType !== 'purchase' || previous.itemId !== item.id) return fail(409, 'Bu tekrar kimliği başka bir işlemde kullanılmış.');
    return { itemId: item.id, itemName: item.name, price: item.price, balance: wallet.balance, replayed: true };
  }
  const owned = await db.query('SELECT 1 FROM afilli_wallet_owned_items WHERE user_id=$1 AND item_id=$2', [userId, item.id]);
  if (owned.rowCount) return fail(409, 'Bu özellik hesabında zaten var; yeniden ücret alınmayacak.', 'ALREADY_OWNED');
  if (wallet.balance < item.price) return fail(409, `Bu özellik için ${item.price - wallet.balance} Afilli daha gerekiyor.`, 'INSUFFICIENT_AFFILLI');
  const balance = (await db.query<{ balance: number }>(
    'UPDATE afilli_wallets SET balance=balance-$2,updated_at=clock_timestamp() WHERE user_id=$1 RETURNING balance',
    [userId, item.price],
  )).rows[0].balance;
  const ledger = (await db.query<{ id: string }>(`INSERT INTO afilli_wallet_ledger
    (user_id,entry_type,delta,balance_after,item_id,idempotency_key,description)
    VALUES($1,'purchase',$2,$3,$4,$5,$6) RETURNING id`,
  [userId, -item.price, balance, item.id, idempotencyKey, `${item.name} satın alımı`])).rows[0];
  await db.query('INSERT INTO afilli_wallet_owned_items(user_id,item_id,source_ledger_id) VALUES($1,$2,$3)',
    [userId, item.id, ledger.id]);
  return { itemId: item.id, itemName: item.name, price: item.price, balance, replayed: false };
}

export async function adjustWallet(
  db: PoolClient,
  userId: string,
  actorId: string,
  amount: number,
  reason: string,
  idempotencyKey: string,
  descriptionOverride?: string,
) {
  if (!Number.isInteger(amount) || amount === 0) return fail(400, 'Düzeltme tutarı sıfır olamaz.');
  const description = descriptionOverride
    ?? (amount > 0 ? 'Yönetici tarafından Afilli eklendi' : 'Yönetici tarafından Afilli düşüldü');
  await ensureWallet(userId, db);
  const wallet = (await db.query<{ balance: number }>(
    'SELECT balance FROM afilli_wallets WHERE user_id=$1 FOR UPDATE', [userId],
  )).rows[0];
  const previous = (await db.query<{ delta: number; reason: string | null; actorId: string | null; entryType: string; description: string }>(
    'SELECT delta,reason,actor_id AS "actorId",entry_type AS "entryType",description FROM afilli_wallet_ledger WHERE user_id=$1 AND idempotency_key=$2',
    [userId, idempotencyKey],
  )).rows[0];
  if (previous) {
    const type = amount > 0 ? 'admin_credit' : 'admin_debit';
    if (previous.delta !== amount || previous.reason !== reason || previous.actorId !== actorId
      || previous.entryType !== type || previous.description !== description) {
      return fail(409, 'Bu tekrar kimliği farklı bir yönetici işleminde kullanılmış.');
    }
    return { balance: wallet.balance, amount, replayed: true };
  }
  if (amount < 0 && wallet.balance < Math.abs(amount)) return fail(409, 'Cüzdan bakiyesi bu düşüş için yetersiz.');
  const balance = (await db.query<{ balance: number }>(
    'UPDATE afilli_wallets SET balance=balance+$2,updated_at=clock_timestamp() WHERE user_id=$1 RETURNING balance',
    [userId, amount],
  )).rows[0].balance;
  const entryType = amount > 0 ? 'admin_credit' : 'admin_debit';
  const ledger = (await db.query<{ id: string }>(`INSERT INTO afilli_wallet_ledger
    (user_id,entry_type,delta,balance_after,idempotency_key,description,reason,actor_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
  [userId, entryType, amount, balance, idempotencyKey, description, reason, actorId])).rows[0];
  return { balance, amount, replayed: false, ledgerId: ledger.id };
}

export async function adminWalletList(offset: number, search: string) {
  const [users, count] = await Promise.all([
    pool.query(`SELECT u.id,u.nickname,a.email,coalesce(w.balance,0)::int AS balance
      FROM afilli_auth_accounts a JOIN community_users u ON u.id=a.user_id
      LEFT JOIN afilli_wallets w ON w.user_id=u.id
      WHERE u.nickname ILIKE $1 OR a.email ILIKE $1
      ORDER BY u.nickname,u.id LIMIT 25 OFFSET $2`, [search, offset]),
    pool.query(`SELECT count(*)::int AS total FROM afilli_auth_accounts a JOIN community_users u ON u.id=a.user_id
      WHERE u.nickname ILIKE $1 OR a.email ILIKE $1`, [search]),
  ]);
  const total = count.rows[0].total as number;
  return { items: users.rows, total, nextOffset: offset + 25 < total ? offset + 25 : null };
}

export async function getWalletLedger(userId: string, offset = 0) {
  const [user, wallet, rows, count, owned] = await Promise.all([
    pool.query<{ id: string; nickname: string; email: string }>(`SELECT u.id,u.nickname,a.email FROM community_users u
      LEFT JOIN afilli_auth_accounts a ON a.user_id=u.id WHERE u.id=$1`, [userId]),
    pool.query<{ balance: number }>('SELECT balance FROM afilli_wallets WHERE user_id=$1', [userId]),
    pool.query<WalletLedgerRow>(`SELECT id,entry_type AS "entryType",delta,balance_after AS "balanceAfter",
        item_id AS "itemId",description,reason,created_at AS "createdAt"
      FROM afilli_wallet_ledger WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 25 OFFSET $2`, [userId, offset]),
    pool.query<{ total: number }>('SELECT count(*)::int AS total FROM afilli_wallet_ledger WHERE user_id=$1', [userId]),
    pool.query<{ itemId: string }>('SELECT item_id AS "itemId" FROM afilli_wallet_owned_items WHERE user_id=$1 ORDER BY item_id', [userId]),
  ]);
  if (!user.rows[0]) return fail(404, 'Hesap bulunamadı.');
  const total = count.rows[0].total;
  return {
    user: { ...user.rows[0], balance: wallet.rows[0]?.balance ?? 0 },
    items: rows.rows.map(ledgerRecord),
    total,
    nextOffset: offset + 25 < total ? offset + 25 : null,
    ownedItems: owned.rows.map((row) => row.itemId),
  };
}
