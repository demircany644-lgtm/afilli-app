import { pool, type PoolClient } from '@workspace/db';
import { transaction } from './community';
import { notifyCommunityChat } from './community-chat-events';

const ACTIVATION_NOTICE_BATCH_SIZE = 100;

export async function sendDueCommunityChatMembershipActivationNotices(db: PoolClient) {
  const result = await db.query(`WITH due AS MATERIALIZED (
      SELECT m.id,m.user_id,m.plan_name
      FROM community_chat_memberships m
      WHERE m.revoked_at IS NULL AND m.starts_at<=clock_timestamp() AND m.expires_at>clock_timestamp()
        AND EXISTS(SELECT 1 FROM community_chat_room_notices n
          WHERE n.event_key='chat-membership:'||m.id||':scheduled')
        AND NOT EXISTS(SELECT 1 FROM community_chat_room_notices n
          WHERE n.event_key='chat-membership:'||m.id||':activated')
      ORDER BY m.starts_at,m.id
      LIMIT $1 FOR UPDATE OF m SKIP LOCKED
    )
    INSERT INTO community_chat_room_notices(room_id,recipient_id,kind,event_key,message)
    SELECT NULL,user_id,'membership_approved','chat-membership:'||id||':activated',
      plan_name||' sohbet üyeliğin artık etkin.'
    FROM due
    ON CONFLICT(event_key) DO NOTHING
    RETURNING id`, [ACTIVATION_NOTICE_BATCH_SIZE]);
  const notified = result.rowCount ?? 0;
  if (notified) await notifyCommunityChat(db, 'state');
  return notified;
}

export function sweepDueCommunityChatMembershipActivationNotices() {
  return transaction(sendDueCommunityChatMembershipActivationNotices);
}
