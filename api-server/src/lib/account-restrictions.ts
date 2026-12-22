import type { PoolClient } from '@workspace/db';
import { pool } from '@workspace/db';
import type { AccountRestrictionNotice, AdminAccountRestrictionState, AdminRole } from '@workspace/api-zod';
import { fail } from './community';
import { audit } from './admin';
import { isPlatformOwner } from './platform-owner';
import { canManageRole } from './role-policy';
import { AFILLI_BOT_ID } from './afilli-bot-identity';
import { COMMUNITY_CHAT_TERM_MUTE_MESSAGE } from './community-chat-term-messages';

type Db = PoolClient | typeof pool;
type RestrictionType = 'mute' | 'ban';
type RestrictionRow = {
  id: string;
  type: RestrictionType;
  reason: string;
  createdAt: Date;
  expiresAt: Date | null;
};

const ACTIVE_SQL = `SELECT id,restriction_type AS type,reason,created_at AS "createdAt",expires_at AS "expiresAt"
  FROM afilli_account_restrictions
  WHERE user_id=$1 AND restriction_type=$2 AND ended_at IS NULL
    AND (expires_at IS NULL OR expires_at>clock_timestamp())
  ORDER BY created_at DESC,id DESC LIMIT 1`;
const AUTOMATIC_TERM_MUTE_REASON = 'Yasaklı ifade tekrarı';

export async function isAutomaticTermMuteExempt(db: Db, userId: string) {
  void db;
  return userId === AFILLI_BOT_ID;
}

async function accountDetails(db: Db, userId: string) {
  const row = (await db.query<{ id: string; nickname: string; role: AdminRole }>(`SELECT u.id,u.nickname,a.role
    FROM community_users u JOIN afilli_auth_accounts a ON a.user_id=u.id WHERE u.id=$1`, [userId])).rows[0];
  return row ?? fail(404, 'Hesap bulunamadı.');
}

function restrictionResponse(row: RestrictionRow | undefined) {
  return row ? {
    id: row.id, type: row.type, reason: row.reason,
    createdAt: new Date(row.createdAt),
    expiresAt: row.expiresAt ? new Date(row.expiresAt) : null,
  } : null;
}

export async function getAdminAccountRestrictions(userId: string, db: Db = pool): Promise<AdminAccountRestrictionState> {
  const person = await accountDetails(db, userId);
  const [mute, ban] = await Promise.all([
    db.query<RestrictionRow>(ACTIVE_SQL, [userId, 'mute']),
    db.query<RestrictionRow>(ACTIVE_SQL, [userId, 'ban']),
  ]);
  return {
    userId: person.id,
    nickname: person.nickname,
    mute: restrictionResponse(mute.rows[0]),
    ban: restrictionResponse(ban.rows[0]),
  };
}

/** Muted users may still contact the active administrator team for an appeal or safety report. */
export function canSendMutedDirectMessageToRole(role: unknown) {
  return role === 'admin' || role === 'management' || role === 'superadmin';
}

function dateText(date: Date) {
  return new Intl.DateTimeFormat('tr-TR', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Istanbul',
  }).format(date);
}

export async function assertCanCommunicate(db: PoolClient, userId: string, recipientId?: string) {
  const platformOwner = await isPlatformOwner(db, userId);
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`afilli-communication:${userId}`]);
  let row = (await db.query<RestrictionRow>(ACTIVE_SQL, [userId, 'mute'])).rows[0];
  let automaticTermMute = false;
  let automaticMuteUntil: Date | null = null;
  {
    const chatMute = (await db.query<{ reason: string; createdAt: Date; expiresAt: Date }>(
      `SELECT reason,created_at AS "createdAt",muted_until AS "expiresAt"
       FROM community_chat_mutes WHERE user_id=$1 AND muted_until>clock_timestamp()
         AND ($2::boolean OR reason=$3)`,
      [userId, !!recipientId, AUTOMATIC_TERM_MUTE_REASON],
    )).rows[0];
    if (chatMute?.reason === AUTOMATIC_TERM_MUTE_REASON) {
      if (await isAutomaticTermMuteExempt(db, userId)) {
        if (!row) return;
      } else {
        automaticTermMute = true;
        automaticMuteUntil = chatMute.expiresAt;
      }
    }
    if (!row && chatMute) row = { id: userId, type: 'mute', ...chatMute };
  }
  if (automaticTermMute && automaticMuteUntil) {
    return fail(403, COMMUNITY_CHAT_TERM_MUTE_MESSAGE, 'COMMUNITY_CHAT_AUTO_MUTED', {
      mutedUntil: new Date(automaticMuteUntil).toISOString(),
    });
  }
  if (platformOwner && !automaticTermMute) return;
  if (!row) return;
  if (recipientId && !automaticTermMute) {
    const recipient = (await db.query<{ role: string }>(
      `SELECT a.role FROM afilli_auth_accounts a
       WHERE a.user_id=$1 AND NOT a.disabled
         AND a.role IN ('admin','management','superadmin')
       LIMIT 1`,
      [recipientId],
    )).rows[0];
    if (canSendMutedDirectMessageToRole(recipient?.role)) return;
  }
  const until = row.expiresAt ? ` ${dateText(new Date(row.expiresAt))} tarihine kadar` : ' süresiz';
  return fail(403, `İletişim özelliklerin${until} kısıtlandı. Gerekçe: ${row.reason}`, 'account_muted');
}

