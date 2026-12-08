import { pool, type PoolClient } from '@workspace/db';
import type { AdminRole } from '@workspace/api-zod';
import { fail, type Transaction } from './community';
import { audit } from './admin';
import { digest } from './auth-crypto';
import { isPlatformOwner } from './platform-owner';
import { canManageRole } from './role-policy';

type Db = PoolClient | typeof pool;

export async function getBulletinPostingBan(userId: string, db: Db = pool) {
  if (await isPlatformOwner(db, userId)) return null;
  const row = (await db.query<{ userId: string; reason: string; createdAt: Date }>(
    'SELECT user_id AS "userId", reason, created_at AS "createdAt" FROM bulletin_posting_bans WHERE user_id=$1',
    [userId],
  )).rows[0];
  return row ? { userId: row.userId, reason: row.reason, createdAt: new Date(row.createdAt).toISOString() } : null;
}

export async function assertCanPostBulletin(db: Transaction, userId: string) {
  const account = (await db.query<{ email_verified: boolean; disabled: boolean }>(
    'SELECT email_verified, disabled FROM afilli_auth_accounts WHERE user_id=$1',
    [userId],
  )).rows[0];
  if (!account || account.disabled) return fail(403, 'Hesabın aktif değil.');
  if (!account.email_verified) return fail(403, 'Bülten paylaşabilmek için önce e-posta adresini doğrulamalısın.');
  const ban = await getBulletinPostingBan(userId, db);
  if (ban) {
    return fail(403, `Bülten paylaşma yetkin yönetici tarafından kaldırıldı. Gerekçe: ${ban.reason}`, 'bulletin_posting_banned');
  }
}

export async function enforceBulletinRateLimit(
  userId: string,
  action: 'post' | 'comment' | 'report',
) {
  const rules: Record<'post' | 'comment' | 'report', ReadonlyArray<readonly [string, number, number, string]>> = {
    post: [
      ['5m', 300, 3, 'Çok hızlı bülten paylaşıyorsun. Birkaç dakika bekleyip tekrar dene.'],
      ['1h', 3600, 12, 'Saatlik bülten paylaşım sınırına ulaştın. Daha sonra tekrar dene.'],
    ],
    comment: [
      ['10m', 600, 20, 'Çok hızlı yorum gönderiyorsun. Biraz bekleyip tekrar dene.'],
    ],
    report: [
      ['1h', 3600, 15, 'Çok fazla şikâyet gönderdin. Daha sonra tekrar dene.'],
    ],
  };

  for (const [windowName, seconds, max, message] of rules[action]) {
    const key = digest(`bulletin-limit:${action}:${windowName}:${userId}`);
    const result = await pool.query<{ count: number }>(
      `INSERT INTO afilli_auth_limits(key, count, expires_at)
       VALUES($1, 1, now() + make_interval(secs => $2))
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN afilli_auth_limits.expires_at <= now() THEN 1 ELSE afilli_auth_limits.count + 1 END,
         expires_at = CASE WHEN afilli_auth_limits.expires_at <= now() THEN now() + make_interval(secs => $2) ELSE afilli_auth_limits.expires_at END
       RETURNING count`,
      [key, seconds],
    );
    if (result.rows[0].count > max) return fail(429, message);
  }
}

export async function assertNoDuplicateRecentBulletin(db: Transaction, userId: string, body: string) {
  const trimmed = body.trim();
  if (!trimmed) return;
  const dup = await db.query(
    `SELECT 1 FROM bulletins
     WHERE author_id=$1 AND lower(trim(body))=lower($2) AND created_at > now() - interval '2 minutes'
     LIMIT 1`,
    [userId, trimmed],
  );
  if (dup.rowCount) {
    return fail(429, 'Aynı içeriği arka arkaya paylaşamazsın. Biraz bekleyip tekrar dene.');
  }
}

