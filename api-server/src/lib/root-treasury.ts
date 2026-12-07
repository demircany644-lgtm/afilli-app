import type { PoolClient } from '@workspace/db';
import { pool } from '@workspace/db';
import type { AdminTreasuryLedgerEntry } from '@workspace/api-zod';
import { fail } from './community';
import { audit } from './admin';
import { adjustWallet } from './wallet';

type Actor = { id: string; nickname: string };

export async function ensureRootTreasury(db: PoolClient | typeof pool = pool) {
  await db.query('INSERT INTO afilli_root_treasury(singleton,balance) VALUES(true,0) ON CONFLICT(singleton) DO NOTHING');
}

export async function getAdminTreasury(offset: number) {
  await ensureRootTreasury();
  const [balanceResult, rows, count] = await Promise.all([
    pool.query<{ balance: number }>('SELECT balance FROM afilli_root_treasury WHERE singleton=true'),
    pool.query<AdminTreasuryLedgerEntry & { createdAt: Date }>(`SELECT id,entry_type AS "entryType",delta,balance_after AS "balanceAfter",
      recipient_balance_after AS "recipientBalanceAfter",actor_id AS "actorId",actor_nickname AS "actorNickname",
      recipient_id AS "recipientId",recipient_nickname AS "recipientNickname",reason,created_at AS "createdAt"
      FROM afilli_root_treasury_ledger ORDER BY created_at DESC,id DESC LIMIT 25 OFFSET $1`, [offset]),
    pool.query<{ total: number }>('SELECT count(*)::int AS total FROM afilli_root_treasury_ledger'),
  ]);
  const balance = balanceResult.rows[0]?.balance ?? 0;
  const total = count.rows[0].total;
  return {
    balance,
    availableBalance: balance,
    items: rows.rows.map((row) => ({ ...row, createdAt: new Date(row.createdAt).toISOString() })),
    total,
    nextOffset: offset + 25 < total ? offset + 25 : null,
  };
}

export async function searchAdminTreasuryRecipients(offset: number, q: string) {
  const search = q.trim().toLocaleLowerCase('tr-TR');
  if (!search || search.length > 100) return fail(400, 'Kullanıcı araması 1–100 karakter olmalı.');
  const [rows, count] = await Promise.all([
    pool.query(`SELECT u.id,u.nickname,a.email,coalesce(w.balance,0)::int AS balance,a.disabled
      FROM afilli_auth_accounts a JOIN community_users u ON u.id=a.user_id
      LEFT JOIN afilli_wallets w ON w.user_id=u.id
      WHERE position($1 in lower(u.id))>0 OR position($1 in lower(u.nickname))>0 OR position($1 in lower(a.email))>0
      ORDER BY u.nickname,u.id LIMIT 25 OFFSET $2`, [search, offset]),
    pool.query(`SELECT count(*)::int AS total FROM afilli_auth_accounts a JOIN community_users u ON u.id=a.user_id
      WHERE position($1 in lower(u.id))>0 OR position($1 in lower(u.nickname))>0 OR position($1 in lower(a.email))>0`, [search]),
  ]);
  const total = count.rows[0].total;
  return { items: rows.rows, total, nextOffset: offset + 25 < total ? offset + 25 : null };
}

async function treasuryBalance(db: PoolClient) {
  await ensureRootTreasury(db);
  const row = (await db.query<{ balance: number }>(
    'SELECT balance FROM afilli_root_treasury WHERE singleton=true FOR UPDATE',
  )).rows[0];
  if (!row) return fail(500, 'Hazine bakiyesi okunamadı.');
  return row.balance;
}

