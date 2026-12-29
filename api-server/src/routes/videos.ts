import { Router, type IRouter } from 'express';
import { randomUUID } from 'node:crypto';
import { pool, type PoolClient } from '@workspace/db';
import {
  CompleteVideoUploadBody,
  RequestVideoUploadBody,
  SetVideoLikeBody,
  SetVideoSaveBody,
  CreateVideoCommentBody,
  ReportVideoBody,
  ReportVideoResponse,
  GetAdminVideoReportsQueryParams,
  GetAdminVideoReportsResponse,
  GetAdminVideoPublishAccessRequestsQueryParams,
  GetAdminVideoPublishAccessRequestsResponse,
  DecideAdminVideoPublishAccessRequestBody,
  DecideAdminVideoPublishAccessRequestResponse,
  RequestVideoPublishAccessResponse,
  DecideAdminVideoReportBody,
  DecideAdminVideoReportResponse,
  type AdminVideoReport,
  type AdminVideoPublishAccessRequest,
  type VideoFeedItem,
  type VideoPublishAccessState,
  type VideoComment,
} from '@workspace/api-zod';
import { route, parse, fail, requirePerson, transaction, uuid } from '../lib/community';
import { writerBadgesSql } from '../lib/writer-achievements';
import { coinPremiumActiveSql } from '../lib/coin-premium-shared';
import { writerShareRewardPremiumSql } from '../lib/premium-features';
import { videoEvent } from '../lib/direct-events';
import { videoAccessUrl, videoCanonicalObject, videoSourceObject, videoUploadUrl } from '../lib/bulletin-storage';
import { adminActor, adminPage, adminWrite, audit, reasonText } from '../lib/admin';
import { assertCanCommunicate } from '../lib/account-restrictions';
import { notifyAdminPublication } from '../lib/admin-publication-notifications';
import { assertDirectContactOpen, directContactOpenSql } from '../lib/direct-contact';

const router: IRouter = Router();
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const UPLOAD_LIFETIME_MS = 15 * 60_000;
const VIDEO_URL_LIFETIME_MS = 5 * 60_000;

type FeedRow = {
  id: string; caption: string; audio_name: string | null; duration_ms: number | null;
  created_at: Date; expires_at: Date; author_id: string; nickname: string; avatar: string | null;
  writer_badges: string[]; following: boolean; like_count: number; comment_count: number; view_count: number;
  liked: boolean; saved: boolean;
};

function cursor(value: unknown) {
  if (value === undefined || value === null || value === '') return { date: null as string | null, id: null as string | null };
  if (typeof value !== 'string' || value.length > 100) return fail(400, 'Sayfa imleci geçersiz.');
  const [date, id, extra] = value.split('|');
  const parsed = new Date(date);
  if (extra !== undefined || !date || Number.isNaN(parsed.valueOf()) || !id) return fail(400, 'Sayfa imleci geçersiz.');
  return { date: parsed.toISOString(), id: uuid(id) };
}

function cursorFor(date: Date, id: string) {
  return `${date.toISOString()}|${id}`;
}

type DbClient = typeof pool | PoolClient;

async function videoPublishAccessState(userId: string, db: DbClient = pool) {
  const row = (await db.query<{
    id: string; status: VideoPublishAccessState['status']; requested_at: Date;
    decided_at: Date | null; expires_at: Date | null; access_expired: boolean; decision_reason: string | null;
  }>(`SELECT id,status,requested_at,decided_at,
        CASE WHEN status='approved' THEN decided_at+interval '30 days' ELSE NULL END AS expires_at,
        (status='approved' AND decided_at+interval '30 days'<=clock_timestamp()) AS access_expired,
        decision_reason
    FROM video_publish_access_requests WHERE user_id=$1
    ORDER BY requested_at DESC,id DESC LIMIT 1`, [userId])).rows[0];
  return {
    id: row?.id ?? null,
    status: row?.access_expired ? 'expired' : row?.status ?? 'none',
    requestedAt: row ? row.requested_at.toISOString() : null,
    decidedAt: row?.decided_at ? row.decided_at.toISOString() : null,
    expiresAt: row?.expires_at ? row.expires_at.toISOString() : null,
    decisionReason: row?.decision_reason ?? null,
  };
}

async function canUploadVideo(userId: string, db: DbClient = pool) {
  const result = await db.query<{ allowed: boolean }>(
    `SELECT (
      jsonb_array_length((${writerBadgesSql('$1')})::jsonb)>0
      OR EXISTS(SELECT 1 FROM video_publish_access_requests r WHERE r.user_id=$1 AND r.status='approved'
        AND r.decided_at+interval '30 days'>clock_timestamp())
      OR EXISTS(SELECT 1 FROM premium_memberships m WHERE m.user_id=$1 AND m.status='active'
        AND m.revoked_at IS NULL AND (m.source='free' OR m.expires_at>clock_timestamp()))
      OR ${coinPremiumActiveSql('$1')}
      OR ${writerShareRewardPremiumSql('$1')}
    ) AS allowed`,
    [userId],
  );
  return result.rows[0]?.allowed === true;
}

