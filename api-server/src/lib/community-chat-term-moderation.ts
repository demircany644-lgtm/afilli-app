import { createHash } from 'node:crypto';
import { pool, type PoolClient } from '@workspace/db';
import type { CommunityChatMessageInput } from '@workspace/api-zod';
import { fail, transaction } from './community';
import { notifyCommunityChat } from './community-chat-events';
import { findCommunityChatBannedTerm, normalizeCommunityChatTerm } from './community-chat-term-matcher';
import { AFILLI_BOT_ID } from './afilli-bot-identity';
import {
  COMMUNITY_CHAT_TERM_MUTE_MESSAGE, COMMUNITY_CHAT_TERM_WARNING,
  communityChatAutomaticMuteReason as AUTOMATIC_MUTE_REASON,
} from './community-chat-term-messages';

export { findCommunityChatBannedTerm, normalizeCommunityChatTerm } from './community-chat-term-matcher';
export { COMMUNITY_CHAT_TERM_MUTE_MESSAGE, COMMUNITY_CHAT_TERM_WARNING, communityChatAutomaticMuteReason } from './community-chat-term-messages';

const MAX_BANNED_TERMS = 500;
export type CommunityChatWriteSource =
  | 'public_chat'
  | 'direct_message'
  | 'room_private_message'
  | 'book_comment'
  | 'bulletin_comment';
type ModeratedTextInput = { body: string; clientId: string };
export type CommunityChatModerationResult = {
  kind: 'blocked';
  violationNumber: 1 | 2;
  mutedUntil: string | null;
  replayed: boolean;
} | {
  kind: 'already-muted';
  mutedUntil: string;
};

export async function getCommunityChatTermViolationReplay(
  db: PoolClient,
  actorId: string,
  clientId: string,
  payloadHash: string,
): Promise<CommunityChatModerationResult | null> {
  const previous = (await db.query<{
    payload_hash: string; violation_number: 1 | 2; muted_until: Date | null;
  }>(`SELECT v.payload_hash,v.violation_number,v.muted_until
    FROM community_chat_term_violations v
    WHERE v.user_id=$1 AND v.client_id=$2 FOR UPDATE OF v`,
  [actorId, clientId])).rows[0];
  if (!previous) return null;
  if (previous.payload_hash !== payloadHash) return fail(409, 'Bu gönderim kimliği farklı bir içerik için kullanılmış.');
  return {
    kind: 'blocked', violationNumber: previous.violation_number,
    mutedUntil: previous.muted_until ? new Date(previous.muted_until).toISOString() : null,
    replayed: true,
  };
}

