import { pool, type PoolClient } from '@workspace/db';
import { fail, transaction } from './community';
import { audit } from './admin';
import { adjustWallet } from './wallet';
import { walletEvent } from './direct-events';

export type WalletCoinCreditRequest = {
  id: string;
  userId: string;
  emailSnapshot: string;
  userNickname: string | null;
  requestedAmount: number;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: Date | string;
  decidedAt: Date | string | null;
  decidedBy: string | null;
  decisionReason: string | null;
  ledgerId: string | null;
};

type WalletCoinCreditRequestRow = Omit<WalletCoinCreditRequest, 'userNickname'> & {
  userNickname?: string | null;
  replayed?: boolean;
};
const PAGE_SIZE = 20;

function serializeRequest(row: WalletCoinCreditRequestRow) {
  return {
    id: row.id,
    userId: row.userId,
    emailSnapshot: row.emailSnapshot,
    userNickname: row.userNickname ?? null,
    requestedAmount: row.requestedAmount,
    status: row.status,
    createdAt: new Date(row.createdAt).toISOString(),
    decidedAt: row.decidedAt ? new Date(row.decidedAt).toISOString() : null,
    decidedBy: row.decidedBy,
    decisionReason: row.decisionReason,
    ledgerId: row.ledgerId,
  };
}

export async function createWalletCoinCreditRequest(userId: string, requestedAmount: number, idempotencyKey: string) {
  if (!Number.isInteger(requestedAmount) || requestedAmount < 1 || requestedAmount > 100_000) {
    return fail(400, 'Talep edilen Afilli miktarı 1–100000 arasında olmalı.');
  }
  if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 1 || idempotencyKey.length > 120) {
    return fail(400, 'Geçersiz tekrar kimliği.');
  }

  return transaction(async (db) => {
    // Lock the stable account row so concurrent submissions from different API
    // processes cannot both pass the pending-request check.
    const account = (await db.query<{ email: string; emailVerified: boolean; disabled: boolean }>(
      `SELECT email,email_verified AS "emailVerified",disabled
       FROM afilli_auth_accounts WHERE user_id=$1 FOR UPDATE`,
      [userId],
    )).rows[0];
    if (!account || account.disabled) return fail(403, 'Bu hesap Coin talebi gönderemez.');
    if (!account.emailVerified || !account.email?.trim()) {
      return fail(403, 'Coin talebi için doğrulanmış bir e-posta adresi gerekli.');
    }

    const previous = (await db.query<WalletCoinCreditRequestRow>(
      `SELECT id,user_id AS "userId",email_snapshot AS "emailSnapshot",
        requested_amount AS "requestedAmount",status,created_at AS "createdAt",
        decided_at AS "decidedAt",decided_by AS "decidedBy",
        decision_reason AS "decisionReason",ledger_id AS "ledgerId"
       FROM afilli_coin_credit_requests WHERE user_id=$1 AND idempotency_key=$2`,
      [userId, idempotencyKey],
    )).rows[0];
    if (previous) {
      if (previous.requestedAmount !== requestedAmount) {
        return fail(409, 'Bu tekrar kimliği farklı miktarlı bir taleple kullanılmış.');
      }
      return { ...serializeRequest(previous), replayed: true };
    }

    const pending = (await db.query(
      `SELECT 1 FROM afilli_coin_credit_requests
       WHERE user_id=$1 AND status='pending' LIMIT 1`,
      [userId],
    )).rowCount;
    if (pending) return fail(409, 'Zaten bekleyen bir Coin talebin var.', 'WALLET_COIN_REQUEST_PENDING');

    const row = (await db.query<WalletCoinCreditRequestRow>(
      `INSERT INTO afilli_coin_credit_requests
        (user_id,email_snapshot,requested_amount,idempotency_key)
       VALUES($1,$2,$3,$4)
       RETURNING id,user_id AS "userId",email_snapshot AS "emailSnapshot",
         requested_amount AS "requestedAmount",status,created_at AS "createdAt",
         decided_at AS "decidedAt",decided_by AS "decidedBy",
         decision_reason AS "decisionReason",ledger_id AS "ledgerId"`,
      [userId, account.email.trim().toLowerCase(), requestedAmount, idempotencyKey],
    )).rows[0];
    return { ...serializeRequest(row), replayed: false };
  });
}

export async function getMyWalletCoinCreditRequests(userId: string, offset = 0) {
  const [items, count] = await Promise.all([
    pool.query<WalletCoinCreditRequestRow>(
      `SELECT r.id,r.user_id AS "userId",r.email_snapshot AS "emailSnapshot",
        u.nickname AS "userNickname",r.requested_amount AS "requestedAmount",
        r.status,r.created_at AS "createdAt",r.decided_at AS "decidedAt",
        r.decided_by AS "decidedBy",r.decision_reason AS "decisionReason",
        r.ledger_id AS "ledgerId"
       FROM afilli_coin_credit_requests r
       LEFT JOIN community_users u ON u.id=r.user_id
       WHERE r.user_id=$1
       ORDER BY r.created_at DESC,r.id DESC LIMIT $2 OFFSET $3`,
      [userId, PAGE_SIZE, offset],
    ),
    pool.query<{ total: number }>(
      'SELECT count(*)::int AS total FROM afilli_coin_credit_requests WHERE user_id=$1',
      [userId],
    ),
  ]);
  const total = count.rows[0]?.total ?? 0;
  return {
    items: items.rows.map(serializeRequest),
    total,
    nextOffset: offset + PAGE_SIZE < total ? offset + PAGE_SIZE : null,
  };
}