const authorJson = (viewerParam: string) => `json_build_object(
  'id',u.id,'nickname',u.nickname,'avatar',u.avatar,
  'writerBadges',${writerBadgesSql('u.id')},
  'following',EXISTS(SELECT 1 FROM profile_follows f WHERE f.follower_id=${viewerParam} AND f.followed_id=u.id
    AND ${directContactOpenSql(viewerParam, 'u.id')})
)`;

async function loadVideos(userId: string, options: { id?: string; savedOnly?: boolean; cursor?: unknown } = {}) {
  const page = cursor(options.cursor);
  const rows = (await pool.query<FeedRow>(`SELECT v.id,v.caption,v.audio_name,v.duration_ms,v.published_at AS created_at,
      coalesce(v.expires_at,v.published_at+interval '30 days') AS expires_at,
      u.id AS author_id,u.nickname,u.avatar,${writerBadgesSql('u.id')} AS writer_badges,
      EXISTS(SELECT 1 FROM profile_follows f WHERE f.follower_id=$1 AND f.followed_id=u.id) AS following,
      (SELECT count(*)::int FROM video_likes l WHERE l.video_id=v.id
        AND ${directContactOpenSql('$1', 'u.id')} AND ${directContactOpenSql('$1', 'l.user_id')}) AS like_count,
      (SELECT count(*)::int FROM video_comments c WHERE c.video_id=v.id AND c.deleted_at IS NULL
        AND ${directContactOpenSql('$1', 'u.id')}
        AND ${directContactOpenSql('$1', 'c.author_id')}) AS comment_count,
      (SELECT count(*)::int FROM video_views vv WHERE vv.video_id=v.id
        AND ${directContactOpenSql('$1', 'u.id')} AND ${directContactOpenSql('$1', 'vv.viewer_id')}) AS view_count,
      EXISTS(SELECT 1 FROM video_likes l WHERE l.video_id=v.id AND l.user_id=$1
        AND ${directContactOpenSql('$1', 'u.id')}) AS liked,
      EXISTS(SELECT 1 FROM saved_videos s WHERE s.video_id=v.id AND s.user_id=$1) AS saved
    FROM videos v JOIN community_users u ON u.id=v.author_id
    ${options.savedOnly ? 'JOIN saved_videos selected ON selected.video_id=v.id AND selected.user_id=$1' : ''}
    WHERE v.status='published' AND v.deleted_at IS NULL AND NOT v.moderation_hidden
      AND coalesce(v.expires_at,v.published_at+interval '30 days')>clock_timestamp()
      AND ($2::uuid IS NULL OR v.id=$2::uuid)
      AND ($3::timestamptz IS NULL OR (v.published_at,v.id)<($3::timestamptz,$4::uuid))
    ORDER BY v.published_at DESC,v.id DESC LIMIT 21`,
  [userId, options.id ? uuid(options.id) : null, page.date, page.id])).rows;

  const pageRows = rows.slice(0, 20);
  const items: VideoFeedItem[] = await Promise.all(pageRows.map(async (row) => ({
    id: row.id,
    caption: row.caption,
    audioName: row.audio_name,
    videoUrl: await videoAccessUrl(row.id, Math.min(Date.now() + VIDEO_URL_LIFETIME_MS, row.expires_at.getTime())),
    durationMs: row.duration_ms,
    author: {
      id: row.author_id,
      nickname: row.nickname,
      avatar: row.avatar,
      writerBadges: (row.writer_badges ?? []) as VideoFeedItem['author']['writerBadges'],
      following: row.following,
    },
    likeCount: row.like_count,
    commentCount: row.comment_count,
    viewCount: row.view_count,
    liked: row.liked,
    saved: row.saved,
    createdAt: row.created_at,
  })));
  const last = pageRows.at(-1);
  return { items, nextCursor: rows.length > 20 && last ? cursorFor(last.created_at, last.id) : null };
}

async function videoIsPublished(id: string, db: DbClient = pool) {
  return ((await db.query(`SELECT id FROM videos WHERE id=$1 AND status='published'
    AND deleted_at IS NULL AND NOT moderation_hidden
    AND coalesce(expires_at,published_at+interval '30 days')>clock_timestamp()`, [uuid(id)])).rowCount ?? 0) > 0;
}
async function videoAuthor(id: string, db: DbClient = pool) {
  return (await db.query<{ author_id: string | null }>(
    `SELECT author_id FROM videos WHERE id=$1 AND status='published' AND deleted_at IS NULL AND NOT moderation_hidden
      AND coalesce(expires_at,published_at+interval '30 days')>clock_timestamp()`, [uuid(id)],
  )).rows[0]?.author_id ?? null;
}

const adminVideoReportSelect = `SELECT r.id,r.video_id AS "videoId",v.caption,
    coalesce(v.author_id,'deleted') AS "authorId",coalesce(a.nickname,'Silinmiş hesap') AS "authorNickname",
    r.reporter_id AS "reporterId",p.nickname AS "reporterNickname",r.reason,r.details,r.status,
    r.duplicate_count AS "duplicateCount",v.moderation_hidden AS "moderationHidden",
    r.created_at AS "createdAt",r.decided_at AS "decidedAt",r.decision_reason AS "decisionReason"
  FROM video_reports r JOIN videos v ON v.id=r.video_id
  LEFT JOIN community_users a ON a.id=v.author_id
  LEFT JOIN community_users p ON p.id=r.reporter_id`;

