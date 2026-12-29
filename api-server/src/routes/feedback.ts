import { Router, type IRouter } from 'express';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import {
  CreateFeedbackBody,
  CreateFeedbackResponse,
  CompleteFeedbackUploadResponse,
  FeedbackItem,
  GetFeedbackMediaAccessResponse,
  GetMyFeedbackQueryParams,
  GetMyFeedbackResponse,
  RequestFeedbackUploadBody,
  RequestFeedbackUploadResponse,
} from '@workspace/api-zod';
import { adminActor } from '../lib/admin';
import { CommunityError, route, parse, requirePerson, uuid, fail, transaction } from '../lib/community';
import {
  feedbackCanonicalObject,
  feedbackImageAccessUrl,
  feedbackSourceObject,
  feedbackUploadUrl,
  prepareFeedbackObject,
} from '../lib/bulletin-storage';

const router: IRouter = Router();
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const DAILY_UPLOAD_COUNT = 20;
const DAILY_UPLOAD_BYTES = 100 * 1024 * 1024;
const DAILY_SUBMISSION_COUNT = 10;
const PAGE_SIZE = 20;

type FeedbackRow = {
  id: string;
  type: FeedbackItem['type'];
  subject: string;
  description: string;
  status: FeedbackItem['status'];
  attachmentId: string | null;
  adminReply: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
};

