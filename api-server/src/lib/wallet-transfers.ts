import { randomUUID } from 'node:crypto';
import type { PoolClient } from '@workspace/db';
import { pool } from '@workspace/db';
import type { WalletTransferInput } from '@workspace/api-zod';
import { ensureWallet } from './wallet';
import { CommunityError, fail, type Transaction } from './community';
import { walletEvent } from './direct-events';

type TransferDb = PoolClient | typeof pool;
type AccountRow = { id: string; nickname: string; username: string; avatar: string | null };
type TransferRow = {
  transferId: string;
  recipientId: string;
  recipientUsername: string;
  amount: number;
  createdAt: Date;
};

/** Each sender may send 10 transfers total and at most five per recipient in any rolling hour. */
const TRANSFER_RATE_LIMIT = 5;
const TOTAL_TRANSFER_RATE_LIMIT = 10;
const TRANSFER_RATE_WINDOW_MS = 60 * 60 * 1000;
const TRANSFER_RATE_WINDOW_LABEL = '1 saat';

function normalizeUsername(value: string) {
  const username = value.trim().replace(/^@/, '').toLowerCase();
  if (!/^[a-z0-9_.]{3,30}$/.test(username)) return fail(400, 'Kullanıcı adını @ işareti olmadan kontrol et.');
  return username;
}

const publicUsername = (alias: string) => `coalesce(${alias}.handle,'okur_'||substr(md5(${alias}.id),1,12))`;

export async function resolveWalletTransferRecipient(senderId: string, value: string) {
  const username = normalizeUsername(value);
  const result = await pool.query<AccountRow>(`SELECT u.id,u.nickname,${publicUsername('u')} AS username,u.avatar
    FROM community_users u JOIN afilli_auth_accounts a ON a.user_id=u.id
    WHERE lower(${publicUsername('u')})=$1 AND a.email_verified AND NOT a.disabled
    ORDER BY u.id LIMIT 2`, [username]);
  if (!result.rowCount) return fail(404, 'Bu kullanıcı adı bulunamadı veya hesap Afilli gönderimi alamıyor.');
  if (result.rowCount > 1) return fail(409, 'Bu kullanıcı adı birden fazla hesaba bağlı. Güncel kullanıcı adını kontrol et.');
  if (result.rows[0].id === senderId) return fail(400, 'Kendine Afilli gönderemezsin.');
  const { id, username: actualUsername, avatar } = result.rows[0];
  return { id, username: actualUsername, avatar };
}

function validateTransferInput(senderId: string, input: WalletTransferInput) {
  if (!input.recipientId || input.recipientId.length > 120) return fail(400, 'Alıcı hesabı geçersiz.');
  if (input.recipientId === senderId) return fail(400, 'Kendine Afilli gönderemezsin.');
  if (typeof input.idempotencyKey !== 'string' || input.idempotencyKey.length < 1 || input.idempotencyKey.length > 120) {
    return fail(400, 'Gönderim kimliği geçersiz.');
  }
  if (input.sendAll) {
    if (!Number.isInteger(input.expectedBalance) || (input.expectedBalance ?? -1) < 0 || input.amount !== undefined) {
      return fail(400, 'Tüm bakiyeyi gönderme isteği geçersiz. Cüzdanı yenileyip tekrar dene.');
    }
  } else if (!Number.isInteger(input.amount) || (input.amount ?? 0) <= 0
    || !Number.isInteger(input.expectedBalance) || (input.expectedBalance ?? -1) < 0) {
    return fail(400, 'Gönderilecek miktar veya onaylanan cüzdan bakiyesi geçersiz.');
  }
  const requestedAmount = input.sendAll ? input.expectedBalance! : input.amount!;
  if (requestedAmount > 2_147_483_647) return fail(400, 'Gönderilecek miktar çok büyük.');
  return requestedAmount;
}

