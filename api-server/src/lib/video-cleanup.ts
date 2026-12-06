import { pool } from '@workspace/db';
import { transaction } from './community';
import { videoCanonicalObject, videoSourceObject } from './bulletin-storage';
import { videoEvent } from './direct-events';

const VIDEO_PLAYBACK_CLEANUP_DELAY_MS = 10 * 60_000;

export async function assertVideoSchema() {
  const { rows } = await pool.query(`SELECT
    (SELECT count(*) FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='videos'
        AND column_name IN ('id','author_id','status','caption','audio_name','content_type','size','duration_ms',
        'upload_expires_at','source_cleaned_at','canonical_cleaned_at','created_at','published_at','deleted_at',
          'expires_at','deleted_by','moderation_hidden','moderation_hidden_at','moderation_hidden_by','moderation_reason'))=20
    AND to_regclass('video_likes') IS NOT NULL
    AND to_regclass('video_views') IS NOT NULL
    AND to_regclass('video_views_viewer_order') IS NOT NULL
    AND to_regclass('video_comments') IS NOT NULL
    AND to_regclass('saved_videos') IS NOT NULL
    AND to_regclass('video_reports') IS NOT NULL
    AND to_regclass('video_moderation_audit') IS NOT NULL
    AND (SELECT count(*) FROM information_schema.columns WHERE table_schema=current_schema()
      AND table_name='video_publish_access_requests'
      AND column_name IN ('id','user_id','status','requested_at','decided_at','decided_by','decision_reason'))=7
    AND to_regclass('video_publish_access_one_pending') IS NOT NULL
    AS ok`);
  if (!rows[0]?.ok) throw new Error('Video release blocked: apply the development schema changes before publishing.');
}

/**
 * Signed PUT URLs may remain usable until their expiry. Keep upload objects
 * isolated from the immutable playback copy, then sweep both after their
 * respective access windows close.
 */
export async function sweepVideoMedia(onlyVideoIds: string[] | null = null) {
  return transaction(async db => {
    const batch = await db.query<{
      id: string; status: string; upload_expires_at: Date; source_cleaned_at: Date | null;
      canonical_cleaned_at: Date | null; deleted_at: Date | null; expires_at: Date | null;
    }>(`SELECT id,status,upload_expires_at,source_cleaned_at,canonical_cleaned_at,deleted_at,expires_at
      FROM videos
      WHERE ((source_cleaned_at IS NULL AND upload_expires_at<=now())
        OR (status='published' AND expires_at IS NULL)
        OR (status='published' AND coalesce(expires_at,published_at+interval '30 days')<=now())
        OR (status IN ('deleted','expired') AND canonical_cleaned_at IS NULL
          AND deleted_at<=now()-interval '10 minutes'))
        AND ($1::uuid[] IS NULL OR id=ANY($1::uuid[]))
      ORDER BY coalesce(expires_at,upload_expires_at),id LIMIT 25 FOR UPDATE SKIP LOCKED`, [onlyVideoIds]);
    let removed = 0;
    for (const video of batch.rows) {
      if (video.status === 'published') {
        const expired = (await db.query<{ status: string; deleted_at: Date | null }>(`UPDATE videos
          SET expires_at=coalesce(expires_at,published_at+interval '30 days'),
            status=CASE WHEN coalesce(expires_at,published_at+interval '30 days')<=clock_timestamp()
              THEN 'expired' ELSE status END,
            deleted_at=CASE WHEN coalesce(expires_at,published_at+interval '30 days')<=clock_timestamp()
              THEN clock_timestamp() ELSE deleted_at END
          WHERE id=$1 RETURNING status,deleted_at`, [video.id])).rows[0];
        video.status = expired.status;
        video.deleted_at = expired.deleted_at;
        if (expired.status === 'expired') await videoEvent(db, video.id);
      }
      if (!video.source_cleaned_at && video.upload_expires_at.getTime() <= Date.now()) {
        await videoSourceObject(video.id).delete({ ignoreNotFound: true });
        if (video.status === 'uploading') {
          await db.query(`UPDATE videos SET status='deleted',deleted_at=clock_timestamp(),
            source_cleaned_at=clock_timestamp(),canonical_cleaned_at=clock_timestamp() WHERE id=$1`, [video.id]);
        } else {
          await db.query('UPDATE videos SET source_cleaned_at=clock_timestamp() WHERE id=$1', [video.id]);
        }
        removed++;
      }
      const deletedAt = video.deleted_at;
      if ((video.status === 'deleted' || video.status === 'expired') && !video.canonical_cleaned_at && deletedAt &&
          deletedAt.getTime() <= Date.now() - VIDEO_PLAYBACK_CLEANUP_DELAY_MS) {
        await videoCanonicalObject(video.id).delete({ ignoreNotFound: true });
        await db.query('UPDATE videos SET canonical_cleaned_at=clock_timestamp() WHERE id=$1', [video.id]);
        removed++;
      }
    }
    return removed;
  });
}