function serializeFeedback(row: FeedbackRow): FeedbackItem {
  return {
    ...row,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

router.get('/feedback', route(async (req, res) => {
  const owner = await requirePerson(req);
  const { offset } = parse(GetMyFeedbackQueryParams, req.query);
  const [count, result] = await Promise.all([
    pool.query<{ total: number }>('SELECT count(*)::int AS total FROM user_feedback WHERE user_id=$1', [owner.id]),
    pool.query<FeedbackRow>(`SELECT id,type,subject,description,status,attachment_id AS "attachmentId",
        admin_reply AS "adminReply",created_at AS "createdAt",updated_at AS "updatedAt"
      FROM user_feedback WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT $2 OFFSET $3`,
    [owner.id, PAGE_SIZE, offset]),
  ]);
  const items = result.rows.map(serializeFeedback);
  const total = count.rows[0]?.total ?? 0;
  res.json(GetMyFeedbackResponse.parse({
    items,
    total,
    nextOffset: offset + items.length < total ? offset + items.length : null,
  }));
}));

router.post('/feedback', route(async (req, res) => {
  const owner = await requirePerson(req);
  const input = parse(CreateFeedbackBody, req.body);
  const subject = input.subject.replace(/\s+/g, ' ').trim();
  const description = input.description.replace(/\r\n?/g, '\n').trim();
  if (!subject || subject.length > 120 || !description || description.length > 5000) {
    return fail(400, 'Başlık ve açıklama boş olamaz; başlık 120, açıklama 5000 karakteri geçemez.');
  }
  const attachmentId = input.attachmentId ?? null;

  const result = await transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`feedback-submit:${owner.id}`]);
    const existing = await db.query<FeedbackRow & { user_id: string; request_id: string }>(
      `SELECT id,user_id,request_id,type,subject,description,status,attachment_id AS "attachmentId",
          admin_reply AS "adminReply",created_at AS "createdAt",updated_at AS "updatedAt"
        FROM user_feedback WHERE user_id=$1 AND request_id=$2 FOR UPDATE`,
      [owner.id, input.requestId],
    );
    const replay = existing.rows[0];
    if (replay) {
      if (replay.type !== input.type || replay.subject !== subject || replay.description !== description
        || replay.attachmentId !== attachmentId) {
        return fail(409, 'Bu gönderim kimliği farklı bir içerikle daha önce kullanılmış.');
      }
      return { row: replay, created: false };
    }
    const recent = await db.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM user_feedback WHERE user_id=$1 AND created_at>now()-interval '24 hours'`,
      [owner.id],
    );
    if ((recent.rows[0]?.count ?? 0) >= DAILY_SUBMISSION_COUNT) {
      return fail(429, 'Günlük gönderim sınırına ulaştın. Daha sonra tekrar dene.');
    }
    if (attachmentId) {
      const media = await db.query<{ owner_id: string; ready: boolean }>(
        'SELECT owner_id,ready FROM feedback_media WHERE id=$1 FOR UPDATE', [attachmentId],
      );
      if (!media.rows[0] || media.rows[0].owner_id !== owner.id || !media.rows[0].ready) {
        return fail(404, 'Yüklenen fotoğraf bulunamadı.');
      }
      const used = await db.query('SELECT 1 FROM user_feedback WHERE attachment_id=$1', [attachmentId]);
      if (used.rowCount) return fail(409, 'Bu fotoğraf başka bir gönderimde kullanılmış.');
    }
    const inserted = await db.query<FeedbackRow>(
      `INSERT INTO user_feedback(user_id,request_id,type,subject,description,attachment_id)
        VALUES($1,$2,$3,$4,$5,$6)
        RETURNING id,type,subject,description,status,attachment_id AS "attachmentId",
          admin_reply AS "adminReply",created_at AS "createdAt",updated_at AS "updatedAt"`,
      [owner.id, input.requestId, input.type, subject, description, attachmentId],
    );
    return { row: inserted.rows[0], created: true };
  });

  res.status(result.created ? 201 : 200).json(CreateFeedbackResponse.parse(serializeFeedback(result.row)));
}));

router.post('/feedback/uploads', route(async (req, res) => {
  const owner = await requirePerson(req);
  const rawSize = typeof req.body?.size === 'number' ? req.body.size : null;
  if (rawSize !== null && rawSize > MAX_IMAGE_BYTES) return fail(413, 'Fotoğraf en fazla 10 MB olabilir.');
  const input = parse(RequestFeedbackUploadBody, req.body);
  const id = randomUUID();
  const uploadURL = await feedbackUploadUrl(id);
  await transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`feedback-upload:${owner.id}`]);
    const quota = await db.query<{ count: number; size: string }>(
      `SELECT count(*)::int AS count,coalesce(sum(size),0)::text AS size
        FROM feedback_media WHERE owner_id=$1 AND created_at>now()-interval '24 hours'`,
      [owner.id],
    );
    if ((quota.rows[0]?.count ?? 0) >= DAILY_UPLOAD_COUNT
      || Number(quota.rows[0]?.size ?? 0) + input.size > DAILY_UPLOAD_BYTES) {
      return fail(429, 'Günlük fotoğraf yükleme sınırına ulaştın. Daha sonra tekrar dene.');
    }
    await db.query(
      'INSERT INTO feedback_media(id,owner_id,content_type,size) VALUES($1,$2,$3,$4)',
      [id, owner.id, input.contentType, input.size],
    );
  });
  res.json(RequestFeedbackUploadResponse.parse({ id, uploadUrl: uploadURL }));
}));

router.post('/feedback/uploads/:id/complete', route(async (req, res) => {
  const owner = await requirePerson(req);
  const id = uuid(req.params.id);
  await transaction(async db => {
    const row = (await db.query<{ owner_id: string; content_type: string; size: number; ready: boolean }>(
      'SELECT owner_id,content_type,size,ready FROM feedback_media WHERE id=$1 FOR UPDATE', [id],
    )).rows[0];
    if (!row || row.owner_id !== owner.id) return fail(404, 'Yüklenen fotoğraf bulunamadı.');
    if (row.ready) return;
    try {
      const normalized = await prepareFeedbackObject(id, row.content_type, row.size);
      await feedbackCanonicalObject(id).save(normalized, {
        resumable: false,
        contentType: 'image/jpeg',
        metadata: { cacheControl: 'private,max-age=0,no-store' },
      });
      await db.query('UPDATE feedback_media SET ready=true WHERE id=$1', [id]);
      await feedbackSourceObject(id).delete({ ignoreNotFound: true }).catch(() => {});
    } catch {
      await feedbackSourceObject(id).delete({ ignoreNotFound: true }).catch(() => {});
      return fail(400, 'Fotoğraf yüklemesi tamamlanmadı veya görsel geçersiz. JPEG, PNG ya da WebP seçip yeniden dene.');
    }
  });
  res.json(CompleteFeedbackUploadResponse.parse({ id, url: `/api/feedback/media/${id}/access` }));
}));

router.get('/feedback/media/:id/access', route(async (req, res) => {
  const owner = await requirePerson(req);
  const id = uuid(req.params.id);
  const media = (await pool.query<{ ownerId: string; ready: boolean }>(
    'SELECT owner_id AS "ownerId",ready FROM feedback_media WHERE id=$1', [id],
  )).rows[0];
  if (!media?.ready) return fail(404, 'Fotoğraf bulunamadı.');
  if (media.ownerId !== owner.id) {
    try {
      await adminActor(req);
    } catch (error) {
      if (error instanceof CommunityError && error.status === 403) return fail(404, 'Fotoğraf bulunamadı.');
      throw error;
    }
    const attached = await pool.query('SELECT 1 FROM user_feedback WHERE attachment_id=$1', [id]);
    if (!attached.rowCount) return fail(404, 'Fotoğraf bulunamadı.');
  }
  res.json(GetFeedbackMediaAccessResponse.parse({ id, url: await feedbackImageAccessUrl(id) }));
}));

export default router;