async function accountForTransfer(db: TransferDb, userId: string): Promise<AccountRow | null> {
  const row = (await db.query<AccountRow>(`SELECT u.id,u.nickname,${publicUsername('u')} AS username,u.avatar
    FROM community_users u JOIN afilli_auth_accounts a ON a.user_id=u.id
    WHERE u.id=$1 AND a.email_verified AND NOT a.disabled
    FOR SHARE OF u,a`, [userId])).rows[0];
  return row ?? null;
}

function result(row: TransferRow, balance: number, replayed: boolean) {
  return {
    transferId: row.transferId,
    recipientId: row.recipientId,
    recipientUsername: row.recipientUsername,
    amount: row.amount,
    balance,
    createdAt: new Date(row.createdAt).toISOString(),
    replayed,
  };
}

async function findPrevious(db: TransferDb, senderId: string, idempotencyKey: string) {
  return (await db.query<TransferRow & { senderId: string }>(`SELECT t.id AS "transferId",t.sender_id AS "senderId",
      t.recipient_id AS "recipientId",${publicUsername('u')} AS "recipientUsername",t.amount,
      t.created_at AS "createdAt"
    FROM afilli_wallet_transfers t JOIN community_users u ON u.id=t.recipient_id
    WHERE t.sender_id=$1 AND t.idempotency_key=$2`, [senderId, idempotencyKey])).rows[0];
}

async function replay(db: TransferDb, row: TransferRow, senderId: string, requestedAmount: number, recipientId: string) {
  if (row.recipientId !== recipientId || row.amount !== requestedAmount) {
    return fail(409, 'Bu tekrar kimliği başka bir Afilli transferinde kullanılmış.');
  }
  const balance = (await db.query<{ balance: number }>('SELECT balance FROM afilli_wallets WHERE user_id=$1', [senderId])).rows[0]?.balance ?? 0;
  return result(row, balance, true);
}

async function enforceTransferRateLimit(
  db: TransferDb,
  senderId: string,
  recipientId: string | null,
  limit: number,
  code: string,
) {
  const checkedAt = (await db.query<{ now: Date }>('SELECT clock_timestamp() AS now')).rows[0]?.now;
  if (!checkedAt) throw new Error('Could not read the wallet transfer rate-limit clock.');
  const windowStart = new Date(checkedAt.getTime() - TRANSFER_RATE_WINDOW_MS);
  const recent = await db.query<{ count: number }>(`SELECT count(*)::int AS count
    FROM afilli_wallet_transfers
    WHERE sender_id=$1 AND ($2::text IS NULL OR recipient_id=$2) AND created_at>$3`,
  [senderId, recipientId, windowStart]);
  const count = recent.rows[0]?.count ?? 0;
  if (count < limit) return;

  // Point to the transfer whose expiry frees the next slot, even if historical
  // data is already over the current threshold.
  const retry = await db.query<{ retryAt: Date }>(`SELECT created_at + make_interval(secs => $5::double precision) AS "retryAt"
    FROM afilli_wallet_transfers
    WHERE sender_id=$1 AND ($2::text IS NULL OR recipient_id=$2) AND created_at>$3
    ORDER BY created_at ASC,id ASC OFFSET $4 LIMIT 1`,
  [senderId, recipientId, windowStart, count - limit, TRANSFER_RATE_WINDOW_MS / 1000]);
  const retryAt = retry.rows[0]?.retryAt;
  if (!retryAt) throw new Error('Could not determine the wallet transfer rate-limit retry time.');
  const scope = recipientId ? 'Bu alıcıya' : 'Toplamda';
  return fail(
    429,
    `${scope} ${TRANSFER_RATE_WINDOW_LABEL} içinde en fazla ${limit} Afilli transferi yapabilirsin.`,
    code,
    { retryAt: new Date(retryAt).toISOString() },
  );
}