export async function ensureCommunityChatTermModerationSchema() {
  await pool.query(`CREATE TABLE IF NOT EXISTS community_chat_banned_terms (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),term text NOT NULL,normalized_term text NOT NULL,
    created_by text REFERENCES community_users(id) ON DELETE SET NULL,
    updated_by text REFERENCES community_users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT community_chat_banned_terms_term_length CHECK (length(trim(term)) BETWEEN 2 AND 80),
    CONSTRAINT community_chat_banned_terms_normalized_length CHECK (length(normalized_term) BETWEEN 2 AND 80)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS community_chat_term_states (
    user_id text PRIMARY KEY REFERENCES community_users(id) ON DELETE CASCADE,
    violation_count integer NOT NULL DEFAULT 0,reset_at timestamptz,updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT community_chat_term_states_count CHECK (violation_count BETWEEN 0 AND 2)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS community_chat_term_violations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL REFERENCES community_users(id) ON DELETE CASCADE,
    client_id uuid NOT NULL,payload_hash text NOT NULL,
    room_id uuid REFERENCES community_chat_rooms(id) ON DELETE CASCADE,
    source text NOT NULL DEFAULT 'public_chat',target_id text,
    banned_term_id uuid REFERENCES community_chat_banned_terms(id) ON DELETE SET NULL,
    matched_term text NOT NULL,violation_number integer NOT NULL,muted_until timestamptz,
    lifted_at timestamptz,lifted_by text REFERENCES community_users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT community_chat_term_violations_user_client UNIQUE (user_id,client_id),
    CONSTRAINT community_chat_term_violations_payload_hash CHECK (length(payload_hash)=64),
    CONSTRAINT community_chat_term_violations_matched_term_length CHECK (length(matched_term) BETWEEN 2 AND 80),
    CONSTRAINT community_chat_term_violations_number CHECK (violation_number IN (1,2)),
    CONSTRAINT community_chat_term_violations_source CHECK (source IN ('public_chat','direct_message','room_private_message','book_comment','bulletin_comment'))
  )`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS community_chat_banned_terms_normalized
    ON community_chat_banned_terms(normalized_term)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS community_chat_banned_terms_created
    ON community_chat_banned_terms(created_at,id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS community_chat_term_states_reset ON community_chat_term_states(reset_at)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS community_chat_term_violations_recent
    ON community_chat_term_violations(created_at,id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS community_chat_term_violations_user_recent
    ON community_chat_term_violations(user_id,created_at)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS community_chat_term_violations_source_recent
    ON community_chat_term_violations(source,created_at)`);
}

export async function assertCommunityChatTermModerationSchema() {
  const result = await pool.query<{ ready: boolean }>(`SELECT
    to_regclass('community_chat_banned_terms') IS NOT NULL
    AND to_regclass('community_chat_term_states') IS NOT NULL
    AND to_regclass('community_chat_term_violations') IS NOT NULL
    AND (SELECT count(*)=10 FROM information_schema.columns WHERE table_schema=current_schema()
      AND table_name='community_chat_term_violations'
      AND column_name IN ('user_id','client_id','payload_hash','matched_term','source','target_id',
        'muted_until','lifted_at','lifted_by','room_id'))
    AND (SELECT is_nullable='YES' FROM information_schema.columns WHERE table_schema=current_schema()
      AND table_name='community_chat_term_violations' AND column_name='room_id')
    AND EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='community_chat_term_violations'::regclass
      AND conname='community_chat_term_violations_source' AND contype='c') AS ready`);
  if (!result.rows[0]?.ready) throw new Error('Community-chat release blocked: term moderation schema is missing.');
}

export async function checkAndRecordCommunityChatTermViolation(
  db: PoolClient,
  actorId: string,
  input: CommunityChatMessageInput,
  roomId: string,
  payloadHash: string,
): Promise<CommunityChatModerationResult | null> {
  return checkAndRecordUserTextViolation(db, actorId, input, {
    source: 'public_chat', targetId: roomId, roomId, payloadHash,
  });
}

export function moderationClientId(
  clientId: string | undefined,
  actorId: string,
  source: CommunityChatWriteSource,
  targetId: string,
  body: string,
) {
  if (clientId) return clientId;
  const minuteBucket = Math.floor(Date.now() / 60_000);
  const bytes = createHash('sha256').update(`${actorId}:${source}:${targetId}:${body.trim()}:${minuteBucket}`)
    .digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function moderationPayloadHash(source: CommunityChatWriteSource, targetId: string, body: string) {
  return createHash('sha256').update(JSON.stringify([source, targetId, body.trim()])).digest('hex');
}

export function communityChatModerationFailure(result: CommunityChatModerationResult): never {
  if (result.kind === 'already-muted') {
    return fail(403, COMMUNITY_CHAT_TERM_MUTE_MESSAGE, 'COMMUNITY_CHAT_AUTO_MUTED', { mutedUntil: result.mutedUntil });
  }
  const secondViolation = result.violationNumber === 2;
  return fail(secondViolation ? 403 : 422,
    secondViolation ? COMMUNITY_CHAT_TERM_MUTE_MESSAGE : COMMUNITY_CHAT_TERM_WARNING,
    secondViolation ? 'COMMUNITY_CHAT_AUTO_MUTED' : 'COMMUNITY_CHAT_BANNED_TERM',
    result.mutedUntil ? { mutedUntil: result.mutedUntil } : undefined);
}

export function isCommunityChatModerationResult(value: unknown): value is CommunityChatModerationResult {
  if (!value || typeof value !== 'object') return false;
  const kind = (value as { kind?: unknown }).kind;
  return kind === 'blocked' || kind === 'already-muted';
}

export async function checkAndRecordUserTextViolation(
  db: PoolClient,
  actorId: string,
  input: ModeratedTextInput,
  context: { source: CommunityChatWriteSource; targetId: string; roomId?: string | null; payloadHash: string },
): Promise<CommunityChatModerationResult | null> {
  if (!input.body.trim()) return null;
  const termRows = await db.query<{ id: string; term: string; normalized_term: string }>(
    'SELECT id,term,normalized_term FROM community_chat_banned_terms ORDER BY id LIMIT $1', [MAX_BANNED_TERMS + 1],
  );
  if (termRows.rows.length > MAX_BANNED_TERMS) {
    throw new Error(`Community-chat banned-term limit exceeded (${MAX_BANNED_TERMS}).`);
  }
  const match = findCommunityChatBannedTerm(input.body, termRows.rows);
  if (!match) return null;

  if (actorId === AFILLI_BOT_ID) return null;

  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-term-user:${actorId}`]);
  const replay = await getCommunityChatTermViolationReplay(db, actorId, input.clientId, context.payloadHash);
  if (replay) return replay;
  const activeMute = (await db.query<{ muted_until: Date }>(
    'SELECT muted_until FROM community_chat_mutes WHERE user_id=$1 AND muted_until>clock_timestamp() FOR UPDATE',
    [actorId],
  )).rows[0];
  if (activeMute) return {
    kind: 'already-muted',
    mutedUntil: new Date(activeMute.muted_until).toISOString(),
  };
  const state = (await db.query<{ violation_count: number; expired: boolean }>(`SELECT violation_count,
      coalesce(reset_at<=clock_timestamp(),false) AS expired
    FROM community_chat_term_states WHERE user_id=$1 FOR UPDATE`, [actorId])).rows[0];
  const recentCount = state?.expired ? 0 : state?.violation_count ?? 0;
  const violationNumber: 1 | 2 = recentCount >= 1 ? 2 : 1;
  const mutedUntil = violationNumber === 2
    ? (await db.query<{ muted_until: Date }>(
      `SELECT clock_timestamp()+interval '1 hour' AS muted_until`,
    )).rows[0].muted_until
    : null;

  await db.query(`INSERT INTO community_chat_term_violations
      (user_id,client_id,payload_hash,room_id,source,target_id,banned_term_id,matched_term,violation_number,muted_until)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
  [actorId, input.clientId, context.payloadHash, context.roomId ?? null, context.source, context.targetId,
    match.id, match.term, violationNumber, mutedUntil]);
  await db.query(`INSERT INTO community_chat_term_states(user_id,violation_count,reset_at,updated_at)
    VALUES($1,$2,$3,clock_timestamp())
    ON CONFLICT(user_id) DO UPDATE SET violation_count=excluded.violation_count,
      reset_at=excluded.reset_at,updated_at=clock_timestamp()`,
  [actorId, violationNumber, mutedUntil]);

  if (mutedUntil) {
    await db.query(`INSERT INTO community_chat_mutes(user_id,muted_until,reason,muted_by,created_at)
      VALUES($1,$2,$3,NULL,clock_timestamp())
      ON CONFLICT(user_id) DO UPDATE SET muted_until=excluded.muted_until,reason=excluded.reason,
        muted_by=NULL,created_at=clock_timestamp()`,
    [actorId, mutedUntil, AUTOMATIC_MUTE_REASON]);
    await notifyCommunityChat(db, 'state');
  }

  return {
    kind: 'blocked', violationNumber,
    mutedUntil: mutedUntil ? new Date(mutedUntil).toISOString() : null,
    replayed: false,
  };
}

export async function sweepExpiredCommunityChatTermMutes() {
  return transaction(async tx => {
    const reset = await tx.query(`UPDATE community_chat_term_states SET violation_count=0,reset_at=NULL,updated_at=clock_timestamp()
      WHERE reset_at IS NOT NULL AND reset_at<=clock_timestamp()`);
    const expired = await tx.query(`DELETE FROM community_chat_mutes
      WHERE reason=$1 AND muted_until<=clock_timestamp()`, [AUTOMATIC_MUTE_REASON]);
    return { reset: reset.rowCount ?? 0, expired: expired.rowCount ?? 0 };
  });
}

export async function resetCommunityChatTermState(db: PoolClient, userId: string) {
  await db.query(`INSERT INTO community_chat_term_states(user_id,violation_count,reset_at,updated_at)
    VALUES($1,0,NULL,clock_timestamp())
    ON CONFLICT(user_id) DO UPDATE SET violation_count=0,reset_at=NULL,updated_at=clock_timestamp()`, [userId]);
}

export async function recordCommunityChatTermMuteLift(db: PoolClient, userId: string, actorId: string) {
  await db.query(`UPDATE community_chat_term_violations
    SET lifted_at=clock_timestamp(),lifted_by=$2
    WHERE id=(SELECT id FROM community_chat_term_violations
      WHERE user_id=$1 AND violation_number=2 AND muted_until IS NOT NULL AND lifted_at IS NULL
      ORDER BY created_at DESC,id DESC LIMIT 1)`, [userId, actorId]);
}