export async function getActiveBan(userId: string, db: Db = pool): Promise<AccountRestrictionNotice | null> {
  if (await isPlatformOwner(db, userId)) return null;
  const row = (await db.query<RestrictionRow>(ACTIVE_SQL, [userId, 'ban'])).rows[0];
  if (!row) return null;
  return {
    type: 'ban',
    reason: row.reason,
    createdAt: new Date(row.createdAt),
    expiresAt: row.expiresAt ? new Date(row.expiresAt) : null,
  };
}

async function restrictionActorNickname(db: PoolClient, actorId: string) {
  const row = (await db.query<{ nickname: string }>('SELECT nickname FROM community_users WHERE id=$1', [actorId])).rows[0];
  return row?.nickname ?? fail(401, 'Yönetici hesabı bulunamadı.');
}

function checkTargetPermission(actor: { id: string; role: AdminRole }, target: { id: string; role: AdminRole }) {
  if (actor.id === target.id) return fail(409, 'Kendi hesabına susturma veya engel uygulayamazsın.');
  if (!canManageRole(actor.role, target.role)) return fail(403, 'Bu hesaba kısıtlama uygulama yetkin yok.');
}

export async function createAdminAccountRestriction(
  db: PoolClient,
  actor: { id: string; role: AdminRole },
  userId: string,
  type: RestrictionType,
  reason: string,
  expiresAt: Date | null,
) {
  if (await isPlatformOwner(db, userId)) return fail(403, 'Sahip hesabına hesap kısıtlaması uygulanamaz.');
  const target = await accountDetails(db, userId);
  checkTargetPermission(actor, target);
  if (expiresAt) {
    const future = (await db.query<{ valid: boolean }>(
      'SELECT $1::timestamptz>clock_timestamp() AS valid', [expiresAt],
    )).rows[0]?.valid;
    if (!future) return fail(400, 'Bitiş zamanı gelecekte olmalı.');
  }
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`afilli-communication:${userId}`]);
  await db.query(`UPDATE afilli_account_restrictions SET ended_at=expires_at,end_reason='Süre doldu'
    WHERE user_id=$1 AND restriction_type=$2 AND ended_at IS NULL AND expires_at IS NOT NULL
      AND expires_at<=clock_timestamp()`, [userId, type]);
  const active = (await db.query(ACTIVE_SQL, [userId, type])).rows[0];
  if (active) return fail(409, 'Bu hesapta aynı türde etkin bir kısıtlama var; önce kaldır.');
  const actorNickname = await restrictionActorNickname(db, actor.id);
  const inserted = (await db.query<{ id: string }>(`INSERT INTO afilli_account_restrictions
    (user_id,user_nickname,restriction_type,actor_id,actor_nickname,reason,expires_at)
    VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
  [userId, target.nickname, type, actor.id, actorNickname, reason, expiresAt])).rows[0];
  await audit(db, actor.id, `account.${type}`, 'account_restriction', inserted.id, reason, {
    userId, nickname: target.nickname, type, expiresAt: expiresAt?.toISOString() ?? null,
  });
  return getAdminAccountRestrictions(userId, db);
}

export async function liftAdminAccountRestriction(
  db: PoolClient,
  actor: { id: string; role: AdminRole },
  userId: string,
  type: RestrictionType,
  reason: string,
) {
  if (await isPlatformOwner(db, userId)) return fail(403, 'Sahip hesabındaki kısıtlama yönetilemez.');
  const target = await accountDetails(db, userId);
  checkTargetPermission(actor, target);
  const actorNickname = await restrictionActorNickname(db, actor.id);
  const changed = await db.query(`UPDATE afilli_account_restrictions
    SET ended_at=clock_timestamp(),ended_by=$3,ended_by_nickname=$4,end_reason=$5
    WHERE user_id=$1 AND restriction_type=$2 AND ended_at IS NULL
      AND (expires_at IS NULL OR expires_at>clock_timestamp()) RETURNING id`,
  [userId, type, actor.id, actorNickname, reason]);
  if (changed.rowCount) {
    await audit(db, actor.id, `account.${type}.lift`, 'account_restriction', changed.rows[0].id, reason, {
      userId, nickname: target.nickname, type, liftedCount: changed.rowCount,
    });
  }
  return getAdminAccountRestrictions(userId, db);
}