const adminVideoPublishAccessSelect = `SELECT r.id,r.user_id AS "userId",u.nickname,a.email,r.status,
    r.requested_at AS "requestedAt",r.decided_at AS "decidedAt",r.decision_reason AS "decisionReason"
  FROM video_publish_access_requests r
  JOIN community_users u ON u.id=r.user_id
  LEFT JOIN afilli_auth_accounts a ON a.user_id=r.user_id`;

function videoPublishAccessAdminRecord(row: {
  id: string; userId: string; nickname: string; email: string | null; status: string;
  requestedAt: Date | string; decidedAt: Date | string | null; decisionReason: string | null;
}) {
  return {
    ...row,
    requestedAt: new Date(row.requestedAt).toISOString(),
    decidedAt: row.decidedAt ? new Date(row.decidedAt).toISOString() : null,
  };
}

async function adminVideoReport(id: string, db: DbClient = pool): Promise<AdminVideoReport> {
  const row = (await db.query<AdminVideoReport>(adminVideoReportSelect + ' WHERE r.id=$1', [id])).rows[0];
  if (!row) return fail(404, 'Video bildirimi bulunamadı.');
  return row;
}

router.post('/videos/:id/reports', route(async (req, res) => {
  const actor = await requirePerson(req), id = uuid(req.params.id), input = parse(ReportVideoBody, req.body);
  const details = input.details?.trim() ?? '';
  if (details.length > 500) return fail(400, 'Açıklama en fazla 500 karakter olabilir.');

  const result = await transaction(async client => {
    const video = (await client.query<{ author_id: string | null }>(
      `SELECT author_id FROM videos WHERE id=$1 AND status='published' AND deleted_at IS NULL
        AND NOT moderation_hidden AND coalesce(expires_at,published_at+interval '30 days')>clock_timestamp() FOR SHARE`, [id],
    )).rows[0];
    if (!video) return fail(404, 'Video bulunamadı.');
    if (video.author_id === actor.id) return fail(400, 'Kendi videonu bildiremezsin.');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('video-report:' || $1))", [actor.id]);
    const recentRequests = (await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM video_moderation_audit
        WHERE actor_id=$1 AND action IN ('report_submitted','report_duplicate')
          AND created_at>now()-interval '1 hour'`, [actor.id],
    )).rows[0].count;
    if (recentRequests >= 20) return fail(429, 'Saat içinde en fazla 20 bildirim isteği gönderebilirsin.');

    const prior = (await client.query<{ id: string; status: string }>(
      'SELECT id,status FROM video_reports WHERE video_id=$1 AND reporter_id=$2 FOR UPDATE', [id, actor.id],
    )).rows[0];
    if (prior) {
      const duplicate = (await client.query<{ id: string; status: string; duplicate_count: number }>(
        `UPDATE video_reports SET duplicate_count=duplicate_count+1 WHERE id=$1
          RETURNING id,status,duplicate_count`, [prior.id],
      )).rows[0];
      await client.query(`INSERT INTO video_moderation_audit(video_id,report_id,actor_id,action,reason,changes)
        VALUES($1,$2,$3,'report_duplicate',$4,$5::jsonb)`,
      [id, prior.id, actor.id, input.reason, JSON.stringify({ duplicateCount: duplicate.duplicate_count })]);
      return { id: duplicate.id, status: duplicate.status, alreadyReported: true };
    }

    const recent = (await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM video_reports
        WHERE reporter_id=$1 AND created_at>now()-interval '1 hour'`, [actor.id],
    )).rows[0].count;
    if (recent >= 10) return fail(429, 'Saat içinde en fazla 10 farklı video bildirimi gönderebilirsin.');

    const inserted = (await client.query<{ id: string; status: string }>(
      `INSERT INTO video_reports(video_id,reporter_id,reason,details)
        VALUES($1,$2,$3,$4) ON CONFLICT(video_id,reporter_id) DO NOTHING RETURNING id,status`,
      [id, actor.id, input.reason, details],
    )).rows[0];
    if (!inserted) {
      const duplicate = (await client.query<{ id: string; status: string; duplicate_count: number }>(
        `UPDATE video_reports SET duplicate_count=duplicate_count+1
          WHERE video_id=$1 AND reporter_id=$2 RETURNING id,status,duplicate_count`, [id, actor.id],
      )).rows[0];
      if (!duplicate) return fail(409, 'Bildirim durumu değişti. Tekrar dene.');
      await client.query(`INSERT INTO video_moderation_audit(video_id,report_id,actor_id,action,reason,changes)
        VALUES($1,$2,$3,'report_duplicate',$4,$5::jsonb)`,
      [id, duplicate.id, actor.id, input.reason, JSON.stringify({ duplicateCount: duplicate.duplicate_count })]);
      return { id: duplicate.id, status: duplicate.status, alreadyReported: true };
    }
    await client.query(`INSERT INTO video_moderation_audit(video_id,report_id,actor_id,action,reason,changes)
      VALUES($1,$2,$3,'report_submitted',$4,$5::jsonb)`,
    [id, inserted.id, actor.id, input.reason, JSON.stringify({ detailsLength: details.length })]);
    return { id: inserted.id, status: inserted.status, alreadyReported: false };
  });
  res.json(ReportVideoResponse.parse(result));
}));

