import type { PoolClient } from '@workspace/db';
import { pool } from '@workspace/db';
import type { AdminRole, AdminTask, AdminTaskStatus } from '@workspace/api-zod';
import { fail } from './community';
import { audit } from './admin';

type Actor = { id: string; role: AdminRole; nickname: string };
type TaskRow = AdminTask & { createdAt: Date; updatedAt: Date; completedAt: Date | null };

function taskRecord(row: TaskRow): AdminTask {
  return {
    ...row,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
    completedAt: row.completedAt ? new Date(row.completedAt) : null,
  };
}

const TASK_COLUMNS = `id,title,description,status,created_by AS "createdBy",creator_nickname AS "creatorNickname",
  assigned_to AS "assignedTo",assigned_nickname AS "assignedNickname",created_at AS "createdAt",
  updated_at AS "updatedAt",completed_at AS "completedAt"`;

export async function getAdminTasks(actor: Actor, offset: number) {
  const scope = actor.role === 'operator' ? 'WHERE created_by=$1 OR assigned_to=$1' : '';
  const values = actor.role === 'operator' ? [actor.id, offset] : [offset];
  const offsetArg = actor.role === 'operator' ? '$2' : '$1';
  const [rows, count] = await Promise.all([
    pool.query<TaskRow>(`SELECT ${TASK_COLUMNS} FROM afilli_admin_tasks ${scope}
      ORDER BY updated_at DESC,id DESC LIMIT 25 OFFSET ${offsetArg}`, values),
    pool.query<{ total: number }>(`SELECT count(*)::int AS total FROM afilli_admin_tasks ${scope}`, values.slice(0, actor.role === 'operator' ? 1 : 0)),
  ]);
  const total = count.rows[0].total;
  return {
    items: rows.rows.map(taskRecord),
    total,
    nextOffset: offset + 25 < total ? offset + 25 : null,
  };
}

export async function searchAdminTaskAssignees(offset: number, q: string) {
  const search = q.trim().toLocaleLowerCase('tr-TR');
  if (!search || search.length > 100) return fail(400, 'Kullanıcı araması 1–100 karakter olmalı.');
  const [rows, count] = await Promise.all([
    pool.query(`SELECT u.id,u.nickname,a.role FROM afilli_auth_accounts a
      JOIN community_users u ON u.id=a.user_id
      WHERE NOT a.disabled AND a.role IN ('operator','admin','management','superadmin')
        AND (position($1 in lower(u.id))>0 OR position($1 in lower(u.nickname))>0)
      ORDER BY u.nickname,u.id LIMIT 25 OFFSET $2`, [search, offset]),
    pool.query(`SELECT count(*)::int AS total FROM afilli_auth_accounts a
      JOIN community_users u ON u.id=a.user_id
      WHERE NOT a.disabled AND a.role IN ('operator','admin','management','superadmin')
        AND (position($1 in lower(u.id))>0 OR position($1 in lower(u.nickname))>0)`, [search]),
  ]);
  const total = count.rows[0].total;
  return { items: rows.rows, total, nextOffset: offset + 25 < total ? offset + 25 : null };
}

export async function createAdminTask(
  db: PoolClient,
  actor: Actor,
  input: { title: string; description: string; assignedTo: string },
) {
  const title = input.title.trim(), description = input.description.trim();
  const assignee = (await db.query<{ nickname: string }>(`SELECT u.nickname FROM community_users u
    JOIN afilli_auth_accounts a ON a.user_id=u.id
    WHERE u.id=$1 AND NOT a.disabled AND a.role IN ('operator','admin','management','superadmin')
    FOR KEY SHARE OF u,a`, [input.assignedTo])).rows[0];
  if (!assignee) return fail(409, 'Görev yalnızca etkin bir operatöre veya yöneticiye atanabilir.');
  const task = (await db.query<TaskRow>(`INSERT INTO afilli_admin_tasks
    (title,description,created_by,creator_nickname,assigned_to,assigned_nickname)
    VALUES($1,$2,$3,$4,$5,$6) RETURNING ${TASK_COLUMNS}`,
  [title, description, actor.id, actor.nickname, input.assignedTo, assignee.nickname])).rows[0];
  await audit(db, actor.id, 'task.create', 'admin_task', task.id, `Görev atandı: ${title}`, {
    taskId: task.id, assignedTo: input.assignedTo, assignedNickname: assignee.nickname,
  });
  return taskRecord(task);
}

export async function updateAdminTask(
  db: PoolClient,
  actor: Actor,
  taskId: string,
  status: AdminTaskStatus,
) {
  const before = (await db.query<TaskRow>(
    `SELECT ${TASK_COLUMNS} FROM afilli_admin_tasks WHERE id=$1 FOR UPDATE`, [taskId],
  )).rows[0];
  if (!before) return fail(404, 'Görev bulunamadı.');
  if (actor.role === 'operator' && actor.id !== before.createdBy && actor.id !== before.assignedTo) {
    return fail(403, 'Bu görevi görüntüleme veya güncelleme yetkin yok.');
  }
  if (before.status === status) return taskRecord(before);
  const after = (await db.query<TaskRow>(`UPDATE afilli_admin_tasks SET status=$2,updated_at=clock_timestamp(),
    completed_at=CASE WHEN $2='completed' THEN clock_timestamp() ELSE NULL END
    WHERE id=$1 RETURNING ${TASK_COLUMNS}`, [taskId, status])).rows[0];
  await audit(db, actor.id, 'task.status', 'admin_task', taskId, 'Görev durumu güncellendi.', {
    before: before.status, after: status,
  });
  return taskRecord(after);
}