async function transferRateWindow(db: TransferDb, senderId: string, recipientId: string | null, limit: number) {
  const checkedAt = (await db.query<{ now: Date }>('SELECT clock_timestamp() AS now')).rows[0]?.now;
  if (!checkedAt) throw new Error('Could not read the wallet transfer rate-limit clock.');
  const windowStart = new Date(checkedAt.getTime() - TRANSFER_RATE_WINDOW_MS);
  const recent = await db.query<{ count: number }>(`SELECT count(*)::int AS count
    FROM afilli_wallet_transfers
    WHERE sender_id=$1 AND ($2::text IS NULL OR recipient_id=$2) AND created_at>$3`,
  [senderId, recipientId, windowStart]);
  const count = recent.rows[0]?.count ?? 0;
  if (count < limit) return { count, retryAt: null };

  // If older data already exceeds the limit, return the time when enough of
  // the oldest transfers have expired for one new transfer to fit.
  const retry = await db.query<{ retryAt: Date }>(`SELECT created_at + make_interval(secs => $5::double precision) AS "retryAt"
    FROM afilli_wallet_transfers
    WHERE sender_id=$1 AND ($2::text IS NULL OR recipient_id=$2) AND created_at>$3
    ORDER BY created_at ASC,id ASC OFFSET $4 LIMIT 1`,
  [senderId, recipientId, windowStart, count - limit, TRANSFER_RATE_WINDOW_MS / 1000]);
  const retryAt = retry.rows[0]?.retryAt;
  if (!retryAt) throw new Error('Could not determine the wallet transfer rate-limit retry time.');
  return { count, retryAt: new Date(retryAt) };
}

export async function getWalletTransferAllowance(senderId: string, recipientId: string) {
  if (!recipientId || recipientId.length > 120) return fail(400, 'Alıcı hesabı geçersiz.');
  if (recipientId === senderId) return fail(400, 'Kendine Afilli gönderemezsin.');
  const recipient = await pool.query<{ id: string }>(`SELECT u.id
    FROM community_users u JOIN afilli_auth_accounts a ON a.user_id=u.id
    WHERE u.id=$1 AND a.email_verified AND NOT a.disabled`, [recipientId]);
  if (!recipient.rowCount) return fail(404, 'Alıcı hesabı bulunamadı veya transfer kabul edemiyor.');

  const [recipientWindow, totalWindow] = await Promise.all([
    transferRateWindow(pool, senderId, recipientId, TRANSFER_RATE_LIMIT),
    transferRateWindow(pool, senderId, null, TOTAL_TRANSFER_RATE_LIMIT),
  ]);
  return {
    senderId,
    recipientId,
    limit: TRANSFER_RATE_LIMIT,
    remaining: Math.max(0, TRANSFER_RATE_LIMIT - recipientWindow.count),
    nextSlotOpensAt: recipientWindow.retryAt?.toISOString() ?? null,
    totalLimit: TOTAL_TRANSFER_RATE_LIMIT,
    totalRemaining: Math.max(0, TOTAL_TRANSFER_RATE_LIMIT - totalWindow.count),
    totalNextSlotOpensAt: totalWindow.retryAt?.toISOString() ?? null,
  };
}

