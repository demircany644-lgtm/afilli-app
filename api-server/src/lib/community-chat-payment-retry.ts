import { pool, type PoolClient } from '@workspace/db';

type PaymentRetryDb = typeof pool | PoolClient;

export async function getReapplicationStatus(
  userId: string,
  purpose: string,
  db: PaymentRetryDb = pool,
  visualStoryRequestId: string | null = null,
) {
  const result = await db.query<{
    status: string;
    retryAfter: Date | null;
  }>(`SELECT status,retry_after AS "retryAfter"
    FROM community_chat_payment_requests
    WHERE user_id=$1 AND purpose=$2
      AND ($2<>'visual_story_book_access' OR visual_story_request_id=$3)
    ORDER BY created_at DESC,id DESC
    LIMIT 1`, [userId, purpose, visualStoryRequestId]);

  const latest = result.rows[0];
  if (!latest) {
    return { canApply: true, status: 'available', retryAfter: null };
  }

  if (latest.status === 'rejected') {
    const retryAfter = latest.retryAfter;
    return {
      canApply: !retryAfter || Date.now() >= retryAfter.getTime(),
      status: 'rejected',
      retryAfter,
    };
  }

  if (['awaiting_payment', 'awaiting_receipt', 'under_review'].includes(latest.status)) {
    return { canApply: false, status: latest.status, retryAfter: null };
  }

  return { canApply: true, status: latest.status, retryAfter: null };
}