router.get('/admin/video-reports', route(async (req, res) => {
  await adminActor(req);
  const query = parse(GetAdminVideoReportsQueryParams, req.query);
  const [rows, total] = await Promise.all([
    pool.query<AdminVideoReport>(
      `${adminVideoReportSelect} WHERE r.status=$1 ORDER BY r.created_at DESC,r.id DESC LIMIT 25 OFFSET $2`,
      [query.status, query.offset],
    ),
    pool.query<{ count: number }>('SELECT count(*)::int AS count FROM video_reports WHERE status=$1', [query.status]),
  ]);
  res.json(GetAdminVideoReportsResponse.parse({
    items: rows.rows,
    total: total.rows[0].count,
    nextOffset: query.offset + 25 < total.rows[0].count ? query.offset + 25 : null,
  }));
}));

router.get('/admin/video-publish-access-requests', route(async (req, res) => {
  await adminActor(req);
  const query = parse(GetAdminVideoPublishAccessRequestsQueryParams, req.query);
  const page = adminPage({ offset: query.offset });
  const [rows, total] = await Promise.all([
    pool.query<AdminVideoPublishAccessRequest & { requestedAt: Date; decidedAt: Date | null }>(
      `${adminVideoPublishAccessSelect} WHERE r.status='pending'
        ORDER BY r.requested_at DESC,r.id DESC LIMIT 25 OFFSET $1`, [page.offset],
    ),
    pool.query<{ count: number }>("SELECT count(*)::int AS count FROM video_publish_access_requests WHERE status='pending'"),
  ]);
  res.json(GetAdminVideoPublishAccessRequestsResponse.parse({
    items: rows.rows.map(videoPublishAccessAdminRecord),
    total: total.rows[0].count,
    nextOffset: page.offset + 25 < total.rows[0].count ? page.offset + 25 : null,
  }));
}));

router.post('/admin/video-publish-access-requests/:id/decision', route(async (req, res) => {
  const id = uuid(req.params.id);
  const input = parse(DecideAdminVideoPublishAccessRequestBody, req.body);
  const reason = reasonText(input.reason);
  const result = await adminWrite(req, false, async (db, actor) => {
    const request = (await db.query<{ userId: string; status: string }>(
      'SELECT user_id AS "userId",status FROM video_publish_access_requests WHERE id=$1 FOR UPDATE', [id],
    )).rows[0];
    if (!request) return fail(404, 'Video paylaşım başvurusu bulunamadı.');
    if (request.status !== 'pending') return fail(409, 'Bu başvuru daha önce sonuçlandırıldı.');
    const status = input.decision === 'approve' ? 'approved' : 'rejected';
    const updated = await db.query(
      `UPDATE video_publish_access_requests SET status=$2,decided_at=clock_timestamp(),decided_by=$3,decision_reason=$4
        WHERE id=$1 AND status='pending'`, [id, status, actor.id, reason],
    );
    if (!updated.rowCount) return fail(409, 'Bu başvuru daha önce sonuçlandırıldı.');
    await audit(db, actor.id, `video.publish_access.${input.decision}`, 'video_publish_access_request', id, reason,
      { userId: request.userId, before: 'pending', after: status });
    const complete = (await db.query<{
      id: string; userId: string; nickname: string; email: string | null; status: string;
      requestedAt: Date; decidedAt: Date | null; decisionReason: string | null;
    }>(
      `${adminVideoPublishAccessSelect} WHERE r.id=$1`, [id],
    )).rows[0];
    if (!complete) return fail(404, 'Video paylaşım başvurusu bulunamadı.');
    return videoPublishAccessAdminRecord(complete);
  });
  res.json(DecideAdminVideoPublishAccessRequestResponse.parse(result));
}));

