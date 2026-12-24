import { pool } from '@workspace/db';

export async function assertCommunityChatMembershipSchema() {
  const result = await pool.query<{ missing: string[] }>(`SELECT array_agg(name) FILTER (WHERE to_regclass(name) IS NULL) AS missing
    FROM unnest(ARRAY[
      'community_chat_membership_settings','community_chat_membership_plans',
      'community_chat_payment_requests','community_chat_payment_events',
      'community_chat_memberships','community_chat_membership_preferences'
    ]) AS t(name)`);
  if (result.rows[0]?.missing?.length) {
    throw new Error(`Community chat membership schema is incomplete: ${result.rows[0].missing.join(', ')}`);
  }
  const columns = await pool.query<{ present: boolean }>(`SELECT count(*)=4 AS present
    FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='community_chat_messages'
      AND column_name IN ('style','highlighted_until','room_id','sender_id')`);
  if (!columns.rows[0]?.present) throw new Error('Community chat membership schema is missing message style storage.');
  const typingColumns = await pool.query<{ present: boolean }>(`SELECT count(*)=2 AS present
    FROM information_schema.columns WHERE table_schema=current_schema()
      AND table_name='chat_room_presence' AND column_name IN ('typing_until','typing_started_at')`);
  if (!typingColumns.rows[0]?.present) throw new Error('Community chat membership schema is missing chat typing presence storage.');
  const requestColumns = await pool.query<{ present: boolean }>(`SELECT count(*)=8 AS present
    FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='community_chat_payment_requests'
      AND column_name IN ('reference_code','receipt_sha256','receipt_ready','bank_reference','payment_date','bank_name','iban','retry_after')`);
  if (!requestColumns.rows[0]?.present) throw new Error('Community chat payment request schema is incomplete.');
  const notices = await pool.query<{ definition: string }>(`SELECT pg_get_constraintdef(oid) AS definition
    FROM pg_constraint WHERE conrelid=to_regclass('community_chat_room_notices')
      AND conname='community_chat_room_notices_kind' AND convalidated`);
  const noticeConstraint = notices.rows[0]?.definition ?? '';
  if (!noticeConstraint.includes('membership_approved') || !noticeConstraint.includes('membership_revoked')
    || !noticeConstraint.includes('room_payment_rejected')) {
    throw new Error('Community chat membership notices require the updated room-notice schema. Apply the development schema push, then publish the schema change.');
  }
  const reactions = await pool.query<{ definition: string }>(`SELECT pg_get_constraintdef(oid) AS definition
    FROM pg_constraint WHERE conrelid=to_regclass('community_chat_message_reactions')
      AND conname='community_chat_message_reaction_value' AND convalidated`);
  const reactionConstraint = reactions.rows[0]?.definition ?? '';
  if (!['💞', '✨', '⭐', '🔥', '🎉', '💎'].every((emoji) => reactionConstraint.includes(emoji))) {
    throw new Error('Community chat membership reactions require the expanded reaction schema. Apply the development schema push, then publish the schema change.');
  }
}
