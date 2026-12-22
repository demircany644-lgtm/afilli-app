import { pool, type PoolClient } from '@workspace/db';
import type {
  CommunityChatChangePage, CommunityChatMessage, CommunityChatMessagePage, CommunityChatOnline,
  CommunityChatRoom, CommunityChatRoomNotice, CommunityChatRoomPaymentSettings, CommunityChatRoomRequest, CommunityChatRoomsResponse, CommunityChatSettings, CommunityChatState,
} from '@workspace/api-zod';
import { COMMUNITY_CHAT_SHARED_ROOM_ID, COMMUNITY_CHAT_WRITER_ROOM_ID } from '@workspace/db';
import { publicBook } from './book-access';
import { staffIdentitySql } from './staff-styling';
import { AFILLI_BOT_ID } from './afilli-bot-identity';
import { assertCommunityChatTermModerationSchema } from './community-chat-term-moderation';

export const COMMUNITY_CHAT_RADIO_URL = 'https://trkvz-radyolar.ercdn.net/radyoturkuvaz/playlist.m3u8';

export async function ensureCommunityChatPreferencesSchema(db: typeof pool | PoolClient = pool) {
  await db.query(`DO $community_chat_preferences$
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtext('community_chat_user_preferences_schema'));
      ALTER TABLE community_chat_user_preferences
        ADD COLUMN IF NOT EXISTS staff_text_color text,
        ADD COLUMN IF NOT EXISTS staff_bubble_color text,
        ADD COLUMN IF NOT EXISTS staff_name_color text,
        ADD COLUMN IF NOT EXISTS staff_style_permission boolean NOT NULL DEFAULT false;
      -- Preserve the older saved colors while widening to the current palette.
      ALTER TABLE community_chat_user_preferences
        DROP CONSTRAINT IF EXISTS community_chat_user_preferences_room_color,
        DROP CONSTRAINT IF EXISTS community_chat_user_preferences_room_color_v2,
        DROP CONSTRAINT IF EXISTS community_chat_user_preferences_staff_text_color,
        DROP CONSTRAINT IF EXISTS community_chat_user_preferences_staff_bubble_color,
        DROP CONSTRAINT IF EXISTS community_chat_user_preferences_staff_name_color;
      ALTER TABLE community_chat_user_preferences
        ADD CONSTRAINT community_chat_user_preferences_room_color_v2
          CHECK (room_color IS NULL OR room_color IN
            ('blue','green','pink','orange','purple','lilac','violet','aqua','ice_blue','burgundy','light_burgundy')),
        ADD CONSTRAINT community_chat_user_preferences_staff_text_color
          CHECK (staff_text_color IS NULL OR staff_text_color IN
            ('gold','purple','lilac','burgundy','pink','blue','aqua_blue','ice_blue','dark_purple','black','white')),
        ADD CONSTRAINT community_chat_user_preferences_staff_bubble_color
          CHECK (staff_bubble_color IS NULL OR staff_bubble_color IN
            ('gold','purple','lilac','burgundy','pink','blue','aqua_blue','ice_blue','dark_purple','black')),
        ADD CONSTRAINT community_chat_user_preferences_staff_name_color
          CHECK (staff_name_color IS NULL OR staff_name_color IN
            ('gold','purple','lilac','burgundy','pink','blue','aqua_blue','ice_blue','dark_purple','black','white'));
    END
  $community_chat_preferences$`);
}