router.post('/videos/publish-access-requests', route(async (req, res) => {
  const actor = await requirePerson(req);
  const result = await transaction(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`video-publish-access:${actor.id}`]);
    if (await canUploadVideo(actor.id, db)) return fail(409, 'Video paylaşım hakkın zaten açık.');
    const existing = (await db.query<{
      id: string; status: VideoPublishAccessState['status']; requested_at: Date;
      decided_at: Date | null; decision_reason: string | null;
    }>(`SELECT id,status,requested_at,decided_at,decision_reason
      FROM video_publish_access_requests WHERE user_id=$1 AND status='pending'
      ORDER BY requested_at DESC,id DESC LIMIT 1`, [actor.id])).rows[0];
    if (existing) return { created: false, state: {
      id: existing.id, status: existing.status, requestedAt: existing.requested_at.toISOString(),
      decidedAt: null, expiresAt: null, decisionReason: null,
    } };
    const inserted = (await db.query<{
      id: string; status: VideoPublishAccessState['status']; requested_at: Date;
      decided_at: Date | null; decision_reason: string | null;
    }>(`INSERT INTO video_publish_access_requests(user_id) VALUES($1)
      ON CONFLICT(user_id) WHERE status='pending' DO NOTHING
      RETURNING id,status,requested_at,decided_at,decision_reason`, [actor.id])).rows[0];
    if (!inserted) {
      const pending = (await db.query<{
        id: string; status: VideoPublishAccessState['status']; requested_at: Date;
      }>(`SELECT id,status,requested_at FROM video_publish_access_requests
        WHERE user_id=$1 AND status='pending' ORDER BY requested_at DESC,id DESC LIMIT 1`, [actor.id])).rows[0];
      if (!pending) return fail(409, 'Başvuru durumu değişti. Yeniden dene.');
      return { created: false, state: {
        id: pending.id, status: pending.status, requestedAt: pending.requested_at.toISOString(),
        decidedAt: null, expiresAt: null, decisionReason: null,
      } };
    }
    return { created: true, state: {
      id: inserted.id, status: inserted.status, requestedAt: inserted.requested_at.toISOString(),
      decidedAt: null, expiresAt: null, decisionReason: null,
    } };
  });
  res.status(result.created ? 201 : 200).json(RequestVideoPublishAccessResponse.parse(result.state));
}));

router.patch('/admin/video-reports/:id', route(async (req, res) => {
  const id = uuid(req.params.id), input = parse(DecideAdminVideoReportBody, req.body), reason = reasonText(input.reason);
  const result = await adminWrite(req, false, async (db, actor) => {
    const report = (await db.query<{
      id: string; videoId: string; status: string; moderationHidden: boolean;
    }>(`SELECT r.id,r.video_id AS "videoId",r.status,v.moderation_hidden AS "moderationHidden"
      FROM video_reports r JOIN videos v ON v.id=r.video_id WHERE r.id=$1 FOR UPDATE OF r,v`, [id])).rows[0];
    if (!report) return fail(404, 'Video bildirimi bulunamadı.');
    if (report.status !== 'pending') return fail(409, 'Bu bildirim daha önce incelendi. Listeyi yenile.');

    if (input.action === 'hide') {
      const pending = (await db.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM video_reports WHERE video_id=$1 AND status='pending'", [report.videoId],
      )).rows[0].count;
      if (!report.moderationHidden) {
        await db.query(`UPDATE videos SET moderation_hidden=true,moderation_hidden_at=clock_timestamp(),
          moderation_hidden_by=$2,moderation_reason=$3 WHERE id=$1`, [report.videoId, actor.id, reason]);
        await db.query(`INSERT INTO video_moderation_audit(video_id,report_id,actor_id,action,reason,changes)
          VALUES($1,$2,$3,'video_hidden',$4,$5::jsonb)`,
        [report.videoId, id, actor.id, reason, JSON.stringify({ beforeHidden: false, afterHidden: true, pendingReports: pending })]);
        await videoEvent(db, report.videoId);
      }
      await db.query(`UPDATE video_reports SET status='hidden',decided_at=clock_timestamp(),decided_by=$2,decision_reason=$3
        WHERE video_id=$1 AND status='pending'`, [report.videoId, actor.id, reason]);
      await audit(db, actor.id, 'video.report.hide', 'video', report.videoId, reason,
        { reportId: id, reportsClosed: pending, hidden: true });
    } else {
      await db.query(`UPDATE video_reports SET status='dismissed',decided_at=clock_timestamp(),
        decided_by=$2,decision_reason=$3 WHERE id=$1`, [id, actor.id, reason]);
      await db.query(`INSERT INTO video_moderation_audit(video_id,report_id,actor_id,action,reason,changes)
        VALUES($1,$2,$3,'report_dismissed',$4,$5::jsonb)`,
      [report.videoId, id, actor.id, reason, JSON.stringify({ beforeStatus: 'pending', afterStatus: 'dismissed' })]);
      await audit(db, actor.id, 'video.report.dismiss', 'video_report', id, reason,
        { videoId: report.videoId, beforeStatus: 'pending', afterStatus: 'dismissed' });
    }
    return adminVideoReport(id, db);
  });
  res.json(DecideAdminVideoReportResponse.parse(result));
}));

router.get('/videos/feed', route(async (req, res) => {
  const actor = await requirePerson(req);
  const [page, canUpload, publishAccess] = await Promise.all([
    loadVideos(actor.id, { cursor: req.query.cursor }),
    canUploadVideo(actor.id),
    videoPublishAccessState(actor.id),
  ]);
  res.json({ ...page, canUpload, publishAccess });
}));

router.get('/videos/saved', route(async (req, res) => {
  const actor = await requirePerson(req);
  const [page, canUpload, publishAccess] = await Promise.all([
    loadVideos(actor.id, { savedOnly: true, cursor: req.query.cursor }),
    canUploadVideo(actor.id),
    videoPublishAccessState(actor.id),
  ]);
  res.json({ ...page, canUpload, publishAccess });
}));