export async function createBulletinReport(
  db: Transaction,
  bulletinId: string,
  reporterId: string,
  reason: string,
  details: string,
) {
  const trimmedReason = reason.trim();
  const trimmedDetails = details.trim();
  if (trimmedReason.length < 3 || trimmedReason.length > 120) {
    return fail(400, 'Şikâyet nedeni 3 ile 120 karakter arasında olmalı.');
  }
  if (trimmedDetails.length > 600) {
    return fail(400, 'Açıklama en fazla 600 karakter olabilir.');
  }
  const post = (await db.query<{ author_id: string }>(
    'SELECT author_id FROM bulletins WHERE id=$1 AND NOT moderation_hidden',
    [bulletinId],
  )).rows[0];
  if (!post) return fail(404, 'Bülten bulunamadı.');
  if (post.author_id === reporterId) {
    return fail(400, 'Kendi bültenini şikâyet etmek yerine düzenleyebilir veya silebilirsin.');
  }
  const inserted = (await db.query<{ id: string; status: string; createdAt: Date }>(
    `INSERT INTO bulletin_reports(bulletin_id, reporter_id, reason, details)
     VALUES($1, $2, $3, $4)
     ON CONFLICT(bulletin_id, reporter_id) DO UPDATE SET
       reason = excluded.reason,
       details = excluded.details
     RETURNING id, status, created_at AS "createdAt"`,
    [bulletinId, reporterId, trimmedReason, trimmedDetails],
  )).rows[0];
  return {
    id: inserted.id,
    status: inserted.status,
    createdAt: new Date(inserted.createdAt).toISOString(),
  };
}

export async function revokeBulletinPostingPermission(
  db: Transaction,
  actor: { id: string; role: AdminRole },
  targetUserId: string,
  reason: string,
) {
  if (actor.id === targetUserId) return fail(409, 'Kendi bülten paylaşım yetkini kaldıramazsın.');
  if (await isPlatformOwner(db, targetUserId)) return fail(403, 'Platform sahibinin bülten paylaşım yetkisi kaldırılamaz.');
  const target = (await db.query<{ id: string; nickname: string; role: AdminRole }>(
    `SELECT u.id, u.nickname, a.role
     FROM community_users u JOIN afilli_auth_accounts a ON a.user_id=u.id
     WHERE u.id=$1`,
    [targetUserId],
  )).rows[0];
  if (!target) return fail(404, 'Kullanıcı bulunamadı.');
  if (!canManageRole(actor.role, target.role)) {
    return fail(403, 'Bu kullanıcının bülten paylaşım yetkisini kaldırma iznin yok.');
  }
  const row = (await db.query<{ userId: string; reason: string; createdAt: Date }>(
    `INSERT INTO bulletin_posting_bans(user_id, actor_id, reason)
     VALUES($1, $2, $3)
     ON CONFLICT(user_id) DO UPDATE SET actor_id=excluded.actor_id, reason=excluded.reason, created_at=now()
     RETURNING user_id AS "userId", reason, created_at AS "createdAt"`,
    [targetUserId, actor.id, reason],
  )).rows[0];
  await audit(db, actor.id, 'bulletin.ban_user', 'account', targetUserId, reason, {
    userId: targetUserId,
    nickname: target.nickname,
  });
  return {
    userId: row.userId,
    nickname: target.nickname,
    reason: row.reason,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

export async function restoreBulletinPostingPermission(
  db: Transaction,
  actor: { id: string; role: AdminRole },
  targetUserId: string,
  reason: string,
) {
  const deleted = await db.query('DELETE FROM bulletin_posting_bans WHERE user_id=$1 RETURNING user_id', [targetUserId]);
  if (!deleted.rowCount) return fail(404, 'Bu kullanıcı için aktif bülten kısıtlaması yok.');
  await audit(db, actor.id, 'bulletin.unban_user', 'account', targetUserId, reason, { userId: targetUserId });
  return { userId: targetUserId, restored: true };
}