export async function getWalletCoinCreditRequestNotifications(userId: string) {
  const [items, unread] = await Promise.all([
    pool.query<{
      id: string;
      decision: 'approved' | 'rejected';
      requestedAmount: number;
      body: string;
      read: boolean;
      createdAt: Date;
    }>(`SELECT n.id,r.status AS decision,r.requested_amount AS "requestedAmount",
        n.notification_body AS body,n.read,n.created_at AS "createdAt"
      FROM social_notifications n
      JOIN afilli_coin_credit_requests r
        ON n.event_key='wallet-coin-request:'||r.id::text||':decision'
       AND r.user_id=n.recipient_id
      WHERE n.recipient_id=$1 AND n.kind='wallet_coin_request'
        AND r.status IN ('approved','rejected')
      ORDER BY n.created_at DESC,n.id DESC LIMIT 20`, [userId]),
    pool.query<{ count: number }>(`SELECT count(*)::int AS count
      FROM social_notifications n
      JOIN afilli_coin_credit_requests r
        ON n.event_key='wallet-coin-request:'||r.id::text||':decision'
       AND r.user_id=n.recipient_id
      WHERE n.recipient_id=$1 AND n.kind='wallet_coin_request'
        AND NOT n.read AND r.status IN ('approved','rejected')`, [userId]),
  ]);
  return {
    items: items.rows.map((item) => ({ ...item, createdAt: new Date(item.createdAt).toISOString() })),
    unreadCount: unread.rows[0]?.count ?? 0,
  };
}

export async function markWalletCoinCreditRequestNotificationRead(userId: string, notificationId: string) {
  const changed = await pool.query(`UPDATE social_notifications SET read=true
    WHERE id=$1 AND recipient_id=$2 AND kind='wallet_coin_request'`, [notificationId, userId]);
  if (!changed.rowCount) return fail(404, 'Coin talebi bildirimi bulunamadı.');
}