router.post('/videos/uploads', route(async (req, res) => {
  const actor = await requirePerson(req), input = parse(RequestVideoUploadBody, req.body);
  if (!await canUploadVideo(actor.id)) return fail(403, 'Video paylaşmak için kişiye özel aktif Premium üyeliği veya yazar rozeti gerekir.');
  if (input.size > MAX_VIDEO_BYTES) return fail(413, 'Video en fazla 100 MB olabilir.');
  const recent = await pool.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM videos WHERE author_id=$1 AND created_at>now()-interval '1 hour'",
    [actor.id],
  );
  if (recent.rows[0].count >= 10) return fail(429, 'Saatlik video yükleme sınırına ulaştın. Daha sonra tekrar dene.');

  const id = randomUUID();
  const expiresAt = new Date(Date.now() + UPLOAD_LIFETIME_MS);
  await pool.query(`INSERT INTO videos(id,author_id,status,content_type,size,upload_expires_at)
    VALUES($1,$2,'uploading',$3,$4,$5)`, [id, actor.id, input.contentType, input.size, expiresAt]);
  try {
    const uploadUrl = await videoUploadUrl(id, expiresAt.getTime());
    res.status(201).json({ id, uploadUrl, uploadExpiresAt: expiresAt.toISOString() });
  } catch (error) {
    await pool.query('DELETE FROM videos WHERE id=$1 AND author_id=$2 AND status=$3', [id, actor.id, 'uploading']);
    throw error;
  }
}));

router.post('/videos/uploads/:id/complete', route(async (req, res) => {
  const actor = await requirePerson(req), id = uuid(req.params.id);
  const input = parse(CompleteVideoUploadBody, req.body);
  const caption = input.caption.trim();
  if (!caption) return fail(400, 'Videoya kısa bir açıklama ekle.');

  await transaction(async (client) => {
    const upload = (await client.query<{
      author_id: string; status: string; content_type: string; size: number; upload_expires_at: Date;
    }>(`SELECT author_id,status,content_type,size,upload_expires_at FROM videos WHERE id=$1 FOR UPDATE`, [id])).rows[0];
    if (!upload || upload.author_id !== actor.id) return fail(404, 'Yükleme bulunamadı.');
    if (upload.status === 'published') return;
    if (upload.status !== 'uploading' || upload.upload_expires_at.getTime() <= Date.now()) return fail(410, 'Yükleme bağlantısının süresi doldu. Videoyu yeniden seç.');
    if (!await canUploadVideo(actor.id, client)) return fail(403, 'Video paylaşmak için kişiye özel aktif Premium üyeliği veya yazar rozeti gerekir.');

    const source = videoSourceObject(id);
    const canonical = videoCanonicalObject(id);
    const [metadata] = await source.getMetadata();
    const size = Number(metadata.size);
    if (size !== upload.size || size < 16 || size > MAX_VIDEO_BYTES) return fail(400, 'Video boyutu geçersiz veya yükleme tamamlanmadı.');
    const [header] = await source.download({ start: 0, end: 15 });
    if (header.toString('ascii', 4, 8) !== 'ftyp') return fail(400, 'Geçerli bir MP4 veya MOV video dosyası seç.');
    const [exists] = await canonical.exists();
    if (!exists) await source.copy(canonical);
    await canonical.setMetadata({ contentType: upload.content_type, cacheControl: 'private,no-store' });
    await client.query(`UPDATE videos SET status='published',caption=$2,audio_name=$3,duration_ms=$4,
      published_at=publication.published_at,expires_at=publication.published_at+interval '30 days'
      FROM (SELECT clock_timestamp() AS published_at) publication WHERE id=$1`,
    [id, caption, input.audioName?.trim() || null, input.durationMs ?? null]);
    await notifyAdminPublication(client, actor.id, 'video', id);
    await videoEvent(client, id);
  });
  res.json((await loadVideos(actor.id, { id })).items[0] ?? fail(404, 'Video yayınlanamadı.'));
}));

router.get('/videos/:id/comments', route(async (req, res) => {
  const actor = await requirePerson(req), id = uuid(req.params.id), page = cursor(req.query.cursor);
  if (!await videoIsPublished(id)) return fail(404, 'Video bulunamadı.');
  const owner = await videoAuthor(id);
  if (owner) await assertDirectContactOpen(pool, actor.id, owner);
  const rows = (await pool.query<{ id: string; client_id: string; body: string; created_at: Date }>(`SELECT id,client_id,body,created_at
    FROM video_comments WHERE video_id=$1 AND deleted_at IS NULL AND ${directContactOpenSql('$4', 'author_id')}
      AND ($2::timestamptz IS NULL OR (created_at,id)<($2::timestamptz,$3::uuid))
    ORDER BY created_at DESC,id DESC LIMIT 51`, [id, page.date, page.id, actor.id])).rows;
  const pageRows = rows.slice(0, 50);
  const items = await Promise.all(pageRows.map(async row => (await videoCommentData([row.id], actor.id))[0]));
  const last = pageRows.at(-1);
  res.json({ items, nextCursor: rows.length > 50 && last ? cursorFor(last.created_at, last.id) : null });
}));

