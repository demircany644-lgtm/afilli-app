import { pool, type PoolClient } from '@workspace/db';
import type { BookNotificationPage, SocialNotification } from '@workspace/api-zod';
import { fail } from './community';
import { publicBook } from './book-access';
import { bookCursor } from './book-comments';
import { directContactOpenSql } from './direct-contact';

// This predicate is shared by history, total unread count and read ownership.
// Legacy social/bulletin rows must never enter the canonical inbox.
function eligible(appealOnly = false) {
  return `SELECT n.id,n.actor_id AS "actorId",
    CASE WHEN u.id IS NULL THEN NULL ELSE json_build_object('id',u.id,'nickname',u.nickname,'avatar',u.avatar) END AS actor,
    n.thread_id AS "threadId",n.book_id AS "bookId",
    n.visual_story_book_id AS "visualStoryBookId",
    n.visual_story_chapter_id AS "visualStoryChapterId",
    n.video_id AS "videoId",n.bulletin_id AS "bulletinId",n.comment_id AS "commentId",n.chapter_id AS "chapterId",n.application_id AS "applicationId",
    n.kind,n.read,n.created_at AS "createdAt",
    to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorDate",
    CASE WHEN n.kind IN ('premium_status','profile_product','book_promotion','store_order','account_appeal','writer_badge','feedback_reply','video_like','video_comment','admin_publication','admin_broadcast','visual_story_payment','visual_story_request','visual_story_like','visual_story_comment','visual_story_reply') THEN coalesce(n.notification_body,'Afilli hesabının durumu güncellendi.')
      WHEN n.kind='book_published' THEN coalesce(u.nickname,'Bir yazar')||', “'||coalesce(b.published_data->>'title',b.title)||'” kitabını yayınladı.'
      WHEN n.kind='message' THEN coalesce(u.nickname,'Bir kullanıcı')||' sana yeni bir özel mesaj gönderdi.'
      WHEN n.kind='follow' THEN coalesce(u.nickname,'Bir okur')||' seni takip etmeye başladı.'
    ELSE u.nickname||CASE
      WHEN n.kind='chapter' THEN ', “'||coalesce(b.published_data->>'title',b.title)||'” kitabına yeni bölüm ekledi.'
      WHEN n.kind='book_like' AND n.chapter_id IS NOT NULL THEN ', “'||coalesce(b.published_data->>'title',b.title)||'” kitabının “'||
        coalesce((SELECT ch->>'title' FROM jsonb_array_elements(coalesce(b.published_data->'chapters','[]'::jsonb)) ch
          WHERE ch->>'id'=n.chapter_id::text LIMIT 1),'bir')||'” bölümünü beğendi.'
      WHEN n.kind='book_like' THEN ', “'||coalesce(b.published_data->>'title',b.title)||'” kitabını beğendi.'
      WHEN n.kind='book_comment' THEN ', “'||coalesce(b.published_data->>'title',b.title)||'” kitabına yorum yaptı: “'||
        left(coalesce(preview.body,''),120)||CASE WHEN length(coalesce(preview.body,''))>120 THEN '…' ELSE '' END||'”'
      ELSE ', “'||coalesce(b.published_data->>'title',b.title)||'” kitabındaki yorumuna yanıt verdi: “'||
        left(coalesce(preview.body,''),120)||CASE WHEN length(coalesce(preview.body,''))>120 THEN '…' ELSE '' END||'”'
      END END AS body
    FROM social_notifications n
    LEFT JOIN authored_books b ON b.id=n.book_id
    LEFT JOIN visual_story_books visual_book ON visual_book.id=n.visual_story_book_id
    LEFT JOIN videos v ON v.id=n.video_id
    LEFT JOIN community_users u ON u.id=n.actor_id
    LEFT JOIN premium_applications pa ON pa.id=n.application_id
    LEFT JOIN LATERAL (
      SELECT regexp_replace(trim(c.body),'[[:space:]]+',' ','g') AS body
      FROM writer_comments c WHERE c.id=n.comment_id
    ) preview ON true
     WHERE n.recipient_id=$1 AND (n.actor_id<>n.recipient_id OR n.kind IN ('premium_status','profile_product','book_promotion','store_order','account_appeal','writer_badge','feedback_reply'))
       AND (n.kind NOT IN ('book_published','chapter','message','follow','book_like','book_comment','comment_reply',
         'video_like','video_comment','visual_story_like','visual_story_comment','visual_story_reply')
         OR n.actor_id=n.recipient_id OR ${directContactOpenSql('n.recipient_id', 'n.actor_id')})
       AND (n.kind<>'admin_publication' OR num_nonnulls(n.book_id,n.bulletin_id,n.video_id)=1)
      AND (${appealOnly ? "n.kind='account_appeal'" : 'true'}) AND (
      (n.kind='premium_status' AND (
        (pa.id IS NOT NULL AND pa.user_id=n.recipient_id)
        OR (n.event_key LIKE 'premium-feature:%' AND n.notification_body IS NOT NULL)))
      OR (n.kind='store_order' AND n.notification_body IS NOT NULL)
      OR (n.kind='profile_product' AND n.actor_id=n.recipient_id
        AND n.event_key LIKE 'profile-product-payment:%' AND n.notification_body IS NOT NULL
        AND n.thread_id IS NULL AND n.book_id IS NULL AND n.video_id IS NULL AND n.bulletin_id IS NULL
        AND n.comment_id IS NULL AND n.chapter_id IS NULL AND n.application_id IS NULL)
       OR (n.kind='book_promotion' AND n.actor_id=n.recipient_id
        AND n.event_key LIKE 'book-promotion-payment:%' AND n.notification_body IS NOT NULL
        AND n.thread_id IS NULL AND n.video_id IS NULL AND n.bulletin_id IS NULL
        AND n.comment_id IS NULL AND n.chapter_id IS NULL AND n.application_id IS NULL
        AND (n.book_id IS NULL OR EXISTS(SELECT 1 FROM authored_books own
          WHERE own.id=n.book_id AND own.author_id=n.recipient_id)))
      OR (n.kind='account_appeal' AND n.notification_body IS NOT NULL)
      OR (n.kind='writer_badge' AND n.notification_body IS NOT NULL)
       OR (n.kind='feedback_reply' AND n.notification_body IS NOT NULL
         AND n.thread_id IS NULL AND n.book_id IS NULL AND n.video_id IS NULL AND n.bulletin_id IS NULL
         AND n.comment_id IS NULL AND n.chapter_id IS NULL AND n.application_id IS NULL
         AND n.visual_story_book_id IS NULL AND n.visual_story_chapter_id IS NULL
         AND EXISTS(SELECT 1 FROM user_feedback f WHERE f.user_id=n.recipient_id
           AND n.event_key LIKE 'feedback-reply:'||f.id::text||':%'))
       OR (n.kind='admin_broadcast' AND n.notification_body IS NOT NULL
         AND EXISTS(SELECT 1 FROM push_notification_broadcasts broadcast
           WHERE n.event_key='admin-broadcast:'||broadcast.id::text AND broadcast.created_by=n.actor_id)
         AND n.thread_id IS NULL AND n.book_id IS NULL AND n.video_id IS NULL AND n.bulletin_id IS NULL
         AND n.comment_id IS NULL AND n.chapter_id IS NULL AND n.application_id IS NULL
         AND n.visual_story_book_id IS NULL AND n.visual_story_chapter_id IS NULL)
       OR (n.kind='visual_story_payment' AND n.notification_body IS NOT NULL
         AND n.book_id IS NULL AND n.video_id IS NULL AND n.bulletin_id IS NULL
         AND n.comment_id IS NULL AND n.chapter_id IS NULL AND n.application_id IS NULL AND n.thread_id IS NULL)
       OR (n.kind='visual_story_request' AND n.notification_body IS NOT NULL
        AND n.visual_story_book_id IS NOT NULL AND n.book_id IS NULL AND n.video_id IS NULL
        AND n.bulletin_id IS NULL AND n.comment_id IS NULL AND n.chapter_id IS NULL
        AND n.application_id IS NULL AND n.thread_id IS NULL)
      OR (n.kind IN ('visual_story_like','visual_story_comment','visual_story_reply')
        AND visual_book.id IS NOT NULL AND visual_book.status='published' AND NOT visual_book.moderation_hidden
        AND n.visual_story_book_id IS NOT NULL AND n.book_id IS NULL AND n.video_id IS NULL
        AND n.bulletin_id IS NULL AND n.comment_id IS NULL AND n.chapter_id IS NULL
        AND n.application_id IS NULL AND n.thread_id IS NULL AND n.notification_body IS NOT NULL
        AND (n.kind IN ('visual_story_like','visual_story_comment')
          AND n.actor_id<>n.recipient_id AND visual_book.owner_id=n.recipient_id
          OR n.kind='visual_story_reply' AND n.actor_id<>n.recipient_id))
      OR (n.kind='follow' AND n.book_id IS NULL AND n.video_id IS NULL AND n.bulletin_id IS NULL
        AND n.comment_id IS NULL AND n.chapter_id IS NULL AND n.application_id IS NULL AND n.thread_id IS NULL
        AND n.event_key LIKE 'follow:'||n.actor_id||':%')
      OR (n.kind='message' AND n.thread_id IS NOT NULL AND n.book_id IS NULL AND n.video_id IS NULL
        AND n.bulletin_id IS NULL AND n.comment_id IS NULL AND n.chapter_id IS NULL AND n.application_id IS NULL
        AND n.event_key='message:'||n.thread_id::text
        AND EXISTS(SELECT 1 FROM conversations c WHERE c.id=n.thread_id
          AND ((c.user_low=n.recipient_id AND c.user_high=n.actor_id)
            OR (c.user_high=n.recipient_id AND c.user_low=n.actor_id)))
        AND EXISTS(SELECT 1 FROM direct_messages m WHERE m.thread_id=n.thread_id
          AND m.sender_id=n.actor_id AND m.deleted_at IS NULL)
        AND NOT EXISTS(SELECT 1 FROM direct_message_blocks b WHERE
          (b.blocker_id=n.recipient_id AND b.blocked_id=n.actor_id)
          OR (b.blocker_id=n.actor_id AND b.blocked_id=n.recipient_id)))
      OR (n.kind='admin_publication' AND n.notification_body IS NOT NULL AND n.bulletin_id IS NOT NULL
        AND n.book_id IS NULL AND n.video_id IS NULL
        AND n.event_key='admin-publication:bulletin:'||n.bulletin_id::text
        AND EXISTS(SELECT 1 FROM bulletins p WHERE p.id=n.bulletin_id AND NOT p.moderation_hidden AND p.author_id=n.actor_id))
      OR (n.kind IN ('video_like','video_comment','admin_publication') AND v.id IS NOT NULL
        AND ((n.kind='admin_publication' AND v.author_id=n.actor_id)
          OR (n.kind IN ('video_like','video_comment') AND v.author_id=n.recipient_id))
        AND v.status='published' AND v.deleted_at IS NULL AND NOT v.moderation_hidden
        AND coalesce(v.expires_at,v.published_at+interval '30 days')>now()
        AND n.notification_body IS NOT NULL)
       OR (b.id IS NOT NULL AND n.bulletin_id IS NULL AND n.video_id IS NULL AND ${publicBook()} AND (
       (n.kind='admin_publication' AND n.actor_id=b.author_id AND n.notification_body IS NOT NULL
         AND n.event_key='admin-publication:book:'||n.book_id::text)
        OR (n.kind='book_published' AND n.actor_id=b.author_id
          AND n.event_key='book-published:'||n.book_id::text)
       OR
      (n.kind='chapter' AND n.chapter_id IS NOT NULL AND EXISTS(
        SELECT 1 FROM jsonb_array_elements(coalesce(b.published_data->'chapters','[]'::jsonb)) ch WHERE ch->>'id'=n.chapter_id::text))
      OR (n.kind='book_like' AND n.recipient_id=b.author_id AND n.comment_id IS NULL
        AND (n.chapter_id IS NULL OR EXISTS(
          SELECT 1 FROM jsonb_array_elements(coalesce(b.published_data->'chapters','[]'::jsonb)) ch
          WHERE ch->>'id'=n.chapter_id::text)))
      OR (n.kind IN ('book_comment','comment_reply') AND EXISTS(SELECT 1 FROM writer_comments c WHERE c.id=n.comment_id AND c.book_id=b.id)
        AND (n.chapter_id IS NULL OR (b.published_data IS NULL AND b.writer_data IS NULL) OR EXISTS(
          SELECT 1 FROM jsonb_array_elements(coalesce(b.published_data->'chapters','[]'::jsonb)) ch WHERE ch->>'id'=n.chapter_id::text))
        AND NOT EXISTS(WITH RECURSIVE ancestors AS(
          SELECT id,parent_id,moderation_hidden FROM writer_comment_nodes WHERE id=n.comment_id UNION ALL
          SELECT p.id,p.parent_id,p.moderation_hidden FROM writer_comment_nodes p JOIN ancestors a ON p.id=a.parent_id
        ) SELECT 1 FROM ancestors WHERE moderation_hidden))
      )))
      AND (n.kind<>'premium_status' OR coalesce(split_part(n.event_key,':',3),'')<>'expiry-reminder'
        OR EXISTS(SELECT 1 FROM premium_memberships m
          WHERE m.user_id=n.recipient_id AND m.application_id=n.application_id
            AND m.source='paid' AND m.status='active' AND m.revoked_at IS NULL
            AND m.expires_at>now()
            AND n.event_key='premium:'||m.application_id::text||':expiry-reminder:'||
              to_char(m.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')))
    `;
}
export async function bookNotifications(owner: string, cursor?: unknown, appealOnly = false, db: PoolClient | typeof pool = pool): Promise<BookNotificationPage> {
  const { date, id } = bookCursor(cursor);
  const result = await db.query<{ items: (SocialNotification & { cursorDate: string })[]; unreadCount: number }>(`WITH eligible AS (${eligible(appealOnly)}),
    page AS(SELECT * FROM eligible WHERE ($2::timestamptz IS NULL OR ("createdAt",id)<($2::timestamptz,$3::uuid))
      ORDER BY "createdAt" DESC,id DESC LIMIT 31)
    SELECT (SELECT count(*)::int FROM eligible WHERE NOT read) AS "unreadCount",
      coalesce((SELECT json_agg(page ORDER BY "createdAt" DESC,id DESC) FROM page),'[]'::json) AS items`, [owner, date, id]);
  const row = result.rows[0], page = row.items.slice(0, 30), last = page.at(-1);
  const items = page.map(({ cursorDate: _cursorDate, ...n }) => ({ ...n, createdAt: new Date(n.createdAt).toISOString() }));
  return { items, unreadCount: row.unreadCount, nextCursor: row.items.length > 30 && last ? `${last.cursorDate}|${last.id}` : null };
}
export async function readBookNotification(owner: string, id: string, appealOnly = false, db: PoolClient | typeof pool = pool) {
  const result = await db.query(`WITH eligible AS (${eligible(appealOnly)})
    UPDATE social_notifications SET read=true WHERE id=$2 AND id IN (SELECT id FROM eligible)`, [owner, id]);
  if (!result.rowCount) return fail(404, 'Bildirim bulunamadı.');
}