export async function getAdminWalletCoinCreditRequests(
  status: 'pending' | 'approved' | 'rejected' | 'all',
  offset = 0,
) {
  const where = status === 'all' ? '' : 'WHERE status=$1';
  const values = status === 'all' ? [PAGE_SIZE, offset] : [status, PAGE_SIZE, offset];
  const limitIndex = status === 'all' ? '$1' : '$2';
  const offsetIndex = status === 'all' ? '$2' : '$3';
  const [items, count] = await Promise.all([
    pool.query<WalletCoinCreditRequestRow>(
      `SELECT r.id,r.user_id AS "userId",r.email_snapshot AS "emailSnapshot",
        u.nickname AS "userNickname",r.requested_amount AS "requestedAmount",
        r.status,r.created_at AS "createdAt",r.decided_at AS "decidedAt",
        r.decided_by AS "decidedBy",r.decision_reason AS "decisionReason",
        r.ledger_id AS "ledgerId"
       FROM afilli_coin_credit_requests r
       LEFT JOIN community_users u ON u.id=r.user_id
       ${status === 'all' ? '' : 'WHERE r.status=$1'}
       ORDER BY CASE WHEN r.status='pending' THEN 0 ELSE 1 END,r.created_at DESC,r.id DESC
       LIMIT ${limitIndex} OFFSET ${offsetIndex}`,
      values,
    ),
    pool.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM afilli_coin_credit_requests ${where}`,
      status === 'all' ? [] : [status],
    ),
  ]);
  const total = count.rows[0]?.total ?? 0;
  return {
    items: items.rows.map(serializeRequest),
    total,
    nextOffset: offset + PAGE_SIZE < total ? offset + PAGE_SIZE : null,
  };
}

export async function decideWalletCoinCreditRequest(
  db: PoolClient,
  actorId: string,
  requestId: string,
  decision: 'approved' | 'rejected',
  rejectionReason?: string,
) {
  const trimmedReason = rejectionReason?.trim() ?? '';
  if (trimmedReason.length > 300 || (trimmedReason.length > 0 && trimmedReason.length < 3)) {
    return fail(400, 'Ret gerekçesi boş bırakılabilir; yazılırsa 3–300 karakter olmalı.');
  }
  const storedRejectionReason = trimmedReason || null;
  const request = (await db.query<WalletCoinCreditRequestRow>(
    `SELECT id,user_id AS "userId",email_snapshot AS "emailSnapshot",
      requested_amount AS "requestedAmount",status,created_at AS "createdAt",
      decided_at AS "decidedAt",decided_by AS "decidedBy",
      decision_reason AS "decisionReason",ledger_id AS "ledgerId"
     FROM afilli_coin_credit_requests WHERE id=$1 FOR UPDATE`,
    [requestId],
  )).rows[0];
  if (!request) return fail(404, 'Coin talebi bulunamadı.');
  if (request.userId === actorId) return fail(403, 'Kendi Coin talebini yönetici olarak sonuçlandıramazsın.');
  if (request.status !== 'pending') {
    if (request.status === decision) {
      if (decision === 'rejected') {
        const legacyNoReason = `Coin yükleme talebi ${requestId} yönetici tarafından reddedildi.`;
        if (request.decisionReason !== storedRejectionReason
          && !(request.decisionReason === legacyNoReason && storedRejectionReason === null)) {
          return fail(409, 'Bu talep farklı bir ret gerekçesiyle sonuçlandırılmış.');
        }
      }
      return { ...serializeRequest(request), replayed: true };
    }
    return fail(409, 'Bu Coin talebi daha önce farklı bir kararla sonuçlandırılmış.');
  }

  const account = (await db.query<{ disabled: boolean }>(
    'SELECT disabled FROM afilli_auth_accounts WHERE user_id=$1 FOR SHARE',
    [request.userId],
  )).rows[0];
  if (!account || account.disabled) return fail(409, 'Talep sahibi hesabı artık etkin değil.');

  const defaultDecisionReason = decision === 'approved'
    ? `Coin yükleme talebi ${requestId} yönetici tarafından onaylandı.`
    : `Coin yükleme talebi ${requestId} yönetici tarafından reddedildi.`;
  const decisionReason = decision === 'rejected' ? storedRejectionReason : defaultDecisionReason;
  const auditReason = decisionReason ?? defaultDecisionReason;
  let ledgerId: string | null = null;

  if (decision === 'approved') {
    const credit = await adjustWallet(
      db,
      request.userId,
      actorId,
      request.requestedAmount,
      defaultDecisionReason,
      `coin-credit-request:${requestId}`,
      `Yönetici onaylı Coin yükleme · ${requestId}`,
    );
    if (credit.replayed) {
      const existing = (await db.query<{ id: string }>(
        `SELECT id FROM afilli_wallet_ledger
         WHERE user_id=$1 AND idempotency_key=$2 AND entry_type='admin_credit'
           AND delta=$3 AND actor_id=$4 AND reason=$5`,
        [request.userId, `coin-credit-request:${requestId}`, request.requestedAmount, actorId, defaultDecisionReason],
      )).rows[0];
      if (!existing) return fail(409, 'Önceki kredi kaydı taleple eşleşmiyor.');
      ledgerId = existing.id;
    } else {
      ledgerId = credit.ledgerId ?? null;
    }
    if (!ledgerId) return fail(500, 'Cüzdan kredi kaydı tamamlanmadı.');
  }

  const updated = (await db.query<WalletCoinCreditRequestRow>(
    `UPDATE afilli_coin_credit_requests
     SET status=$2,decided_at=clock_timestamp(),decided_by=$3,
         decision_reason=$4,ledger_id=$5
     WHERE id=$1 AND status='pending'
     RETURNING id,user_id AS "userId",email_snapshot AS "emailSnapshot",
       requested_amount AS "requestedAmount",status,created_at AS "createdAt",
       decided_at AS "decidedAt",decided_by AS "decidedBy",
       decision_reason AS "decisionReason",ledger_id AS "ledgerId"`,
    [requestId, decision, actorId, decisionReason, ledgerId],
  )).rows[0];
  if (!updated) return fail(409, 'Coin talebi aynı anda başka bir yönetici tarafından sonuçlandırıldı.');

  await audit(
    db,
    actorId,
    decision === 'approved' ? 'wallet.coin_request.approve' : 'wallet.coin_request.reject',
    'coin_credit_request',
    requestId,
    auditReason,
    {
      userId: request.userId,
      emailSnapshot: request.emailSnapshot,
      amount: request.requestedAmount,
      status: decision,
      decisionReason,
      ledgerId,
    },
  );
  const notificationBody = decision === 'approved'
    ? `Coin talebin onaylandı: ${request.requestedAmount.toLocaleString('tr-TR')} Afilli hesabına eklendi.`
    : `Coin talebin reddedildi: ${request.requestedAmount.toLocaleString('tr-TR')} Afilli.`;
  await db.query(`INSERT INTO social_notifications
    (recipient_id,actor_id,kind,event_key,notification_body)
    VALUES($1,$2,'wallet_coin_request',$3,$4)
    ON CONFLICT(recipient_id,event_key) DO NOTHING`,
  [request.userId, actorId, `wallet-coin-request:${requestId}:decision`, notificationBody]);
  await walletEvent(db, [request.userId]);
  return { ...serializeRequest(updated), replayed: false };
}