router.post('/videos/:id/comments', route(async (req, res) => {
  const actor = await requirePerson(req), id = uuid(req.params.id), input = parse(CreateVideoCommentBody, req.body);
  const body = input.body.trim();
  if (!body || body.length > 1000) return fail(400, 'Yorumunu 1–1000 karakter arasında yaz.');
  const commentId = await transaction(async client => {
    const video = (await client.query<{ id: string; author_id: string | null }>(
      `SELECT id,author_id FROM videos WHERE id=$1 AND status='published' AND deleted_at IS NULL AND NOT moderation_hidden
        AND coalesce(expires_at,published_at+interval '30 days')>clock_timestamp() FOR UPDATE`,
      [id],
    )).rows[0];
    if (!video) return fail(404, 'Video bulunamadı.');
    if (video.author_id) await assertDirectContactOpen(client, actor.id, video.author_id);
    const previous = (await client.query<{ id: string; body: string }>(
      'SELECT id,body FROM video_comments WHERE video_id=$1 AND author_id=$2 AND client_id=$3',
      [id, actor.id, uuid(input.clientId)],
    )).rows[0];
    if (previous) {
      if (previous.body !== body) return fail(409, 'Bu yorum kimliği başka bir yoruma ait.');
      return previous.id;
    }
    await assertCanCommunicate(client, actor.id);
    const recent = await client.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM video_comments WHERE author_id=$1 AND created_at>now()-interval '1 minute' AND deleted_at IS NULL",
      [actor.id],
    );
    if (recent.rows[0].count >= 30) return fail(429, 'Çok sık yorum gönderiyorsun. Biraz bekleyip tekrar dene.');
    const inserted = (await client.query<{ id: string }>(
      'INSERT INTO video_comments(video_id,author_id,client_id,body) VALUES($1,$2,$3,$4) RETURNING id',
      [id, actor.id, uuid(input.clientId), body],
    )).rows[0];
    if (video.author_id && video.author_id !== actor.id) {
      await client.query(`INSERT INTO social_notifications(recipient_id,actor_id,kind,event_key,video_id,notification_body)
        VALUES($1,$2,'video_comment',$3,$4,$5) ON CONFLICT(recipient_id,event_key) DO NOTHING`,
      [video.author_id, actor.id, `video-comment:${inserted.id}`, id, `${actor.nickname} videona yorum yaptı.`]);
    }
    await videoEvent(client, id, true);
    return inserted.id;
  });
  const comment = (await videoCommentData([commentId], actor.id))[0];
  const count = (await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM video_comments WHERE video_id=$1 AND deleted_at IS NULL
      AND ${directContactOpenSql('$2', 'author_id')}`,
    [id, actor.id],
  )).rows[0].count;
  res.status(201).json({ comment, commentCount: count });
}));

router.delete('/videos/:id/comments/:commentId', route(async (req, res) => {
  const actor = await requirePerson(req), id = uuid(req.params.id), commentId = uuid(req.params.commentId);
  const deleted = await transaction(async client => {
    const result = await client.query(`UPDATE video_comments SET body='',deleted_at=clock_timestamp()
      WHERE id=$1 AND video_id=$2 AND author_id=$3 AND deleted_at IS NULL RETURNING id`, [commentId, id, actor.id]);
    if (result.rowCount) await videoEvent(client, id);
    return result;
  });
  if (!deleted.rowCount) {
    const comment = (await pool.query('SELECT author_id FROM video_comments WHERE id=$1 AND video_id=$2', [commentId, id])).rows[0];
    if (!comment) return fail(404, 'Yorum bulunamadı.');
    if (comment.author_id !== actor.id) return fail(403, 'Yalnızca kendi yorumunu silebilirsin.');
  }
  res.status(204).end();
}));

router.put('/videos/:id/like', route(async (req, res) => {
  const actor = await requirePerson(req), id = uuid(req.params.id), input = parse(SetVideoLikeBody, req.body);
  const result = await transaction(async client => {
    const video = (await client.query<{ author_id: string | null }>(
      `SELECT author_id FROM videos WHERE id=$1 AND status='published' AND deleted_at IS NULL AND NOT moderation_hidden
        AND coalesce(expires_at,published_at+interval '30 days')>clock_timestamp() FOR UPDATE`, [id],
    )).rows[0];
    if (!video) return fail(404, 'Video bulunamadı.');
    if (video.author_id) await assertDirectContactOpen(client, actor.id, video.author_id);
    const changed = input.liked
      ? await client.query('INSERT INTO video_likes(video_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING video_id', [id, actor.id])
      : await client.query('DELETE FROM video_likes WHERE video_id=$1 AND user_id=$2 RETURNING video_id', [id, actor.id]);
    if (changed.rowCount) {
      if (input.liked && video.author_id && video.author_id !== actor.id) {
        await client.query(`INSERT INTO social_notifications(recipient_id,actor_id,kind,event_key,video_id,notification_body)
          VALUES($1,$2,'video_like',$3,$4,$5) ON CONFLICT(recipient_id,event_key) DO NOTHING`,
        [video.author_id, actor.id, `video-like:${id}:${actor.id}`, id, `${actor.nickname} videonu beğendi.`]);
      }
      await videoEvent(client, id, true);
    }
    const likeCount = (await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM video_likes WHERE video_id=$1
        AND ${directContactOpenSql('$2', 'user_id')}`, [id, actor.id],
    )).rows[0].count;
    return { likeCount };
  });
  res.json({ liked: input.liked, likeCount: result.likeCount });
}));

