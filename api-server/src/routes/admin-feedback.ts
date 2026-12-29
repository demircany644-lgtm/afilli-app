import { Router, type IRouter } from 'express';
import { randomUUID } from 'node:crypto';
import { pool, type PoolClient } from '@workspace/db';
import {
  AdminFeedback,
  AdminFeedbackHistoryItem,
  GetAdminFeedbackHistoryResponse,
  GetAdminFeedbackQueryParams,
  GetAdminFeedbackResponse,
  UpdateAdminFeedbackBody,
  UpdateAdminFeedbackResponse,
} from '@workspace/api-zod';
import { adminActor, adminWrite, audit } from '../lib/admin';
import { route, parse, uuid, fail } from '../lib/community';

const router: IRouter = Router();
const PAGE_SIZE = 25;
const HISTORY_LIMIT = 100;

type AdminFeedbackRow = AdminFeedback & { createdAt: Date | string; updatedAt: Date | string };
function serialize(row: AdminFeedbackRow): AdminFeedback {
  return {
    ...row,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

async function readAdminFeedback(db: PoolClient | typeof pool, id: string) {
  const result = await db.query<AdminFeedbackRow>(`SELECT f.id,f.type,f.subject,f.description,f.status,
      f.attachment_id AS "attachmentId",f.admin_reply AS "adminReply",
      f.created_at AS "createdAt",f.updated_at AS "updatedAt",
      f.user_id AS "userId",u.nickname,a.email
    FROM user_feedback f
    JOIN community_users u ON u.id=f.user_id
    JOIN afilli_auth_accounts a ON a.user_id=f.user_id
    WHERE f.id=$1`, [id]);
  return result.rows[0] ? serialize(result.rows[0]) : null;
}

router.get('/admin/feedback', route(async (req, res) => {
  await adminActor(req);
  const { type, status, q, offset } = parse(GetAdminFeedbackQueryParams, req.query);
  const search = q?.trim() ? `%${q.trim()}%` : null;
  const values = [type ?? null, status ?? null, search];
  const where = `($1::text IS NULL OR f.type=$1)
    AND ($2::text IS NULL OR f.status=$2)
    AND ($3::text IS NULL OR f.subject ILIKE $3 OR f.description ILIKE $3
      OR u.nickname ILIKE $3 OR a.email ILIKE $3)`;
  const [count, result] = await Promise.all([
    pool.query<{ total: number }>(`SELECT count(*)::int AS total FROM user_feedback f
      JOIN community_users u ON u.id=f.user_id JOIN afilli_auth_accounts a ON a.user_id=f.user_id WHERE ${where}`, values),
    pool.query<AdminFeedbackRow>(`SELECT f.id,f.type,f.subject,f.description,f.status,
        f.attachment_id AS "attachmentId",f.admin_reply AS "adminReply",
        f.created_at AS "createdAt",f.updated_at AS "updatedAt",
        f.user_id AS "userId",u.nickname,a.email
      FROM user_feedback f
      JOIN community_users u ON u.id=f.user_id
      JOIN afilli_auth_accounts a ON a.user_id=f.user_id
      WHERE ${where} ORDER BY f.created_at DESC,f.id DESC LIMIT $4 OFFSET $5`,
    [...values, PAGE_SIZE, offset]),
  ]);
  const items = result.rows.map(serialize);
  const total = count.rows[0]?.total ?? 0;
  res.json(GetAdminFeedbackResponse.parse({
    items,
    total,
    nextOffset: offset + items.length < total ? offset + items.length : null,
  }));
}));

router.patch('/admin/feedback/:id', route(async (req, res) => {
  const id = uuid(req.params.id);
  const input = parse(UpdateAdminFeedbackBody, req.body);
  const hasReply = Object.hasOwn(input, 'reply');
  if (!Object.hasOwn(input, 'status') && !hasReply) return fail(400, 'Durum veya yanıt değişikliği gerekli.');
  let normalizedReply: string | null | undefined;
  if (hasReply) {
    if (input.reply === null) normalizedReply = null;
    else if (typeof input.reply === 'string') normalizedReply = input.reply.trim();
    else return fail(400, 'Yanıt geçersiz.');
    if (normalizedReply !== null && (normalizedReply.length < 3 || normalizedReply.length > 3000)) {
      return fail(400, 'Yanıt 3–3000 karakter olmalı.');
    }
  }
  const updated = await adminWrite(req, false, async (db, actor) => {
    const current = (await db.query<{
      status: AdminFeedback['status']; admin_reply: string | null; user_id: string; type: AdminFeedback['type'];
    }>(
      'SELECT status,admin_reply,user_id,type FROM user_feedback WHERE id=$1 FOR UPDATE', [id],
    )).rows[0];
    if (!current) return fail(404, 'Geri bildirim bulunamadı.');
    const nextStatus = input.status ?? current.status;
    const nextReply = hasReply ? normalizedReply! : current.admin_reply;
    if (nextStatus === 'answered' && !nextReply) {
      return fail(400, 'Yanıtlanan duruma geçmek için kullanıcıya yanıt yaz.');
    }
    const replyChanged = nextReply !== current.admin_reply;
    const statusChanged = nextStatus !== current.status;
    if (replyChanged || statusChanged) {
      await db.query(
        'UPDATE user_feedback SET status=$2,admin_reply=$3,updated_at=clock_timestamp() WHERE id=$1',
        [id, nextStatus, nextReply],
      );
      if (replyChanged && nextReply) {
        const notificationBody = current.type === 'complaint'
          ? 'Afilli ekibi şikâyetine yanıt verdi.'
          : 'Afilli ekibi önerine yanıt verdi.';
        await db.query(`INSERT INTO social_notifications
            (recipient_id,actor_id,kind,event_key,notification_body)
          VALUES($1,$2,'feedback_reply',$3,$4)
          ON CONFLICT(recipient_id,event_key) DO NOTHING`,
        [current.user_id, actor.id, `feedback-reply:${id}:${randomUUID()}`, notificationBody]);
      }
      const staff = await db.query<{ nickname: string }>(
        'SELECT nickname FROM community_users WHERE id=$1', [actor.id],
      );
      await audit(db, actor.id, 'feedback.update', 'user_feedback', id,
        'Geri bildirim durumu veya yanıtı güncellendi.', {
          previousStatus: current.status,
          nextStatus,
          replyChanged,
          actor: { id: actor.id, nickname: staff.rows[0]?.nickname ?? '', role: actor.role },
        });
    }
    const row = await readAdminFeedback(db, id);
    if (!row) return fail(404, 'Geri bildirim bulunamadı.');
    return row;
  });
  res.json(UpdateAdminFeedbackResponse.parse(updated));
}));

router.get('/admin/feedback/:id/history', route(async (req, res) => {
  await adminActor(req);
  const id = uuid(req.params.id);
  const exists = await pool.query('SELECT 1 FROM user_feedback WHERE id=$1', [id]);
  if (!exists.rowCount) return fail(404, 'Geri bildirim bulunamadı.');
  const history = await pool.query<AdminFeedbackHistoryItem & { createdAt: Date }>(`SELECT id,actor_id AS "actorId",
      changes->'actor'->>'nickname' AS "actorNickname",changes->'actor'->>'role' AS "actorRole",
      CASE WHEN action='feedback.update' THEN 'Yanıt veya durum güncellendi' ELSE action END AS action,
      changes->>'previousStatus' AS "previousStatus",changes->>'nextStatus' AS "nextStatus",
      coalesce((changes->>'replyChanged')::boolean,false) AS "replyChanged",created_at AS "createdAt"
    FROM (
      SELECT id,actor_id,action,changes,created_at FROM admin_audit
      WHERE target_type='user_feedback' AND target_id=$1
      ORDER BY created_at DESC,id DESC LIMIT $2
    ) recent
    ORDER BY created_at,id`, [id, HISTORY_LIMIT]);
  res.json(GetAdminFeedbackHistoryResponse.parse(history.rows.map(row => ({
    ...row,
    createdAt: new Date(row.createdAt).toISOString(),
  }))));
}));

export default router;