export async function isBookNotificationPushEligible(owner: string, id: string, db: PoolClient | typeof pool = pool) {
  const result = await db.query(`WITH eligible AS (${eligible(false)})
    SELECT 1 FROM eligible WHERE id=$2`, [owner, id]);
  return !!result.rowCount;
}

export async function readAllBookNotifications(owner: string, appealOnly = false, db: PoolClient | typeof pool = pool) {
  await db.query(`WITH eligible AS (${eligible(appealOnly)})
    UPDATE social_notifications n SET read=true
    WHERE n.recipient_id=$1 AND NOT n.read AND n.id IN (SELECT id FROM eligible)`, [owner]);
}

export async function deleteBookNotification(owner: string, id: string, appealOnly = false, db: PoolClient | typeof pool = pool) {
  const result = await db.query<{ deletedCount: string }>(`WITH eligible AS (${eligible(appealOnly)}),
    removed AS (
      DELETE FROM social_notifications WHERE recipient_id=$1 AND id=$2
        AND id IN (SELECT id FROM eligible)
      RETURNING recipient_id,event_key
    ),
    disabled AS (
      UPDATE push_notification_events e SET is_eligible=false
      FROM removed r
      WHERE e.recipient_id=r.recipient_id AND e.event_key='social:'||r.event_key
      RETURNING e.id
    ),
    cancelled AS (
      UPDATE push_notification_deliveries d SET status='expired',lease_until=NULL,last_error='notification_removed'
      FROM disabled e
      WHERE d.event_id=e.id AND d.status IN ('pending','sending')
      RETURNING d.id
    )
    SELECT count(*)::text AS "deletedCount" FROM removed`, [owner, id]);
  if (!Number(result.rows[0]?.deletedCount)) return fail(404, 'Bildirim bulunamadı.');
}
