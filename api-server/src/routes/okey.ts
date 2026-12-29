import { Router, type IRouter } from 'express';
import { z } from 'zod/v4';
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
  getOkeyAccess,
  getOkeyAdminOverview,
  getOkeyLeagueRanking,
  grantOkeyVip,
  kickOkeyTablePlayer,
  updateOkeyLeagueThresholds,
} from '../lib/okey-admin-service';
import {
  createOkeyTable,
  autoPlayTimedOkeyTurn,
  discardOkeyTileForPlayer,
  drawOkeyTileForPlayer,
  getOkeyScores,
  getOkeyOnlinePlayers,
  getOkeyTable,
  getOkeyTables,
  joinOkeyTable,
  leaveOkeyTable,
  quickJoinOkeyTable,
  requestOkeyRematch,
  respondToOkeyRematch,
} from '../lib/okey-service';

const router: IRouter = Router();
const LeagueThresholdsBody = z.object({
  noviceMax: z.number().int().min(0).max(2_000_000_000),
  rookieMax: z.number().int().min(1).max(2_000_000_000),
  masterMax: z.number().int().min(2).max(2_000_000_000),
});
const OkeyVipBody = z.object({
  userId: z.string().min(1).max(160),
  days: z.number().int().min(1).max(3650).nullable(),
});
const OkeyKickBody = z.object({ userId: z.string().min(1).max(160) });

router.get('/okey/access', route(async (req, res) => {
  const person = await requirePerson(req);
  res.json(await getOkeyAccess(person.id));
}));

router.get('/okey/leagues/:leagueId/rankings', route(async (req, res) => {
  const person = await requirePerson(req);
  const leagueId = parse(z.enum(['acemiler', 'caylaklar', 'ustalar', 'profesyoneller']), req.params.leagueId);
  res.json(await getOkeyLeagueRanking(person.id, leagueId));
}));

router.get('/okey/admin', route(async (req, res) => {
  const person = await requirePerson(req);
  res.json(await getOkeyAdminOverview(person.id));
}));

router.patch('/okey/admin/leagues', route(async (req, res) => {
  const person = await requirePerson(req);
  const input = parse(LeagueThresholdsBody, req.body);
  res.json(await updateOkeyLeagueThresholds(
    person.id,
    input.noviceMax,
    input.rookieMax,
    input.masterMax,
  ));
}));

router.post('/okey/admin/vip', route(async (req, res) => {
  const person = await requirePerson(req);
  const input = parse(OkeyVipBody, req.body);
  res.json(await grantOkeyVip(person.id, input.userId, input.days));
}));

router.get('/okey/tables', route(async (_req, res) => {
  await requirePerson(_req);
  res.json(await getOkeyTables());
}));

router.get('/okey/online-players', route(async (req, res) => {
  await requirePerson(req);
  res.json(await getOkeyOnlinePlayers());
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

router.post('/okey/tables/:id/kick', route(async (req, res) => {
  const person = await requirePerson(req);
  const input = parse(OkeyKickBody, req.body);
  res.json(await kickOkeyTablePlayer(person.id, uuid(req.params.id), input.userId));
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

router.post('/okey/tables/:id/auto-play', route(async (req, res) => {
  const person = await requirePerson(req);
  res.json(await autoPlayTimedOkeyTurn(uuid(req.params.id), person.id));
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