/** Must run inside a transaction. Locks both accounts and wallets in sorted order. */
export async function transferWalletInTransaction(senderId: string, input: WalletTransferInput, db: Transaction) {
  const requestedAmount = validateTransferInput(senderId, input);
  const previous = await findPrevious(db, senderId, input.idempotencyKey);
  if (previous) return replay(db, previous, senderId, requestedAmount, input.recipientId);

  const accountIds = [...new Set([senderId, input.recipientId])].sort();
  const accounts = new Map<string, AccountRow>();
  for (const id of accountIds) {
    const account = await accountForTransfer(db, id);
    if (!account) return fail(id === senderId ? 401 : 404, 'Alıcı hesabı bulunamadı veya transfer kabul edemiyor.');
    accounts.set(id, account);
  }

  for (const id of accountIds) await ensureWallet(id, db);
  const balances = new Map<string, number>();
  for (const id of accountIds) {
    const row = (await db.query<{ balance: number }>('SELECT balance FROM afilli_wallets WHERE user_id=$1 FOR UPDATE', [id])).rows[0];
    if (!row) return fail(409, 'Cüzdan açılamadı. Bakiyeler değişmedi; tekrar dene.');
    balances.set(id, row.balance);
  }

  const racedPrevious = await findPrevious(db, senderId, input.idempotencyKey);
  if (racedPrevious) return replay(db, racedPrevious, senderId, requestedAmount, input.recipientId);

  // The sender wallet lock is common even across different recipients, so
  // both rolling caps serialize before either balance can change.
  await enforceTransferRateLimit(db, senderId, input.recipientId, TRANSFER_RATE_LIMIT, 'WALLET_TRANSFER_RATE_LIMIT');
  await enforceTransferRateLimit(db, senderId, null, TOTAL_TRANSFER_RATE_LIMIT, 'WALLET_TRANSFER_TOTAL_RATE_LIMIT');

  const senderBalance = balances.get(senderId)!;
  const recipientBalance = balances.get(input.recipientId)!;
  if (senderBalance !== input.expectedBalance) {
    return fail(409, 'Cüzdan bakiyen değişti. Yenileyip yeni tutarı onayla.', 'WALLET_CHANGED');
  }
  const amount = input.sendAll ? senderBalance : input.amount!;
  if (amount <= 0) return fail(409, 'Gönderilecek Afilli bakiyesi yok.', 'INSUFFICIENT_AFFILLI');
  if (amount > senderBalance) return fail(409, 'Cüzdan bakiyen yetersiz.', 'INSUFFICIENT_AFFILLI');
  if (recipientBalance > 2_147_483_647 - amount) return fail(409, 'Alıcının cüzdanı bu miktarı alamıyor. Bakiyeler değişmedi.');

  const sender = accounts.get(senderId)!;
  const recipient = accounts.get(input.recipientId)!;
  const nextSenderBalance = senderBalance - amount;
  const nextRecipientBalance = recipientBalance + amount;
  await db.query('UPDATE afilli_wallets SET balance=$2,updated_at=clock_timestamp() WHERE user_id=$1', [senderId, nextSenderBalance]);
  await db.query('UPDATE afilli_wallets SET balance=$2,updated_at=clock_timestamp() WHERE user_id=$1', [input.recipientId, nextRecipientBalance]);

  const transferId = randomUUID();
  const createdAt = (await db.query<{ now: Date }>('SELECT clock_timestamp() AS now')).rows[0].now;
  const senderLedger = (await db.query<{ id: string }>(`INSERT INTO afilli_wallet_ledger
    (user_id,entry_type,delta,balance_after,idempotency_key,description,reason)
    VALUES($1,'wallet_transfer_out',$2,$3,$4,$5,$6) RETURNING id`,
  [senderId, -amount, nextSenderBalance, `wallet-transfer:${transferId}:out`,
    `Afilli gönderildi · @${recipient.username}`, transferId])).rows[0];
  const recipientLedger = (await db.query<{ id: string }>(`INSERT INTO afilli_wallet_ledger
    (user_id,entry_type,delta,balance_after,idempotency_key,description,reason)
    VALUES($1,'wallet_transfer_in',$2,$3,$4,$5,$6) RETURNING id`,
  [input.recipientId, amount, nextRecipientBalance, `wallet-transfer:${transferId}:in`,
    `Afilli geldi · @${sender.username}`, transferId])).rows[0];
  await db.query(`INSERT INTO afilli_wallet_transfers
    (id,sender_id,recipient_id,amount,idempotency_key,sender_ledger_id,recipient_ledger_id,created_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
  [transferId, senderId, input.recipientId, amount, input.idempotencyKey, senderLedger.id, recipientLedger.id, createdAt]);
  await db.query(`INSERT INTO social_notifications(recipient_id,actor_id,kind,event_key,notification_body,created_at)
    VALUES($1,$2,'wallet_transfer',$3,$4,$6),($2,$2,'wallet_transfer',$5,$7,$6)
    ON CONFLICT(recipient_id,event_key) DO NOTHING`,
  [input.recipientId, senderId, `wallet-transfer:${transferId}:recipient`,
    `@${sender.username} sana ${amount.toLocaleString('tr-TR')} Afilli gönderdi.`,
    `wallet-transfer:${transferId}:sender`,
    createdAt, `@${recipient.username} kullanıcısına ${amount.toLocaleString('tr-TR')} Afilli gönderdin.`]);
  await walletEvent(db, [senderId, input.recipientId]);
  return result({
    transferId, recipientId: input.recipientId, recipientUsername: recipient.username, amount, createdAt,
  }, nextSenderBalance, false);
}

export async function transferWallet(senderId: string, input: WalletTransferInput) {
  const client = await pool.connect();
  let discardClient = false;
  try {
    await client.query('BEGIN');
    const transfer = await transferWalletInTransaction(senderId, input, client);
    await client.query('COMMIT');
    return transfer;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // A failed rollback can leave a transaction open on a reusable connection.
      // Destroy that client; PostgreSQL rolls back when the connection closes.
      discardClient = true;
    }
    if (!discardClient && error instanceof CommunityError && error.code === 'INSUFFICIENT_AFFILLI') {
      // A first transfer attempt should leave the sender with a real zero-value
      // wallet, even though its balance failure rolls back transfer writes.
      // Reuse the connection after ROLLBACK; ON CONFLICT makes concurrent
      // requests across API instances safe.
      await ensureWallet(senderId, client);
    }
    throw error;
  } finally {
    client.release(discardClient);
  }
}

export async function correctWalletTransferInTransaction(
  transferId: string,
  adminId: string,
  reason: string,
  db: Transaction,
) {
  const transfer = (await db.query<{
    transferId: string;
    senderId: string;
    recipientId: string;
    senderUsername: string;
    recipientUsername: string;
    amount: number;
  }>(`SELECT t.id AS "transferId",t.sender_id AS "senderId",t.recipient_id AS "recipientId",
      ${publicUsername('sender')} AS "senderUsername",${publicUsername('recipient')} AS "recipientUsername",t.amount
    FROM afilli_wallet_transfers t
    JOIN community_users sender ON sender.id=t.sender_id
    JOIN community_users recipient ON recipient.id=t.recipient_id
    WHERE t.id=$1 AND t.outcome='completed'`, [transferId])).rows[0];
  if (!transfer) return fail(404, 'Düzeltilecek Afilli transferi bulunamadı.');

  const accountIds = [...new Set([transfer.senderId, transfer.recipientId])].sort();
  for (const id of accountIds) {
    const account = await db.query('SELECT id FROM community_users WHERE id=$1 FOR SHARE', [id]);
    if (!account.rowCount) return fail(404, 'Transfer hesaplarından biri artık bulunamıyor.');
  }
  for (const id of accountIds) await ensureWallet(id, db);

  const balances = new Map<string, number>();
  for (const id of accountIds) {
    const wallet = (await db.query<{ balance: number }>(
      'SELECT balance FROM afilli_wallets WHERE user_id=$1 FOR UPDATE', [id],
    )).rows[0];
    if (!wallet) return fail(409, 'Cüzdanlardan biri açılamadı. Bakiyeler değişmedi.');
    balances.set(id, wallet.balance);
  }

  const existing = (await db.query<{
    correctionId: string;
    adminId: string | null;
    reason: string;
    createdAt: Date;
  }>(`SELECT id AS "correctionId",admin_id AS "adminId",reason,created_at AS "createdAt"
    FROM afilli_wallet_transfer_corrections WHERE transfer_id=$1`, [transferId])).rows[0];
  const senderBalance = balances.get(transfer.senderId)!;
  const recipientBalance = balances.get(transfer.recipientId)!;
  if (existing) {
    if (existing.adminId !== adminId || existing.reason !== reason) {
      return fail(409, 'Bu Afilli transferi daha önce farklı bir yönetici düzeltmesiyle işlendi.', 'WALLET_TRANSFER_ALREADY_CORRECTED');
    }
    return {
      correctionId: existing.correctionId,
      transferId,
      amount: transfer.amount,
      senderBalance,
      recipientBalance,
      correctedAt: new Date(existing.createdAt).toISOString(),
      replayed: true,
    };
  }

  const maxBalance = 2_147_483_647;
  if (senderBalance > maxBalance - transfer.amount) {
    return fail(409, 'Gönderen cüzdanı bu tutar eklendiğinde izin verilen bakiyeyi aşar; bakiyeler değişmedi.',
      'WALLET_TRANSFER_CORRECTION_OVERFLOW');
  }
  if (recipientBalance < transfer.amount) {
    return fail(409, 'Alıcının mevcut bakiyesi transferi geri almak için yetersiz; bakiyeler değişmedi.',
      'WALLET_TRANSFER_CORRECTION_INSUFFICIENT');
  }

  const nextSenderBalance = senderBalance + transfer.amount;
  const nextRecipientBalance = recipientBalance - transfer.amount;
  await db.query('UPDATE afilli_wallets SET balance=$2,updated_at=clock_timestamp() WHERE user_id=$1',
    [transfer.senderId, nextSenderBalance]);
  await db.query('UPDATE afilli_wallets SET balance=$2,updated_at=clock_timestamp() WHERE user_id=$1',
    [transfer.recipientId, nextRecipientBalance]);

  const correctionId = randomUUID();
  const senderLedger = (await db.query<{ id: string }>(`INSERT INTO afilli_wallet_ledger
    (user_id,entry_type,delta,balance_after,idempotency_key,description,reason,actor_id)
    VALUES($1,'wallet_transfer_correction_in',$2,$3,$4,$5,$6,$7) RETURNING id`,
  [transfer.senderId, transfer.amount, nextSenderBalance, `wallet-transfer-correction:${correctionId}:sender`,
    `Afilli transfer düzeltmesi · ${transferId} · gönderene iade`, reason, adminId])).rows[0];
  const recipientLedger = (await db.query<{ id: string }>(`INSERT INTO afilli_wallet_ledger
    (user_id,entry_type,delta,balance_after,idempotency_key,description,reason,actor_id)
    VALUES($1,'wallet_transfer_correction_out',$2,$3,$4,$5,$6,$7) RETURNING id`,
  [transfer.recipientId, -transfer.amount, nextRecipientBalance, `wallet-transfer-correction:${correctionId}:recipient`,
    `Afilli transfer düzeltmesi · ${transferId} · alıcıdan geri alındı`, reason, adminId])).rows[0];
  const createdAt = (await db.query<{ now: Date }>('SELECT clock_timestamp() AS now')).rows[0].now;
  await db.query(`INSERT INTO afilli_wallet_transfer_corrections
    (id,transfer_id,admin_id,reason,sender_ledger_id,recipient_ledger_id,created_at)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,
  [correctionId, transferId, adminId, reason, senderLedger.id, recipientLedger.id, createdAt]);
  await db.query(`INSERT INTO social_notifications(recipient_id,actor_id,kind,event_key,notification_body,created_at)
    VALUES($1,$3,'wallet_transfer_correction',$4,$5,$8),
      ($2,$3,'wallet_transfer_correction',$6,$7,$8)
    ON CONFLICT(recipient_id,event_key) DO NOTHING`,
  [transfer.senderId, transfer.recipientId, adminId,
    `wallet-transfer-correction:${correctionId}:sender`,
    `Yönetici Afilli transferini düzeltti. ${transfer.amount.toLocaleString('tr-TR')} Afilli hesabına geri eklendi. Gerekçe: ${reason}`,
    `wallet-transfer-correction:${correctionId}:recipient`,
    `Yönetici Afilli transferini düzeltti. ${transfer.amount.toLocaleString('tr-TR')} Afilli hesabından geri alındı. Gerekçe: ${reason}`,
    createdAt]);
  await walletEvent(db, [transfer.senderId, transfer.recipientId]);
  return {
    correctionId,
    transferId,
    amount: transfer.amount,
    senderBalance: nextSenderBalance,
    recipientBalance: nextRecipientBalance,
    correctedAt: new Date(createdAt).toISOString(),
    replayed: false,
  };
}