router.put('/videos/:id/save', route(async (req, res) => {
  const actor = await requirePerson(req), id = uuid(req.params.id), input = parse(SetVideoSaveBody, req.body);
  const result = await transaction(async client => {
    const video = (await client.query(`SELECT id FROM videos WHERE id=$1 AND status='published' AND deleted_at IS NULL
      AND NOT moderation_hidden AND coalesce(expires_at,published_at+interval '30 days')>clock_timestamp() FOR UPDATE`, [id])).rowCount;
    if (!video) return fail(404, 'Video bulunamadı.');
    const changed = input.saved
      ? await client.query('INSERT INTO saved_videos(video_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING video_id', [id, actor.id])
      : await client.query('DELETE FROM saved_videos WHERE video_id=$1 AND user_id=$2 RETURNING video_id', [id, actor.id]);
    if (changed.rowCount) await videoEvent(client, id);
    return (await client.query<{ saved: boolean }>('SELECT EXISTS(SELECT 1 FROM saved_videos WHERE video_id=$1 AND user_id=$2) AS saved', [id, actor.id])).rows[0].saved;
  });
  res.json({ saved: result });
}));

router.post('/videos/:id/views', route(async (req, res) => {
  const actor = await requirePerson(req), id = uuid(req.params.id);
  const result = await transaction(async client => {
    const video = (await client.query<{ author_id: string | null }>(
      `SELECT author_id FROM videos WHERE id=$1 AND status='published' AND deleted_at IS NULL
        AND NOT moderation_hidden AND coalesce(expires_at,published_at+interval '30 days')>clock_timestamp()
        FOR UPDATE`, [id],
    )).rows[0];
    if (!video) return fail(404, 'Video bulunamadı.');

    let counted = false;
    if (video.author_id !== actor.id) {
      counted = ((await client.query(
        `INSERT INTO video_views(video_id,viewer_id) VALUES($1,$2)
          ON CONFLICT (video_id,viewer_id) DO NOTHING RETURNING video_id`,
        [id, actor.id],
      )).rowCount ?? 0) > 0;
    }
    const viewCount = (await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM video_views WHERE video_id=$1
        AND ${directContactOpenSql('$2', 'viewer_id')}`, [id, actor.id],
    )).rows[0].count;
    return { counted, viewCount };
  });
  res.json(result);
}));

router.get('/videos/:id', route(async (req, res) => {
  const actor = await requirePerson(req), id = uuid(req.params.id);
  res.json((await loadVideos(actor.id, { id })).items[0] ?? fail(404, 'Video bulunamadı.'));
}));

router.delete('/videos/:id', route(async (req, res) => {
  const actor = await requirePerson(req), id = uuid(req.params.id);
  await transaction(async db => {
    const video = (await db.query<{ author_id: string | null; status: string; moderation_hidden: boolean }>(
      'SELECT author_id,status,moderation_hidden FROM videos WHERE id=$1 FOR UPDATE', [id],
    )).rows[0];
    if (!video) return fail(404, 'Video bulunamadı.');
    if (video.author_id !== actor.id) return fail(403, 'Yalnızca kendi videonu kaldırabilirsin.');
    if (video.status === 'deleted') return;
    if (video.status !== 'published') return fail(404, 'Video bulunamadı.');
    await db.query(`UPDATE videos SET status='deleted',deleted_at=clock_timestamp(),deleted_by=$2
      WHERE id=$1`, [id, actor.id]);
    await db.query(`INSERT INTO video_moderation_audit(video_id,actor_id,action,reason,changes)
      VALUES($1,$2,'video_deleted','Yazar kendi videosunu kaldırdı.',$3::jsonb)`,
    [id, actor.id, JSON.stringify({ beforeStatus: 'published', afterStatus: 'deleted', moderationHidden: video.moderation_hidden })]);
    await videoEvent(db, id);
  });
  res.status(204).end();
}));

async function videoCommentData(ids: string[], viewerId: string): Promise<VideoComment[]> {
  if (!ids.length) return [];
  const rows = (await pool.query<{ id: string; client_id: string; body: string; created_at: Date; author: VideoComment['author'] }>(
    `SELECT c.id,c.client_id,c.body,c.created_at,
      ${authorJson('$2')} AS author
    FROM video_comments c JOIN community_users u ON u.id=c.author_id
    WHERE c.id=ANY($1::uuid[]) AND c.deleted_at IS NULL
      AND ${directContactOpenSql('$2', 'c.author_id')} ORDER BY c.created_at DESC,c.id DESC`,
    [ids, viewerId],
  )).rows;
  return rows.map(row => ({
    id: row.id, clientId: row.client_id, body: row.body, author: row.author, createdAt: row.created_at,
  }));
}

export default router;
