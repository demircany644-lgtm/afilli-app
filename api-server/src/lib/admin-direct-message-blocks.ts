import { pool, type PoolClient } from '@workspace/db';
import type { AdminRole } from '@workspace/api-zod';
import { fail } from './community';
import { audit } from './admin';
import { canManageRole } from './role-policy';
import { isPlatformOwner } from './platform-owner';
import { directEvent } from './direct-events';

type Db = PoolClient | typeof pool;
type BlockQuery = {
  q?: string;
  fromDate?: string;
  toDate?: string;
  offset?: number;
};

function isCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export async function getAdminDirectMessageBlocks(query: BlockQuery, db: Db = pool) {
  const q = query.q?.trim() ?? '';
  const fromDate = query.fromDate ?? null;
  const toDate = query.toDate ?? null;
  const offset = query.offset ?? 0;
  if ((fromDate && !isCalendarDate(fromDate)) || (toDate && !isCalendarDate(toDate))) {
    return fail(400, 'Tarih YYYY-AA-GG biçiminde geçerli bir takvim günü olmalı.');
  }
  if (fromDate && toDate && fromDate > toDate) return fail(400, 'Başlangıç tarihi bitiş tarihinden sonra olamaz.');
  const pattern = q ? `%${q}%` : null;
  const filters = `($1::text IS NULL OR b.blocker_id ILIKE $1 OR blocker.nickname ILIKE $1
      OR b.blocked_id ILIKE $1 OR blocked.nickname ILIKE $1)
    AND ($2::date IS NULL OR b.created_at >= ($2::date::timestamp AT TIME ZONE 'Europe/Istanbul'))
    AND ($3::date IS NULL OR b.created_at < (($3::date + 1)::timestamp AT TIME ZONE 'Europe/Istanbul'))`;
  const params = [pattern, fromDate, toDate];
  const [rows, total] = await Promise.all([
    db.query<{
      blockerId: string;
      blockerNickname: string;
      blockedId: string;
      blockedNickname: string;
      createdAt: Date;
    }>(`SELECT b.blocker_id AS "blockerId",blocker.nickname AS "blockerNickname",
        b.blocked_id AS "blockedId",blocked.nickname AS "blockedNickname",b.created_at AS "createdAt"
      FROM direct_message_blocks b
      JOIN community_users blocker ON blocker.id=b.blocker_id
      JOIN community_users blocked ON blocked.id=b.blocked_id
      WHERE ${filters}
      ORDER BY b.created_at DESC,b.blocker_id,b.blocked_id
      LIMIT 25 OFFSET $4`, [...params, offset]),
    db.query<{ total: number }>(`SELECT count(*)::int AS total FROM direct_message_blocks b
      JOIN community_users blocker ON blocker.id=b.blocker_id
      JOIN community_users blocked ON blocked.id=b.blocked_id
      WHERE ${filters}`, params),
  ]);
  const count = total.rows[0]?.total ?? 0;
  return {
    items: rows.rows.map(row => ({ ...row, createdAt: new Date(row.createdAt).toISOString() })),
    total: count,
    nextOffset: offset + 25 < count ? offset + 25 : null,
  };
}

export async function liftAdminDirectMessageBlock(
  db: PoolClient,
  actor: { id: string; role: AdminRole },
  blockerId: string,
  blockedId: string,
  reason: string,
) {
  if (blockerId === blockedId) return fail(400, 'Geçersiz engel kaydı.');
  if (actor.id === blockerId || actor.id === blockedId) {
    return fail(409, 'Kendi özel mesaj engellerini kullanıcı ayarlarından yönetmelisin.');
  }
  const block = (await db.query<{ createdAt: Date }>(`SELECT created_at AS "createdAt"
    FROM direct_message_blocks WHERE blocker_id=$1 AND blocked_id=$2 FOR UPDATE`, [blockerId, blockedId])).rows[0];
  if (!block) return fail(404, 'Bu engel kaydı artık bulunmuyor.');

  const people = (await db.query<{ id: string; nickname: string; role: AdminRole }>(`SELECT u.id,u.nickname,a.role
    FROM community_users u JOIN afilli_auth_accounts a ON a.user_id=u.id
    WHERE u.id=ANY($1::text[])`, [[blockerId, blockedId]])).rows;
  const blocker = people.find(person => person.id === blockerId);
  const blocked = people.find(person => person.id === blockedId);
  if (!blocker || !blocked) return fail(404, 'Engel kaydındaki hesap bulunamadı.');
  if (await isPlatformOwner(db, blockerId) || await isPlatformOwner(db, blockedId)) {
    return fail(403, 'Sahip hesabını içeren engel yönetici panelinden değiştirilemez.');
  }
  if (!canManageRole(actor.role, blocker.role) || !canManageRole(actor.role, blocked.role)) {
    return fail(403, 'Bu engel kaydındaki hesaplardan biri mevcut rol seviyenden yüksek.');
  }

  const removed = await db.query(`DELETE FROM direct_message_blocks
    WHERE blocker_id=$1 AND blocked_id=$2 RETURNING blocker_id`, [blockerId, blockedId]);
  if (!removed.rowCount) return fail(404, 'Bu engel kaydı artık bulunmuyor.');
  await audit(db, actor.id, 'direct_message_block.lift', 'direct_message_block',
    `${blockerId}->${blockedId}`, reason, {
      blockerId,
      blockerNickname: blocker.nickname,
      blockedId,
      blockedNickname: blocked.nickname,
      blockCreatedAt: new Date(block.createdAt).toISOString(),
    });

  const pair = (await db.query<{ id: string; user_low: string; user_high: string }>(`SELECT id,user_low,user_high
    FROM conversations
    WHERE user_low=least($1::text,$2::text) AND user_high=greatest($1::text,$2::text)
    FOR UPDATE`, [blockerId, blockedId])).rows[0];
  if (pair) await directEvent(db, pair, pair.id, 'sync', true);
  return { lifted: true };
}