export async function walletTransferNotifications(userId: string) {
  const resultSet = await pool.query(`WITH events AS (
      SELECT n.id,t.id AS "transferId",
        CASE WHEN n.recipient_id=t.sender_id THEN 'sent' ELSE 'received' END AS direction,
        CASE WHEN n.recipient_id=t.sender_id THEN ${publicUsername('recipient')} ELSE ${publicUsername('sender')} END AS username,
        t.amount,false AS correction,n.read,n.created_at AS "createdAt"
      FROM social_notifications n
      JOIN afilli_wallet_transfers t ON n.event_key IN
        ('wallet-transfer:'||t.id::text||':sender','wallet-transfer:'||t.id::text||':recipient')
      JOIN community_users sender ON sender.id=t.sender_id
      JOIN community_users recipient ON recipient.id=t.recipient_id
      WHERE n.recipient_id=$1 AND n.kind='wallet_transfer'
      UNION ALL
      SELECT n.id,t.id AS "transferId",
        CASE WHEN n.recipient_id=t.sender_id THEN 'sent' ELSE 'received' END AS direction,
        CASE WHEN n.recipient_id=t.sender_id THEN ${publicUsername('recipient')} ELSE ${publicUsername('sender')} END AS username,
        t.amount,true AS correction,n.read,n.created_at AS "createdAt"
      FROM social_notifications n
      JOIN afilli_wallet_transfer_corrections c ON n.event_key IN
        ('wallet-transfer-correction:'||c.id::text||':sender','wallet-transfer-correction:'||c.id::text||':recipient')
      JOIN afilli_wallet_transfers t ON t.id=c.transfer_id
      JOIN community_users sender ON sender.id=t.sender_id
      JOIN community_users recipient ON recipient.id=t.recipient_id
      WHERE n.recipient_id=$1 AND n.kind='wallet_transfer_correction'
    )
    SELECT * FROM events ORDER BY "createdAt" DESC,id DESC LIMIT 20`, [userId]);
  const unreadCount = (await pool.query<{ count: number }>(`SELECT count(*)::int AS count FROM social_notifications
    WHERE recipient_id=$1 AND kind IN ('wallet_transfer','wallet_transfer_correction') AND NOT read`, [userId])).rows[0].count;
  return {
    items: resultSet.rows.map((row) => ({ ...row, createdAt: new Date(row.createdAt).toISOString() })),
    unreadCount,
  };
}

