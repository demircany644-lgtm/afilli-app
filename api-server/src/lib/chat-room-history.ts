import type { PoolClient } from '@workspace/db';
import { fail, parse, uuid } from './community';
import { roomAdmin } from './chat-room-access';
import { GetChatRoomHistoryQueryParams } from '@workspace/api-zod';

const PAGE_SIZE = 20;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
type HistoryQuery = {
  action?: 'community_chat.room_close' | 'community_chat.room_reopen' | 'community_chat.room_archive';
  cursor?: string;
  startDate?: string;
  endDate?: string;
};

function calendarDay(value: string | undefined) {
  if (value === undefined) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '0001-01-01'
    || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value)
    return fail(400, 'Geçerli bir tarih gir (YYYY-AA-GG).');
  return value;
}

/** Read the existing immutable audit, never current profile names/roles or private changes. */
export async function getRoomHistory(db: PoolClient, roomId: string, userId: string, query: HistoryQuery = {}) {
  if (!await roomAdmin(db, userId)) return fail(403, 'Oda yönetim geçmişi yalnızca yöneticilere açık.');
  const id = uuid(roomId).toLowerCase();
  if (!(await db.query('SELECT 1 FROM community_chat_rooms WHERE id=$1', [id])).rowCount)
    return fail(404, 'Oda bulunamadı.');
  const { action, cursor } = parse(GetChatRoomHistoryQueryParams, query) as HistoryQuery;
  const start = calendarDay(query.startDate), end = calendarDay(query.endDate);
  if (start && end && start > end) return fail(400, 'Başlangıç tarihi bitiş tarihinden sonra olamaz.');
  const scope = [id, action ?? '', start ?? '', end ?? ''].join('|');
  let before: string | null = null, beforeId: string | null = null;
  if (cursor !== undefined) {
    const parts = cursor.split('|');
    if (cursor.length > 256 || parts.length !== 6 || parts.slice(0, 4).join('|') !== scope || !timestamp.test(parts[4]))
      return fail(400, 'Geçersiz oda geçmişi sayfası.');
    const date = new Date(parts[4]);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 23) !== parts[4].slice(0, 23))
      return fail(400, 'Geçersiz oda geçmişi tarihi.');
    before = parts[4]; // Keep PostgreSQL microseconds; Date would truncate them.
    beforeId = uuid(parts[5]);
  }
  const result = await db.query<{
    id: string; action: 'community_chat.room_close' | 'community_chat.room_reopen' | 'community_chat.room_archive';
    actorId: string; reason: string | null; createdAt: Date; cursorDate: string;
  }>(`SELECT a.id,a.action,a.actor_id AS "actorId",nullif(a.reason,'') AS reason,a.created_at AS "createdAt",
      to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorDate"
    FROM admin_audit a
    WHERE a.target_type='community_chat_room' AND lower(a.target_id)=$1
      AND a.action IN ('community_chat.room_close','community_chat.room_reopen','community_chat.room_archive')
      AND ($2::timestamptz IS NULL OR (a.created_at,a.id)<($2::timestamptz,$3::uuid))
      AND ($5::text IS NULL OR a.action=$5)
      AND ($6::date IS NULL OR a.created_at >= ($6::date::timestamp AT TIME ZONE 'Europe/Istanbul'))
      AND ($7::date IS NULL OR a.created_at < (($7::date+1)::timestamp AT TIME ZONE 'Europe/Istanbul'))
    ORDER BY a.created_at DESC,a.id DESC LIMIT $4`, [id, before, beforeId, PAGE_SIZE + 1, action ?? null, start, end]);
  const page = result.rows.slice(0, PAGE_SIZE), last = page.at(-1);
  return {
    items: page.map(({ cursorDate: _cursor, ...entry }) => entry),
    nextCursor: result.rows.length > PAGE_SIZE && last ? `${scope}|${last.cursorDate}|${last.id}` : null,
  };
}
