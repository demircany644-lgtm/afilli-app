import { createHash, randomUUID } from 'node:crypto';
import { pool, type PoolClient } from '@workspace/db';
import type { CommunityChatMessageInput } from '@workspace/api-zod';
import { fail, transaction } from './community';
import { notifyCommunityChat } from './community-chat-events';
import { findCommunityChatBannedTerm, normalizeCommunityChatTerm } from './community-chat-term-matcher';
import { AFILLI_BOT_ID } from './afilli-bot-identity';

export { findCommunityChatBannedTerm, normalizeCommunityChatTerm } from './community-chat-term-matcher';

const MAX_BANNED_TERMS = 500;
const AUTOMATIC_MUTE_REASON = 'Yasaklı ifade tekrarı';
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
  }>(`SELECT v.payload_hash,v.violation_number,
      CASE WHEN v.violation_number=2 THEN m.muted_until ELSE NULL END AS muted_until
    FROM community_chat_term_violations v
    LEFT JOIN community_chat_mutes m ON m.user_id=v.user_id AND m.reason=$3
    WHERE v.user_id=$1 AND v.client_id=$2 FOR UPDATE OF v`,
  [actorId, clientId, AUTOMATIC_MUTE_REASON])).rows[0];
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
    room_id uuid NOT NULL REFERENCES community_chat_rooms(id) ON DELETE CASCADE,
    banned_term_id uuid REFERENCES community_chat_banned_terms(id) ON DELETE SET NULL,
    matched_term text NOT NULL,violation_number integer NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT community_chat_term_violations_user_client UNIQUE (user_id,client_id),
    CONSTRAINT community_chat_term_violations_payload_hash CHECK (length(payload_hash)=64),
    CONSTRAINT community_chat_term_violations_matched_term_length CHECK (length(matched_term) BETWEEN 2 AND 80),
    CONSTRAINT community_chat_term_violations_number CHECK (violation_number IN (1,2))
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
}

export async function assertCommunityChatTermModerationSchema() {
  const result = await pool.query<{ ready: boolean }>(`SELECT
    to_regclass('community_chat_banned_terms') IS NOT NULL
    AND to_regclass('community_chat_term_states') IS NOT NULL
    AND to_regclass('community_chat_term_violations') IS NOT NULL
    AND (SELECT count(*)=4 FROM information_schema.columns WHERE table_schema=current_schema()
      AND table_name='community_chat_term_violations'
      AND column_name IN ('user_id','client_id','payload_hash','matched_term')) AS ready`);
  if (!result.rows[0]?.ready) throw new Error('Community-chat release blocked: term moderation schema is missing.');
}

export async function checkAndRecordCommunityChatTermViolation(
  db: PoolClient,
  actorId: string,
  input: CommunityChatMessageInput,
  roomId: string,
  payloadHash: string,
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
  const actorRole = (await db.query<{ role: string }>(
    `SELECT role FROM afilli_auth_accounts WHERE user_id=$1 AND NOT disabled`,
    [actorId],
  )).rows[0]?.role;
  if (actorRole === 'admin' || actorRole === 'management' || actorRole === 'superadmin') return null;

  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-term-user:${actorId}`]);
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
      (user_id,client_id,payload_hash,room_id,banned_term_id,matched_term,violation_number)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,
  [actorId, input.clientId, payloadHash, roomId, match.id, match.term, violationNumber]);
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
  } else {
    const warning = 'Lütfen argo / küfürlü kelime kullanma. Tekrarlarsan 1 saat susturulacaksın.';
    const warningId = randomUUID();
    const warningClientId = randomUUID();
    const warningPayloadHash = createHash('sha256').update(`community-chat-term-warning:${actorId}:${input.clientId}`).digest('hex');
    await db.query(`INSERT INTO community_chat_messages(
        id,room_id,sender_id,client_id,payload_hash,body,type)
      VALUES($1,$2,$3,$4,$5,$6,'text')`,
    [warningId, roomId, AFILLI_BOT_ID, warningClientId, warningPayloadHash, warning]);
    await notifyCommunityChat(db, 'sync', roomId);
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

export const communityChatAutomaticMuteReason = AUTOMATIC_MUTE_REASON;
