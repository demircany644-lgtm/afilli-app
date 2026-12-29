import { pool, type PoolClient } from '@workspace/db';
import { AFILLI_BOT_ID, AFILLI_BOT_MODEL } from './afilli-bot-identity';

type Db = PoolClient | typeof pool;
type AfilliBotCapability = 'public_room_greeting' | 'public_room_mentioned_reply';
type CapabilityContext = {
  actorId: string;
  roomId: string;
  sourceMessageId?: string;
};

export const AFILLI_BOT_ALLOWED_CAPABILITIES = Object.freeze([
  'public_room_greeting',
  'public_room_mentioned_reply',
] as const);

const allowedCapabilities = new Set<string>(AFILLI_BOT_ALLOWED_CAPABILITIES);

function deniedCategory(capability: unknown) {
  if (capability === 'admin_access' || capability === 'admin_panel_access') return 'admin_access';
  if (capability === 'account_change' || capability === 'change_account') return 'account_change';
  if (capability === 'ban_user' || capability === 'block_user' || capability === 'mute_user') return 'moderation_action';
  if (capability === 'read_private_data' || capability === 'read_private_messages') return 'private_data_read';
  return 'unknown';
}

async function recordDenied(db: Db, capability: unknown) {
  await db.query(`INSERT INTO ai_bot_diagnostics(scope,outcome,model,error_code)
    VALUES('group','error',$1,$2)`, [AFILLI_BOT_MODEL, `capability_denied:${deniedCategory(capability)}`]);
}

function isBotMention(body: string, nickname: string) {
  for (const name of ['AfilliBot', 'Afilli Bot', nickname]) {
    const escaped = name.trim().split(/\s+/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
    if (new RegExp(`(^|[^\\p{L}\\p{N}_])@${escaped}(?![\\p{L}\\p{N}_])`, 'iu').test(body)) return true;
  }
  return false;
}

/**
 * This is the only capability gate for bot actions. The model receives no
 * callable tools; the two allowed actions can only be invoked by server code
 * with a matching, current public-room event.
 */
export async function authorizeAfilliBotCapability(
  capability: unknown,
  context: CapabilityContext,
  db: Db = pool,
) {
  let authorized = false;
  if (typeof capability === 'string' && allowedCapabilities.has(capability)
    && context.actorId !== AFILLI_BOT_ID) {
    const bot = (await db.query<{ nickname: string }>(`SELECT u.nickname FROM community_users u
      WHERE u.id=$1 AND NOT EXISTS(SELECT 1 FROM afilli_auth_accounts a WHERE a.user_id=u.id)`,
    [AFILLI_BOT_ID])).rows[0];
    if (bot) {
      if (capability === 'public_room_greeting' && !context.sourceMessageId) {
        authorized = !!(await db.query(`SELECT 1 FROM chat_room_presence p
          JOIN community_chat_rooms r ON r.id=p.room_id
          JOIN community_users u ON u.id=p.user_id
          WHERE p.room_id=$1 AND p.user_id=$2 AND p.expires_at>clock_timestamp()
            AND r.closed_at IS NULL AND (r.expires_at IS NULL OR r.expires_at>clock_timestamp())
          LIMIT 1`, [context.roomId, context.actorId])).rowCount;
      } else if (capability === 'public_room_mentioned_reply' && context.sourceMessageId) {
        const source = (await db.query<{ body: string; nickname: string }>(`SELECT m.body,u.nickname
          FROM community_chat_messages m
          JOIN community_chat_rooms r ON r.id=m.room_id
          JOIN community_users u ON u.id=m.sender_id
          WHERE m.id=$1 AND m.sender_id=$2 AND m.room_id=$3 AND m.deleted_at IS NULL
            AND r.closed_at IS NULL AND (r.expires_at IS NULL OR r.expires_at>clock_timestamp())
          LIMIT 1`, [context.sourceMessageId, context.actorId, context.roomId])).rows[0];
        authorized = !!source && isBotMention(source.body, bot.nickname);
      }
    }
  }

  if (!authorized) await recordDenied(db, capability);
  return authorized;
}

export type { AfilliBotCapability };
