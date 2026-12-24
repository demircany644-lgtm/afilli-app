import { Router, type IRouter } from 'express';
import {
  CreateOkeyTableBody,
  DiscardOkeyTileBody,
  DrawOkeyTileBody,
  JoinOkeyTableBody,
  QuickJoinOkeyTableBody,
  RespondToOkeyRematchBody,
} from '@workspace/api-zod';
import { parse, requirePerson, route, uuid } from '../lib/community';
import {
  createOkeyTable,
  discardOkeyTileForPlayer,
  drawOkeyTileForPlayer,
  getOkeyScores,
  getOkeyTable,
  getOkeyTables,
  joinOkeyTable,
  leaveOkeyTable,
  quickJoinOkeyTable,
  requestOkeyRematch,
  respondToOkeyRematch,
} from '../lib/okey-service';

const router: IRouter = Router();

router.get('/okey/tables', route(async (_req, res) => {
  await requirePerson(_req);
  res.json(await getOkeyTables());
}));

router.post('/okey/tables', route(async (req, res) => {
  const person = await requirePerson(req);
  const input = parse(CreateOkeyTableBody, req.body);
  res.status(201).json(await createOkeyTable(person.id, input.mode, input.visibility));
}));

router.post('/okey/tables/quick-join', route(async (req, res) => {
  const person = await requirePerson(req);
  const input = parse(QuickJoinOkeyTableBody, req.body);
  res.json(await quickJoinOkeyTable(person.id, input.mode));
}));

router.get('/okey/tables/:id', route(async (req, res) => {
  const person = await requirePerson(req);
  res.json(await getOkeyTable(uuid(req.params.id), person.id));
}));

router.post('/okey/tables/:id/join', route(async (req, res) => {
  const person = await requirePerson(req);
  const input = req.body === undefined ? { inviteToken: undefined } : parse(JoinOkeyTableBody, req.body);
  res.json(await joinOkeyTable(uuid(req.params.id), person.id, input.inviteToken));
}));

router.post('/okey/tables/:id/rematch', route(async (req, res) => {
  const person = await requirePerson(req);
  res.json(await requestOkeyRematch(uuid(req.params.id), person.id));
}));

router.post('/okey/tables/:id/rematch-response', route(async (req, res) => {
  const person = await requirePerson(req);
  const input = parse(RespondToOkeyRematchBody, req.body);
  res.json(await respondToOkeyRematch(uuid(req.params.id), person.id, input.decision));
}));

router.post('/okey/tables/:id/draw', route(async (req, res) => {
  const person = await requirePerson(req);
  const input = parse(DrawOkeyTileBody, req.body);
  res.json(await drawOkeyTileForPlayer(uuid(req.params.id), person.id, input.expectedVersion, input.source));
}));

router.post('/okey/tables/:id/discard', route(async (req, res) => {
  const person = await requirePerson(req);
  const input = parse(DiscardOkeyTileBody, req.body);
  res.json(await discardOkeyTileForPlayer(uuid(req.params.id), person.id, input.expectedVersion, input.tileId));
}));

router.post('/okey/tables/:id/leave', route(async (req, res) => {
  const person = await requirePerson(req);
  res.json(await leaveOkeyTable(uuid(req.params.id), person.id));
}));

router.get('/okey/scores', route(async (req, res) => {
  const person = await requirePerson(req);
  res.json(await getOkeyScores(person.id));
}));

export default router;