export async function ensureCommunityChatGuestSessionsSchema(db: typeof pool | PoolClient = pool) {
  await db.query(`CREATE TABLE IF NOT EXISTS community_chat_guest_sessions (
    token_hash text PRIMARY KEY,
    user_id text NOT NULL REFERENCES community_users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
  )`);
  await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS community_chat_guest_session_user
    ON community_chat_guest_sessions(user_id)`);
  await db.query(`CREATE INDEX IF NOT EXISTS community_chat_guest_session_expiry
    ON community_chat_guest_sessions(expires_at)`);
}

export async function ensureCommunityChatRoomRequestStatusSchema(db: typeof pool | PoolClient = pool) {
  const requestStatusCheck = await db.query<{ definition: string }>(`SELECT pg_get_constraintdef(oid) AS definition
    FROM pg_constraint WHERE conrelid='community_chat_room_requests'::regclass
      AND conname='community_chat_room_request_status'`);
  if (!requestStatusCheck.rows[0]?.definition.includes('cancelled')) {
    await db.query(`ALTER TABLE community_chat_room_requests
      DROP CONSTRAINT IF EXISTS community_chat_room_request_status;
      ALTER TABLE community_chat_room_requests ADD CONSTRAINT community_chat_room_request_status
      CHECK (status IN ('pending','approved','rejected','cancelled'))`);
  }
}

export async function ensureChatRoomPrivateReadSchema(db: typeof pool | PoolClient = pool) {
  await db.query(`ALTER TABLE chat_room_private_messages
    ADD COLUMN IF NOT EXISTS read_at timestamptz DEFAULT now()`);
  await db.query(`CREATE INDEX IF NOT EXISTS chat_room_private_unread
    ON chat_room_private_messages(room_id,recipient_id,sender_id,sequence) WHERE read_at IS NULL`);
}

export async function ensureWriterChatRoom(db: typeof pool | PoolClient = pool) {
  const ownsTransaction = db === pool;
  const connection: PoolClient = ownsTransaction ? await pool.connect() : db as PoolClient;
  try {
    if (ownsTransaction) await connection.query('BEGIN');
    for (const roomId of [COMMUNITY_CHAT_SHARED_ROOM_ID, COMMUNITY_CHAT_WRITER_ROOM_ID]) {
      await connection.query('SELECT pg_advisory_xact_lock(hashtext($1))',
        [`community-chat-room-content:${roomId}`]);
    }
    await connection.query(`INSERT INTO community_chat_rooms(id,title,description,is_system)
      SELECT $1,'Yazar Sohbeti','Afilli içinden açılan ortak yazar sohbeti.',true
      WHERE NOT EXISTS(SELECT 1 FROM admin_audit WHERE action='community_chat.room_delete'
        AND target_type='community_chat_room' AND target_id=$1::uuid::text)
      ON CONFLICT(id) DO NOTHING`, [COMMUNITY_CHAT_WRITER_ROOM_ID]);
    await connection.query(`INSERT INTO community_chat_rooms(id,title,description,is_system)
      SELECT $1,'Afilli – Ana Sohbet 1','Afilli ortak sohbet odası',true
      WHERE NOT EXISTS(SELECT 1 FROM admin_audit WHERE action='community_chat.room_delete'
        AND target_type='community_chat_room' AND target_id=$1::uuid::text)
      ON CONFLICT(id) DO NOTHING`, [COMMUNITY_CHAT_SHARED_ROOM_ID]);
    if (ownsTransaction) await connection.query('COMMIT');
  } catch (error) {
    if (ownsTransaction) await connection.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    if (ownsTransaction) connection.release();
  }
}

export async function assertCommunityChatSchema() {
  await ensureCommunityChatGuestSessionsSchema();
  const result = await pool.query<{ missing: string[] }>(`SELECT array_agg(name) FILTER (WHERE to_regclass(name) IS NULL) AS missing
    FROM unnest(ARRAY['community_chat_uploads','community_chat_messages','community_chat_message_reactions','community_chat_mutes','community_chat_settings','community_chat_staff_role_appearances','community_chat_user_preferences','community_chat_rooms','community_chat_room_requests','community_chat_room_mutes','community_chat_room_notices','community_chat_room_payment_settings','community_chat_guest_sessions','community_chat_banned_terms','community_chat_term_states','community_chat_term_violations','chat_room_presence','chat_room_bans','chat_room_themes','chat_room_private_messages']) AS t(name)`);
  if (result.rows[0]?.missing?.length) {
    throw new Error(`Community chat schema is incomplete: ${result.rows[0].missing.join(', ')}`);
  }
  const chatColumns = await pool.query<{ present: boolean }>(`SELECT count(*)=3 AS present
    FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='community_chat_messages' AND column_name IN ('shared_book_id','reply_to_id','room_id')`);
  if (!chatColumns.rows[0]?.present) throw new Error('Community chat schema is missing a required shared-book, reply, or room column.');
  const roomClosureColumn = await pool.query<{ present: boolean }>(`SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='community_chat_rooms' AND column_name='closed_at'
  ) AS present`);
  if (!roomClosureColumn.rows[0]?.present) throw new Error('Community chat schema is missing the room closure status column.');
  if (!(await pool.query(`SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema()
    AND table_name='community_chat_rooms' AND column_name='archived_at'`)).rowCount)
    throw new Error('Community chat schema is missing permanent room archive status.');
  const roomReopenColumn = await pool.query<{ present: boolean }>(`SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='community_chat_rooms' AND column_name='reopened_at'
  ) AS present`);
  if (!roomReopenColumn.rows[0]?.present) throw new Error('Community chat schema is missing the room reopening status column.');
  const expiryColumn = await pool.query<{ present: boolean }>(`SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='community_chat_rooms' AND column_name='expires_at'
  ) AS present`);
  if (!expiryColumn.rows[0]?.present) throw new Error('Community chat schema is missing the room expiry column.');
  const paymentColumns = await pool.query<{ request_columns: boolean; settings_columns: boolean }>(`SELECT
    (SELECT count(*)=6 FROM information_schema.columns WHERE table_schema=current_schema()
      AND table_name='community_chat_room_requests'
      AND column_name IN ('fee_try','duration_days','receipt_client_id','receipt_content_type','receipt_size','receipt_ready')) AS request_columns,
    (SELECT count(*)=6 FROM information_schema.columns WHERE table_schema=current_schema()
      AND table_name='community_chat_room_payment_settings'
      AND column_name IN ('fee_try','duration_days','payment_in','payee_name','payment_description','updated_at')) AS settings_columns`);
  if (!paymentColumns.rows[0]?.request_columns || !paymentColumns.rows[0]?.settings_columns) {
    throw new Error('Community chat schema is missing paid-room request or payment configuration columns.');
  }
  await ensureChatRoomPrivateReadSchema();
  await ensureCommunityChatRoomRequestStatusSchema();
  await ensureCommunityChatPreferencesSchema();
  await ensureWriterChatRoom();
  await assertCommunityChatTermModerationSchema();
}

type MessageRow = {
  id: string;
  sender_id: string;
  nickname: string;
  avatar: string | null;
  staff: CommunityChatMessage['sender']['staff'];
  username_color: string | null;
  is_guest: boolean;
  staff_style: CommunityChatMessage['sender']['staffStyle'];
  membership_tier: CommunityChatMessage['sender']['membershipTier'];
  avatar_frame: CommunityChatMessage['sender']['avatarFrame'];
  client_id: string;
  sequence: string;
  change_sequence: string;
  body: string;
  type: CommunityChatMessage['type'];
  gif: CommunityChatMessage['gif'];
  style: CommunityChatMessage['style'];
  highlighted_until: Date | null;
  media_id: string | null;
  shared_book: CommunityChatMessage['sharedBook'] | null;
  reply_to: CommunityChatMessage['replyTo'] | null;
  like_count: number;
  liked_by_me: boolean;
  reactions: CommunityChatMessage['reactions'];
  reply_count: number;
  is_room_operator: boolean;
  duration_ms: number | null;
  created_at: Date;
  deleted_at: Date | null;
  media_expires_at: Date | null;
};

function message(row: MessageRow): CommunityChatMessage {
  const mediaExpired = !!row.media_expires_at && row.media_expires_at.getTime() <= Date.now()
    && (row.type === 'photo' || row.type === 'gif');
  return {
    id: row.id,
    sender: { id: row.sender_id, nickname: row.nickname, avatar: row.avatar, staff: row.staff,
      usernameColor: row.username_color, isGuest: row.is_guest, staffStyle: row.staff_style,
      membershipTier: row.membership_tier,
      avatarFrame: row.avatar_frame,
      ...(row.is_room_operator ? { isRoomOperator: true } : {}) },
    clientId: row.client_id,
    sequence: String(row.sequence),
    changeSequence: String(row.change_sequence),
    body: row.deleted_at ? '' : row.body,
    type: row.type,
    gif: mediaExpired || row.deleted_at ? null : row.gif,
    mediaId: row.deleted_at ? null : row.media_id,
    sharedBook: row.deleted_at ? null : row.shared_book,
    replyTo: row.deleted_at ? null : row.reply_to,
    durationMs: row.deleted_at ? null : row.duration_ms,
    createdAt: new Date(row.created_at),
    deletedAt: row.deleted_at ? new Date(row.deleted_at) : null,
    mediaExpiresAt: row.media_expires_at ? new Date(row.media_expires_at) : null,
    mediaExpired,
    likeCount: row.deleted_at ? 0 : row.like_count,
    likedByMe: row.deleted_at ? false : row.liked_by_me,
    reactions: row.deleted_at ? [] : row.reactions,
    replyCount: row.deleted_at ? 0 : row.reply_count,
    style: row.deleted_at ? null : row.style,
    highlightedUntil: row.deleted_at ? null : row.highlighted_until ? new Date(row.highlighted_until) : null,
  };
}

const senderIdentity = staffIdentitySql('u.id', '$2');
const replyIdentity = staffIdentitySql('ru.id', '$2');
const bookAuthorIdentity = staffIdentitySql('bu.id', '$2');
const MESSAGE_SELECT = `SELECT m.id,m.sender_id,u.nickname,u.avatar,
  ${senderIdentity.staff} AS staff,${senderIdentity.usernameColor} AS username_color,
  ${senderIdentity.isGuest} AS is_guest,${senderIdentity.staffStyle} AS staff_style,
  CASE WHEN m.room_id='00000000-0000-0000-0000-000000000000'::uuid THEN
    (SELECT cm.tier FROM community_chat_memberships cm WHERE cm.user_id=u.id AND cm.revoked_at IS NULL
      AND cm.starts_at<=clock_timestamp() AND cm.expires_at>clock_timestamp()
      ORDER BY cm.expires_at DESC,cm.created_at DESC LIMIT 1)
    ELSE NULL END AS membership_tier,
  CASE WHEN m.room_id='00000000-0000-0000-0000-000000000000'::uuid THEN
    (SELECT CASE
        WHEN p.preferences->>'avatarFrame'='violet' AND cm.tier<>'premium' THEN NULL
        ELSE p.preferences->>'avatarFrame'
      END
      FROM community_chat_memberships cm
      JOIN community_chat_membership_preferences p ON p.user_id=cm.user_id
      WHERE cm.user_id=u.id AND cm.revoked_at IS NULL
        AND cm.starts_at<=clock_timestamp() AND cm.expires_at>clock_timestamp()
      ORDER BY cm.expires_at DESC,cm.created_at DESC LIMIT 1)
    ELSE NULL END AS avatar_frame,
  m.client_id,m.sequence::text,m.change_sequence::text,m.body,m.type,m.gif,m.style,m.media_id,m.duration_ms,
  CASE WHEN m.highlighted_until>clock_timestamp() THEN m.highlighted_until ELSE NULL END AS highlighted_until,
  CASE WHEN b.id IS NULL OR m.deleted_at IS NOT NULL OR NOT ${publicBook('b')} THEN NULL
    ELSE json_build_object('id',b.id,'title',b.title,'coverUrl',b.cover,
      'author',json_build_object('id',bu.id,'nickname',bu.nickname,'avatar',bu.avatar,
        'staff',${bookAuthorIdentity.staff},'usernameColor',${bookAuthorIdentity.usernameColor},
        'isGuest',${bookAuthorIdentity.isGuest},'staffStyle',${bookAuthorIdentity.staffStyle})) END AS shared_book,
  CASE WHEN rm.id IS NULL OR rm.deleted_at IS NOT NULL THEN NULL
    ELSE json_build_object('id',rm.id,'sender',json_build_object('id',ru.id,'nickname',ru.nickname,'avatar',ru.avatar,
       'staff',${replyIdentity.staff},'usernameColor',${replyIdentity.usernameColor},
       'isGuest',${replyIdentity.isGuest},'staffStyle',${replyIdentity.staffStyle},
       'isRoomOperator',coalesce(rr.owner_id=rm.sender_id,false)),
      'body',rm.body,'type',rm.type) END AS reply_to,
  (r.owner_id=m.sender_id) AS is_room_operator,
  (SELECT count(*)::int FROM community_chat_message_reactions r WHERE r.message_id=m.id AND r.kind='like') AS like_count,
  EXISTS(SELECT 1 FROM community_chat_message_reactions r WHERE r.message_id=m.id AND r.user_id=$2 AND r.kind='like') AS liked_by_me,
  coalesce((SELECT json_agg(json_build_object('emoji',r.emoji,'count',r.count,'selected',r.selected) ORDER BY r.emoji)
    FROM (SELECT emoji,count(*)::int AS count,coalesce(bool_or(user_id=$2),false) AS selected
      FROM community_chat_message_reactions WHERE message_id=m.id AND kind='reaction' GROUP BY emoji) r), '[]'::json) AS reactions,
  (SELECT count(*)::int FROM community_chat_messages replies WHERE replies.reply_to_id=m.id AND replies.deleted_at IS NULL) AS reply_count,
  m.created_at,m.deleted_at,m.media_expires_at
  FROM community_chat_messages m JOIN community_users u ON u.id=m.sender_id
  LEFT JOIN community_chat_rooms r ON r.id=m.room_id
  LEFT JOIN community_chat_messages rm ON rm.id=m.reply_to_id
  LEFT JOIN community_users ru ON ru.id=rm.sender_id
  LEFT JOIN community_chat_rooms rr ON rr.id=rm.room_id
  LEFT JOIN authored_books b ON b.id=m.shared_book_id
  LEFT JOIN community_users bu ON bu.id=b.author_id`;

type ClearEventRow = {
  id: string;
  actor_id: string;
  client_id: string;
  nickname: string;
  avatar: string | null;
  staff: CommunityChatMessage['sender']['staff'];
  username_color: string | null;
  is_guest: boolean;
  staff_style: CommunityChatMessage['sender']['staffStyle'];
  sequence: string;
  change_sequence: string;
  created_at: Date;
};

export async function getLatestCommunityChatClearEvent(
  roomId: string,
  db: typeof pool | PoolClient = pool,
  viewerId: string | null = null,
): Promise<ClearEventRow | null> {
  const clearIdentity = staffIdentitySql('c.actor_id', '$2');
  const result = await db.query<ClearEventRow>(`WITH clear_events AS (
    SELECT a.id,a.actor_id,a.target_id::uuid AS room_id,
      coalesce(a.changes->>'clientId',a.id::text) AS client_id,
      (a.changes->>'eventSequence')::bigint AS sequence,
      (a.changes->>'changeSequence')::bigint AS change_sequence,a.created_at
    FROM admin_audit a
    WHERE a.action='community_chat.clear' AND a.target_type='community_chat_room'
      AND a.target_id=$1::text AND coalesce(a.changes->>'eventSequence','') ~ '^[0-9]{1,19}$'
      AND coalesce(a.changes->>'changeSequence','') ~ '^[0-9]{1,19}$'
    UNION ALL
    SELECT a.id,a.actor_id,a.target_id::uuid AS room_id,a.id::text AS client_id,
      max(m.sequence) AS sequence,max(m.change_sequence) AS change_sequence,a.created_at
    FROM admin_audit a
    JOIN community_chat_messages m ON m.room_id=$1::uuid AND m.deleted_at=a.created_at
    WHERE a.action='community_chat.clear' AND a.target_type='community_chat_room'
      AND a.target_id=$1::text
      AND (coalesce(a.changes->>'eventSequence','') !~ '^[0-9]{1,19}$'
        OR coalesce(a.changes->>'changeSequence','') !~ '^[0-9]{1,19}$')
    GROUP BY a.id,a.actor_id,a.target_id,a.created_at
    UNION ALL
    SELECT min(m.id::text)::uuid AS id,'__system__'::text AS actor_id,m.room_id,
      min(m.id::text) AS client_id,max(m.sequence) AS sequence,max(m.change_sequence) AS change_sequence,
      m.deleted_at AS created_at
    FROM community_chat_messages m
    WHERE m.room_id=$1::uuid AND m.deleted_at IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM admin_audit a
        WHERE a.action='community_chat.clear' AND a.target_type='community_chat_room'
          AND a.target_id=$1::text AND a.created_at=m.deleted_at
      )
    GROUP BY m.room_id,m.deleted_at
    HAVING count(*)>=10
  )
  SELECT c.id::text,c.actor_id,c.client_id,coalesce(u.nickname,'Afilli') AS nickname,
    u.avatar,${clearIdentity.staff} AS staff,${clearIdentity.usernameColor} AS username_color,
    ${clearIdentity.isGuest} AS is_guest,${clearIdentity.staffStyle} AS staff_style,
    c.sequence::text,c.change_sequence::text,c.created_at
  FROM clear_events c LEFT JOIN community_users u ON u.id=c.actor_id
  WHERE c.room_id=$1::uuid
  ORDER BY c.sequence DESC,c.created_at DESC,c.id DESC LIMIT 1`, [roomId, viewerId]);
  return result.rows[0] ?? null;
}

function clearEventMessage(row: ClearEventRow): CommunityChatMessage {
  return {
    id: row.id,
    sender: { id: row.actor_id, nickname: row.nickname, avatar: row.avatar, staff: row.staff,
      usernameColor: row.username_color, isGuest: row.is_guest, staffStyle: row.staff_style },
    clientId: row.client_id,
    sequence: String(row.sequence),
    changeSequence: String(row.change_sequence),
    body: 'Sohbet temizlendi',
    type: 'system',
    gif: null,
    mediaId: null,
    sharedBook: null,
    replyTo: null,
    durationMs: null,
    createdAt: new Date(row.created_at),
    deletedAt: null,
    mediaExpiresAt: null,
    mediaExpired: false,
    likeCount: 0,
    likedByMe: false,
    reactions: [],
    replyCount: 0,
    style: null,
    highlightedUntil: null,
  };
}

export async function getCommunityChatState(userId: string, roomId = COMMUNITY_CHAT_SHARED_ROOM_ID): Promise<CommunityChatState> {
  const result = await pool.query<{ isAdmin: boolean; isSuperAdmin: boolean; mutedUntil: Date | null; mutedScope: 'global' | 'room' | null; isRoomOperator: boolean }>(`SELECT
    EXISTS(SELECT 1 FROM afilli_auth_accounts a WHERE a.user_id=$1 AND NOT a.disabled AND a.role IN ('admin','management','superadmin')) AS "isAdmin",
    EXISTS(SELECT 1 FROM afilli_auth_accounts a WHERE a.user_id=$1 AND NOT a.disabled AND a.role='superadmin') AS "isSuperAdmin",
    coalesce(r.owner_id=$1,false) AS "isRoomOperator",
    coalesce(g.muted_until,rm.muted_until) AS "mutedUntil",
    CASE WHEN g.muted_until IS NOT NULL THEN 'global'
         WHEN rm.muted_until IS NOT NULL THEN 'room' ELSE NULL END AS "mutedScope"
    FROM (SELECT $2::uuid AS id) target
    LEFT JOIN community_chat_rooms r ON r.id=target.id
    LEFT JOIN community_chat_mutes g ON g.user_id=$1 AND g.muted_until>now()
    LEFT JOIN community_chat_room_mutes rm ON rm.room_id=target.id AND rm.user_id=$1 AND rm.muted_until>now()`, [userId, roomId]);
  const row = result.rows[0];
  return {
    userId,
    isAdmin: row?.isAdmin ?? false,
    isSuperAdmin: row?.isSuperAdmin ?? false,
    mutedUntil: row?.mutedUntil ? new Date(row.mutedUntil).toISOString() : null,
    mutedScope: row?.mutedScope ?? null,
    roomId,
    isRoomOperator: row?.isRoomOperator ?? false,
  };
}

export async function getCommunityChatRooms(userId: string): Promise<CommunityChatRoomsResponse> {
  await ensureWriterChatRoom();
  const [roomRows, requestRows, noticeRows] = await Promise.all([
    pool.query<CommunityChatRoom>(`SELECT r.id,r.title,r.description,r.is_system AS "isSystem",
        r.owner_id AS "operatorId",u.nickname AS "operatorNickname",r.created_at AS "createdAt",
        r.closed_at AS "closedAt",r.expires_at AS "expiresAt"
      FROM community_chat_rooms r
      LEFT JOIN community_users u ON u.id=r.owner_id
      WHERE r.closed_at IS NULL AND r.archived_at IS NULL
        AND (r.expires_at IS NULL OR r.expires_at>now())
        AND NOT EXISTS(SELECT 1 FROM chat_room_bans ban WHERE ban.room_id=r.id AND ban.user_id=$1
          AND ban.revoked_at IS NULL AND (ban.expires_at IS NULL OR ban.expires_at>clock_timestamp()))
      ORDER BY r.is_system DESC,r.created_at DESC,r.id`, [userId]),
    pool.query<CommunityChatRoomRequest>(`SELECT id,title,description,status,room_id AS "roomId",
        fee_try AS "feeTry",duration_days AS "durationDays",receipt_client_id AS "receiptClientId",
        receipt_ready AS "receiptReady",
        decision_reason AS "decisionReason",created_at AS "createdAt",decided_at AS "decidedAt"
      FROM community_chat_room_requests WHERE requester_id=$1
      ORDER BY created_at DESC,id DESC LIMIT 1`, [userId]),
     pool.query<CommunityChatRoomNotice>(`SELECT n.id,n.kind,n.room_id AS "roomId",coalesce(r.title,'') AS "roomTitle",
        n.message,n.created_at AS "createdAt"
       FROM community_chat_room_notices n LEFT JOIN community_chat_rooms r ON r.id=n.room_id
      WHERE n.recipient_id=$1 AND n.read_at IS NULL
      ORDER BY n.created_at DESC,n.id DESC LIMIT 20`, [userId]),
  ]);
  const request = requestRows.rows[0] ?? null;
  return {
    rooms: [
      ...roomRows.rows.map(room => ({
        ...room,
        createdAt: new Date(room.createdAt),
        closedAt: room.closedAt ? new Date(room.closedAt) : null,
        expiresAt: room.expiresAt ? new Date(room.expiresAt) : null,
      })),
    ],
    myRequest: request ? {
      ...request,
      createdAt: new Date(request.createdAt),
      decidedAt: request.decidedAt ? new Date(request.decidedAt) : null,
    } : null,
    roomNotices: noticeRows.rows.map(notice => ({ ...notice, createdAt: new Date(notice.createdAt) })),
  };
}

export async function getCommunityChatRoomPaymentSettings(): Promise<CommunityChatRoomPaymentSettings> {
  const result = await pool.query<{
    feeTry: number; durationDays: number; paymentIn: string; payeeName: string; paymentDescription: string;
  }>(`SELECT fee_try AS "feeTry",duration_days AS "durationDays",payment_in AS "paymentIn",
      payee_name AS "payeeName",payment_description AS "paymentDescription"
    FROM community_chat_room_payment_settings WHERE id=true`);
  return result.rows[0] ?? {
    feeTry: 100,
    durationDays: 30,
    paymentIn: '',
    payeeName: '',
    paymentDescription: '',
  };
}

export async function getCommunityChatSettings(): Promise<CommunityChatSettings> {
  const result = await pool.query<{ background_color: string; background_upload_id: string | null; room_theme: boolean }>(
    `SELECT CASE WHEN updated_by IS NOT NULL THEN background_color ELSE '#808080' END AS background_color,
       CASE WHEN updated_by IS NOT NULL THEN background_upload_id ELSE NULL END AS background_upload_id,
       updated_by IS NOT NULL AS room_theme
     FROM community_chat_settings WHERE id=true`,
  );
  return {
    roomTheme: result.rows[0]?.room_theme ?? false,
    backgroundColor: result.rows[0]?.background_color ?? '#808080',
    backgroundUploadId: result.rows[0]?.background_upload_id ?? null,
    radioStreamUrl: COMMUNITY_CHAT_RADIO_URL,
  };
}

export async function getCommunityChatOnline(
  roomId = COMMUNITY_CHAT_SHARED_ROOM_ID, viewerId = '',
): Promise<CommunityChatOnline> {
  const identity = staffIdentitySql('u.id', '$2');
  const typingUser = await pool.query<{ id: string; nickname: string }>(`SELECT u.id,u.nickname
    FROM community_users u
    JOIN chat_room_presence p ON p.user_id=u.id
    WHERE p.room_id=$1 AND p.expires_at>clock_timestamp()
      AND p.typing_until>clock_timestamp() AND p.typing_started_at IS NOT NULL
      AND u.online_visible
    GROUP BY u.id,u.nickname
    ORDER BY min(p.typing_started_at),u.id LIMIT 1`, [roomId]);
  const result = await pool.query<CommunityChatOnline['items'][number] & {
    total: string; isRoomOperator: boolean; directMessageBlockedByMe: boolean; directMessageBlockedMe: boolean;
    canCustomizeStaffStyle: boolean; canKickByRoomOperator: boolean;
  }>(`SELECT
      u.id,u.nickname,u.avatar,${identity.staff} AS staff,${identity.usernameColor} AS "usernameColor",
      ${identity.isGuest} AS "isGuest",${identity.staffStyle} AS "staffStyle",
      EXISTS(SELECT 1 FROM direct_message_blocks b WHERE b.blocker_id=$2 AND b.blocked_id=u.id) AS "directMessageBlockedByMe",
      EXISTS(SELECT 1 FROM direct_message_blocks b WHERE b.blocker_id=u.id AND b.blocked_id=$2) AS "directMessageBlockedMe",
      CASE WHEN EXISTS(SELECT 1 FROM afilli_auth_accounts manager WHERE manager.user_id=$2
          AND NOT manager.disabled AND manager.role IN ('admin','management','superadmin'))
        THEN coalesce((SELECT p.staff_style_permission FROM community_chat_user_preferences p WHERE p.user_id=u.id),false)
        ELSE false END AS "canCustomizeStaffStyle",
      CASE WHEN r.owner_id=$2 AND u.id<>$2
          AND NOT EXISTS(SELECT 1 FROM afilli_auth_accounts protected
            WHERE protected.user_id=u.id AND NOT protected.disabled
              AND protected.role IN ('admin','management','superadmin'))
          AND (EXISTS(SELECT 1 FROM afilli_auth_accounts active
              WHERE active.user_id=u.id AND NOT active.disabled)
            OR left(u.id,6)='guest_')
        THEN true ELSE false END AS "canKickByRoomOperator",
      CASE WHEN $1::uuid='00000000-0000-0000-0000-000000000000'::uuid THEN
        (SELECT cm.tier FROM community_chat_memberships cm WHERE cm.user_id=u.id AND cm.revoked_at IS NULL
          AND cm.starts_at<=clock_timestamp() AND cm.expires_at>clock_timestamp()
          ORDER BY cm.expires_at DESC,cm.created_at DESC LIMIT 1)
        ELSE NULL END AS "membershipTier",
      CASE WHEN $1::uuid='00000000-0000-0000-0000-000000000000'::uuid THEN
        (SELECT CASE
            WHEN p.preferences->>'avatarFrame'='violet' AND cm.tier<>'premium' THEN NULL
            ELSE p.preferences->>'avatarFrame'
          END
          FROM community_chat_memberships cm
          JOIN community_chat_membership_preferences p ON p.user_id=cm.user_id
          WHERE cm.user_id=u.id AND cm.revoked_at IS NULL
            AND cm.starts_at<=clock_timestamp() AND cm.expires_at>clock_timestamp()
          ORDER BY cm.expires_at DESC,cm.created_at DESC LIMIT 1)
        ELSE NULL END AS "avatarFrame",
      coalesce((SELECT bool_or(p.typing_until>clock_timestamp()) FROM chat_room_presence p
        WHERE p.room_id=$1 AND p.user_id=u.id AND p.expires_at>clock_timestamp()),false) AS "isTyping",
      count(*) OVER()::text AS total,(r.owner_id=u.id) AS "isRoomOperator"
    FROM community_users u
    LEFT JOIN community_chat_rooms r ON r.id=$1
    WHERE u.online_visible AND EXISTS(SELECT 1 FROM chat_room_presence p
      WHERE p.room_id=$1 AND p.user_id=u.id AND p.expires_at>clock_timestamp())
    ORDER BY u.last_seen DESC,u.id LIMIT 100`, [roomId, viewerId]);
  const items: Array<CommunityChatOnline['items'][number] & { isBot?: boolean }> = result.rows.map(({ id, nickname, avatar, staff, usernameColor, isGuest, staffStyle, directMessageBlockedByMe, directMessageBlockedMe, canCustomizeStaffStyle, canKickByRoomOperator, isRoomOperator, membershipTier, avatarFrame, isTyping }) => ({
    id, nickname, avatar, staff, usernameColor, isGuest, staffStyle, directMessageBlockedByMe, directMessageBlockedMe,
    canCustomizeStaffStyle, canKickByRoomOperator, membershipTier, avatarFrame, isTyping,
    ...(isRoomOperator ? { isRoomOperator: true } : {}),
  }));
  let botAdded = false;
  if (!items.some(item => item.id === AFILLI_BOT_ID)) {
    const bot = (await pool.query<{ id: string; nickname: string; avatar: string | null }>(
      'SELECT id,nickname,avatar FROM community_users WHERE id=$1', [AFILLI_BOT_ID],
    )).rows[0];
    if (bot) {
      items.unshift({ ...bot, staff: null, usernameColor: null, isGuest: false, staffStyle: null,
        directMessageBlockedByMe: false, directMessageBlockedMe: false, canCustomizeStaffStyle: false,
        canKickByRoomOperator: false,
        membershipTier: null, isBot: true });
      botAdded = true;
    }
  }
  return {
    count: Number(result.rows[0]?.total ?? 0) + (botAdded ? 1 : 0),
    items,
    typingUser: typingUser.rows[0] ?? null,
  };
}

export async function getCommunityChatMessages(cursor: string | undefined, userId: string, roomId = COMMUNITY_CHAT_SHARED_ROOM_ID): Promise<CommunityChatMessagePage> {
  const parsed = cursor === undefined ? null : BigInt(cursor);
  const clearEvent = await getLatestCommunityChatClearEvent(roomId, pool, userId);
  const rows = await pool.query<MessageRow>(
    `${MESSAGE_SELECT} WHERE m.room_id=$3 AND m.sequence>$4::bigint
      AND ($1::bigint IS NULL OR m.sequence<$1::bigint)
     ORDER BY m.sequence DESC LIMIT 51`, [parsed?.toString() ?? null, userId, roomId, clearEvent?.sequence ?? '0'],
  );
  const allItems = rows.rows.map(message);
  if (clearEvent) allItems.push(clearEventMessage(clearEvent));
  allItems.sort((a, b) => {
    const left = BigInt(a.sequence), right = BigInt(b.sequence);
    return left === right ? 0 : left > right ? -1 : 1;
  });
  const hasMore = allItems.length > 50;
  const items = allItems.slice(0, 50);
  const cursorResult = await pool.query<{ cursor: string }>(
    `SELECT greatest(
      coalesce((SELECT max(change_sequence) FROM community_chat_messages WHERE room_id=$1),0),
      coalesce((SELECT max((changes->>'changeSequence')::bigint) FROM admin_audit
         WHERE action='community_chat.clear' AND target_type='community_chat_room' AND target_id=$1::text
          AND coalesce(changes->>'changeSequence','') ~ '^[0-9]{1,19}$'),0)
    )::text AS cursor`, [roomId],
  );
  return {
    items,
    nextCursor: hasMore && items.length ? items[items.length - 1].sequence : null,
    changeCursor: cursorResult.rows[0]?.cursor ?? '0',
  };
}

export function getCommunityChatMessageById(id: string, userId: string, db?: typeof pool | PoolClient): Promise<CommunityChatMessage | null>;
export function getCommunityChatMessageById(id: string, db?: typeof pool | PoolClient): Promise<CommunityChatMessage | null>;
export async function getCommunityChatMessageById(
  id: string,
  userIdOrDb: string | typeof pool | PoolClient = '',
  db: typeof pool | PoolClient = pool,
): Promise<CommunityChatMessage | null> {
  const userId = typeof userIdOrDb === 'string' ? userIdOrDb : null;
  const queryDb = typeof userIdOrDb === 'string' ? db : userIdOrDb;
  const clearEvent = await getLatestCommunityChatClearEvent(
    (await queryDb.query<{ room_id: string }>('SELECT room_id FROM community_chat_messages WHERE id=$1', [id])).rows[0]?.room_id
      ?? COMMUNITY_CHAT_SHARED_ROOM_ID,
    queryDb,
    userId,
  );
  const result = await queryDb.query<MessageRow>(
    `${MESSAGE_SELECT} WHERE m.id=$1 AND m.sequence>$3::bigint`, [id, userId, clearEvent?.sequence ?? '0'],
  );
  return result.rows[0] ? message(result.rows[0]) : null;
}

export async function getCommunityChatChanges(after: string, userId: string, roomId = COMMUNITY_CHAT_SHARED_ROOM_ID): Promise<CommunityChatChangePage> {
  const clearEvent = await getLatestCommunityChatClearEvent(roomId, pool, userId);
  const rows = await pool.query<MessageRow>(
    `${MESSAGE_SELECT} WHERE m.room_id=$3 AND m.sequence>$4::bigint AND m.change_sequence>$1::bigint
     ORDER BY m.change_sequence LIMIT 101`, [after, userId, roomId, clearEvent?.sequence ?? '0'],
  );
  const allItems = rows.rows.map(message);
  if (clearEvent && BigInt(clearEvent.change_sequence) > BigInt(after)) {
    allItems.push(clearEventMessage(clearEvent));
  }
  allItems.sort((a, b) => {
    const left = BigInt(a.changeSequence), right = BigInt(b.changeSequence);
    return left === right ? 0 : left < right ? -1 : 1;
  });
  const hasMore = allItems.length > 100;
  const items = allItems.slice(0, 100);
  return {
    items,
    nextAfter: items[items.length - 1]?.changeSequence ?? after,
    hasMore,
  };
}