export async function markWalletTransferNotificationRead(userId: string, notificationId: string) {
  const changed = await pool.query(`UPDATE social_notifications SET read=true
    WHERE id=$1 AND recipient_id=$2 AND kind IN ('wallet_transfer','wallet_transfer_correction')`, [notificationId, userId]);
  if (!changed.rowCount) return fail(404, 'Afilli transfer bildirimi bulunamadı.');
}

export async function adminWalletTransferList(offset: number) {
  const [rows, count] = await Promise.all([
    pool.query(`SELECT t.id AS "transferId",t.sender_id AS "senderId",
        ${publicUsername('sender')} AS "senderUsername",sender.nickname AS "senderNickname",
        t.recipient_id AS "recipientId",${publicUsername('recipient')} AS "recipientUsername",
        recipient.nickname AS "recipientNickname",t.amount,t.created_at AS "createdAt",t.outcome,
        c.id AS "correctionId",c.reason AS "correctionReason",c.created_at AS "correctedAt"
      FROM afilli_wallet_transfers t
      JOIN community_users sender ON sender.id=t.sender_id
      JOIN community_users recipient ON recipient.id=t.recipient_id
      LEFT JOIN afilli_wallet_transfer_corrections c ON c.transfer_id=t.id
      ORDER BY t.created_at DESC,t.id DESC LIMIT 25 OFFSET $1`, [offset]),
    pool.query<{ total: number }>('SELECT count(*)::int AS total FROM afilli_wallet_transfers'),
  ]);
  const total = count.rows[0].total;
  return {
    items: rows.rows.map((row) => ({ ...row, createdAt: new Date(row.createdAt).toISOString() })),
    total,
    nextOffset: offset + 25 < total ? offset + 25 : null,
  };
}
