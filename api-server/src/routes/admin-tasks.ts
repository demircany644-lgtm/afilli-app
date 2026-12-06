import { Router, type IRouter } from 'express';
import {
  CreateAdminTaskBody, CreateAdminTaskResponse,
  GetAdminTasksQueryParams, GetAdminTasksResponse,
  SearchAdminTaskAssigneesQueryParams, SearchAdminTaskAssigneesResponse,
  UpdateAdminTaskBody, UpdateAdminTaskParams, UpdateAdminTaskResponse,
} from '@workspace/api-zod';
import { fail, parse, route, uuid } from '../lib/community';
import { taskActor, taskWrite } from '../lib/admin';
import { createAdminTask, getAdminTasks, searchAdminTaskAssignees, updateAdminTask } from '../lib/admin-tasks';

const router: IRouter = Router();

router.get('/admin/tasks/assignees', route(async (req, res) => {
  await taskActor(req);
  const params = parse(SearchAdminTaskAssigneesQueryParams, req.query);
  res.json(SearchAdminTaskAssigneesResponse.parse(await searchAdminTaskAssignees(params.offset, params.q)));
}));

router.get('/admin/tasks', route(async (req, res) => {
  const actor = await taskActor(req);
  const { offset } = parse(GetAdminTasksQueryParams, req.query);
  res.json(GetAdminTasksResponse.parse(await getAdminTasks(actor, offset)));
}));

router.post('/admin/tasks', route(async (req, res) => {
  const input = parse(CreateAdminTaskBody, req.body);
  const task = await taskWrite(req, (db, actor) => createAdminTask(db, actor, input));
  res.status(201).json(CreateAdminTaskResponse.parse(task));
}));

router.patch('/admin/tasks/:taskId', route(async (req, res) => {
  const { taskId } = parse(UpdateAdminTaskParams, req.params);
  const { status } = parse(UpdateAdminTaskBody, req.body);
  const task = await taskWrite(req, (db, actor) => updateAdminTask(db, actor, uuid(taskId), status));
  res.json(UpdateAdminTaskResponse.parse(task));
}));

export default router;
