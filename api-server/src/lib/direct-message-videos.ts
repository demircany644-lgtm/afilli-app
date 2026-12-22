import { pool } from '@workspace/db';
import type { DirectMessage, SharedVideo } from '@workspace/api-zod';
import { staffIdentitySql } from './staff-styling';

export async function attachSharedVideos(messages: DirectMessage[], viewerId: string): Promise<DirectMessage[]> {
  if (!messages.length) return [];
  const videoAuthorIdentity = staffIdentitySql('u.id', '$2');
  const replyVideoAuthorIdentity = staffIdentitySql('qu.id', '$2');
  const rows = (await pool.query<{
    id: string;
    sharedVideo: SharedVideo | null;
    replySharedVideo: SharedVideo | null;
  }>(`SELECT m.id,
      CASE WHEN m.deleted_at IS NULL AND v.status='published' AND v.deleted_at IS NULL AND NOT v.moderation_hidden
        AND coalesce(v.expires_at,v.published_at+interval '30 days')>clock_timestamp() AND u.id IS NOT NULL
        THEN json_build_object('id',v.id,'caption',v.caption,'author',json_build_object('id',u.id,'nickname',u.nickname,'avatar',u.avatar,
          'staff',${videoAuthorIdentity.staff},'usernameColor',${videoAuthorIdentity.usernameColor},
          'isGuest',${videoAuthorIdentity.isGuest},'staffStyle',${videoAuthorIdentity.staffStyle}))
        ELSE NULL END AS "sharedVideo",
      CASE WHEN q.deleted_at IS NULL AND qv.status='published' AND qv.deleted_at IS NULL AND NOT qv.moderation_hidden
        AND coalesce(qv.expires_at,qv.published_at+interval '30 days')>clock_timestamp() AND qu.id IS NOT NULL
        THEN json_build_object('id',qv.id,'caption',qv.caption,'author',json_build_object('id',qu.id,'nickname',qu.nickname,'avatar',qu.avatar,
          'staff',${replyVideoAuthorIdentity.staff},'usernameColor',${replyVideoAuthorIdentity.usernameColor},
          'isGuest',${replyVideoAuthorIdentity.isGuest},'staffStyle',${replyVideoAuthorIdentity.staffStyle}))
        ELSE NULL END AS "replySharedVideo"
    FROM direct_messages m
    LEFT JOIN videos v ON v.id=m.shared_video_id
    LEFT JOIN community_users u ON u.id=v.author_id
    LEFT JOIN direct_messages q ON q.id=m.reply_to_id AND q.thread_id=m.thread_id
    LEFT JOIN videos qv ON qv.id=q.shared_video_id
    LEFT JOIN community_users qu ON qu.id=qv.author_id
     WHERE m.id=ANY($1::uuid[])`, [messages.map(message => message.id), viewerId])).rows;
  const byId = new Map(rows.map(row => [row.id, row]));
  return messages.map(message => {
    const related = byId.get(message.id);
    return {
      ...message,
      sharedVideo: related?.sharedVideo ?? null,
      reply: message.reply ? { ...message.reply, sharedVideo: related?.replySharedVideo ?? null } : null,
    };
  });
}
