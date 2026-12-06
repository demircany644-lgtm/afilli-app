import { pool, COMMUNITY_CHAT_SHARED_ROOM_ID, COMMUNITY_CHAT_WRITER_ROOM_ID, type PoolClient } from '@workspace/db';
import { transaction } from './community';
import { notifyCommunityChat } from './community-chat-events';

const EXPIRY_BATCH_SIZE = 25;

/** Read-only release gate; schema changes belong to development setup/Publish. */
export async function assertCommunityChatRoomWarningSchema(db: PoolClient | typeof pool = pool) {
  const result = await db.query<{ ready: boolean }>(`SELECT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid=to_regclass('community_chat_room_notices')
      AND conname='community_chat_room_notices_kind' AND contype='c' AND convalidated
      AND position('''room_expiring''::text' in pg_get_constraintdef(oid))>0
    ) AS ready`);
  if (!result.rows[0]?.ready) throw new Error(
    'Community chat room warnings require the updated room-notice constraint. Apply the development CHT schema setup, then publish the schema change. Startup does not run migrations.',
  );
}

/** The optional clock is for isolated boundary tests; HTTP callers cannot set it. */
export async function warnExpiringCommunityChatRooms(db: PoolClient, asOf?: Date) {
  const result = await db.query(`WITH instant AS MATERIALIZED (
      SELECT coalesce($1::timestamptz,statement_timestamp()) AS at
    ), due AS MATERIALIZED (
      SELECT r.id,r.owner_id,r.title,instant.at,
        'room-expiring:'||json_build_array(r.id,r.owner_id,
          to_char(r.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text AS event_key
      FROM community_chat_rooms r CROSS JOIN instant
      WHERE NOT r.is_system AND r.id<>$3::uuid AND r.id<>$4::uuid
        AND r.owner_id IS NOT NULL AND r.closed_at IS NULL AND r.archived_at IS NULL
        AND r.expires_at>instant.at AND r.expires_at<instant.at+interval '24 hours'
        AND EXISTS(SELECT 1 FROM community_chat_room_requests q
          WHERE q.room_id=r.id AND q.status='approved' AND q.fee_try>0)
        AND NOT EXISTS(SELECT 1 FROM community_chat_room_notices n
          WHERE n.event_key='room-expiring:'||json_build_array(r.id,r.owner_id,
            to_char(r.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text)
      ORDER BY r.expires_at,r.id LIMIT $2 FOR UPDATE OF r SKIP LOCKED
    )
    INSERT INTO community_chat_room_notices(room_id,recipient_id,kind,event_key,message,created_at)
    SELECT id,owner_id,'room_expiring',event_key,
      format('“%s” odasının süresinin dolmasına 24 saatten az kaldı. Süresi dolunca oda kapanacak; sohbet geçmişin ve ödeme kaydın korunacak.',title),at
    FROM due ON CONFLICT(event_key) DO NOTHING RETURNING id`,
  [asOf ?? null, EXPIRY_BATCH_SIZE, COMMUNITY_CHAT_SHARED_ROOM_ID, COMMUNITY_CHAT_WRITER_ROOM_ID]);
  return result.rowCount ?? 0;
}

export async function sweepExpiringCommunityChatRoomWarnings() {
  return transaction(db => warnExpiringCommunityChatRooms(db));
}

export async function sweepExpiredCommunityChatRooms() {
  return transaction(async db => {
    const due = await db.query<{
      id: string; owner_id: string | null; title: string; expires_at: Date; duration_days: number;
    }>(`SELECT r.id,r.owner_id,r.title,r.expires_at,q.duration_days
      FROM community_chat_rooms r JOIN community_chat_room_requests q ON q.room_id=r.id
      WHERE NOT r.is_system AND r.closed_at IS NULL AND r.expires_at IS NOT NULL AND r.expires_at<=now()
      ORDER BY r.expires_at,r.id LIMIT $1 FOR UPDATE OF r SKIP LOCKED`, [EXPIRY_BATCH_SIZE]);
    let closedCount = 0;
    for (const room of due.rows) {
      const closed = (await db.query<{ closed_at: Date }>(`UPDATE community_chat_rooms SET closed_at=now()
        WHERE id=$1 AND closed_at IS NULL AND expires_at<=now() RETURNING closed_at`, [room.id])).rows[0];
      if (!closed) continue;
      closedCount++;
      if (!room.owner_id) continue;
      const expiresAt = new Date(room.expires_at);
      await db.query(`INSERT INTO community_chat_room_notices(room_id,recipient_id,kind,event_key,message,created_at)
        VALUES($1,$2,'room_expired',$3,$4,$5) ON CONFLICT(event_key) DO NOTHING`,
      [room.id, room.owner_id, `room-expired:${room.id}:${expiresAt.toISOString()}`,
        `“${room.title}” odasının ${room.duration_days} günlük süresi sona erdi. Sohbet geçmişin ve ödeme kaydın korunuyor.`, new Date(closed.closed_at)]);
    }
    if (closedCount) await notifyCommunityChat(db, 'rooms');
    return { closed: closedCount, hasMore: due.rows.length === EXPIRY_BATCH_SIZE };
  });
}