export async function adjustRootTreasury(
  db: PoolClient,
  actor: Actor,
  amount: number,
  reason: string,
  idempotencyKey: string,
) {
  let balance = await treasuryBalance(db);
  const entryType = amount > 0 ? 'reserve_credit' : 'reserve_debit';
  const previous = (await db.query<{ entryType: string; delta: number; actorId: string; reason: string }>(
    `SELECT entry_type AS "entryType",delta,actor_id AS "actorId",reason
      FROM afilli_root_treasury_ledger WHERE idempotency_key=$1`, [idempotencyKey],
  )).rows[0];
  if (previous) {
    if (previous.entryType !== entryType || previous.delta !== amount
      || previous.actorId !== actor.id || previous.reason !== reason) {
      return fail(409, 'Bu tekrar kimliği farklı bir hazine işleminde kullanılmış.');
    }
    return { balance, amount, replayed: true };
  }
  if (amount < 0 && balance < Math.abs(amount)) return fail(409, 'Hazine bakiyesi bu çekim için yetersiz.');
  const updated = await db.query<{ balance: number }>(
    `UPDATE afilli_root_treasury SET balance=balance+$1,updated_at=clock_timestamp()
      WHERE singleton=true AND balance+$1>=0 RETURNING balance`, [amount],
  );
  if (!updated.rows[0]) return fail(409, 'Hazine bakiyesi bu işlem için yetersiz.');
  balance = updated.rows[0].balance;
  await db.query(`INSERT INTO afilli_root_treasury_ledger
    (entry_type,delta,balance_after,idempotency_key,actor_id,actor_nickname,reason)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,
  [entryType, amount, balance, idempotencyKey, actor.id, actor.nickname, reason]);
  await audit(db, actor.id, `treasury.${entryType}`, 'root_treasury', 'singleton', reason, {
    amount, balanceAfter: balance, idempotencyKey,
  });
  return { balance, amount, replayed: false };
}

export async function transferRootTreasury(
  db: PoolClient,
  actor: Actor,
  recipientId: string,
  amount: number,
  reason: string,
  idempotencyKey: string,
) {
  let balance = await treasuryBalance(db);
  const previous = (await db.query<{
    entryType: string; delta: number; actorId: string; recipientId: string; reason: string;
    recipientBalanceAfter: number;
  }>(`SELECT entry_type AS "entryType",delta,actor_id AS "actorId",recipient_id AS "recipientId",
      reason,recipient_balance_after AS "recipientBalanceAfter"
    FROM afilli_root_treasury_ledger WHERE idempotency_key=$1`, [idempotencyKey])).rows[0];
  if (previous) {
    if (previous.entryType !== 'transfer' || previous.delta !== -amount
      || previous.actorId !== actor.id || previous.recipientId !== recipientId || previous.reason !== reason) {
      return fail(409, 'Bu tekrar kimliği farklı bir hazine transferinde kullanılmış.');
    }
    return { balance, recipientBalance: previous.recipientBalanceAfter, replayed: true };
  }
  const recipient = (await db.query<{ nickname: string }>(`SELECT u.nickname
    FROM community_users u JOIN afilli_auth_accounts a ON a.user_id=u.id
    WHERE u.id=$1 FOR KEY SHARE OF u,a`, [recipientId])).rows[0];
  if (!recipient) return fail(404, 'Alıcı hesabı bulunamadı.');
  if (balance < amount) return fail(409, 'Hazine bakiyesi bu transfer için yetersiz.');
  const updated = await db.query<{ balance: number }>(
    `UPDATE afilli_root_treasury SET balance=balance-$1,updated_at=clock_timestamp()
      WHERE singleton=true AND balance >= $1 RETURNING balance`, [amount],
  );
  if (!updated.rows[0]) return fail(409, 'Hazine bakiyesi bu transfer için yetersiz.');
  balance = updated.rows[0].balance;
  const credit = await adjustWallet(
    db, recipientId, actor.id, amount, reason, idempotencyKey, 'Root Admin hazinesinden Afilli transferi',
  );
  if (credit.replayed || !credit.ledgerId) {
    return fail(409, 'Bu tekrar kimliği başka bir cüzdan işleminde kullanılmış.');
  }
  await db.query(`INSERT INTO afilli_root_treasury_ledger
    (entry_type,delta,balance_after,recipient_balance_after,idempotency_key,actor_id,actor_nickname,recipient_id,recipient_nickname,reason)
    VALUES('transfer',$1,$2,$3,$4,$5,$6,$7,$8,$9)`,
  [-amount, balance, credit.balance, idempotencyKey, actor.id, actor.nickname, recipientId, recipient.nickname, reason]);
  await audit(db, actor.id, 'treasury.transfer', 'root_treasury', recipientId, reason, {
    amount, balanceAfter: balance, recipientBalanceAfter: credit.balance, idempotencyKey,
  });
  return { balance, recipientBalance: credit.balance, replayed: false };
}
