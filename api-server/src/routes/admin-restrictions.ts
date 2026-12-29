import { Router, type IRouter } from 'express';
import {
  CreateAdminAccountRestrictionBody, CreateAdminAccountRestrictionParams,
  CreateAdminAccountRestrictionResponse, GetAdminAccountRestrictionsParams,
  GetAdminAccountRestrictionsResponse, LiftAdminAccountRestrictionBody,
  LiftAdminAccountRestrictionParams, LiftAdminAccountRestrictionResponse,
  GetAdminDirectMessageBlocksQueryParams, GetAdminDirectMessageBlocksResponse,
  LiftAdminDirectMessageBlockBody, LiftAdminDirectMessageBlockResponse,
} from '@workspace/api-zod';
import { fail, parse, route } from '../lib/community';
import { adminActor, adminWrite, reasonText } from '../lib/admin';
import { createAdminAccountRestriction, getAdminAccountRestrictions, liftAdminAccountRestriction } from '../lib/account-restrictions';
import { getAdminDirectMessageBlocks, liftAdminDirectMessageBlock } from '../lib/admin-direct-message-blocks';
import { personId } from '../lib/social';

const router: IRouter = Router();

router.get('/admin/accounts/:id/restrictions', route(async (req, res) => {
  await adminActor(req);
  const { id } = parse(GetAdminAccountRestrictionsParams, req.params);
  res.json(GetAdminAccountRestrictionsResponse.parse(await getAdminAccountRestrictions(personId(id))));
}));

router.post('/admin/accounts/:id/restrictions', route(async (req, res) => {
  const { id } = parse(CreateAdminAccountRestrictionParams, req.params);
  const input = parse(CreateAdminAccountRestrictionBody, req.body);
  const reason = reasonText(input.reason);
  const result = await adminWrite(req, false, (db, actor) => createAdminAccountRestriction(
    db, actor, personId(id), input.type, reason, input.expiresAt,
  ));
  res.json(CreateAdminAccountRestrictionResponse.parse(result));
}));

router.post('/admin/accounts/:id/restrictions/:type/lift', route(async (req, res) => {
  const { id, type } = parse(LiftAdminAccountRestrictionParams, req.params);
  const { reason: rawReason } = parse(LiftAdminAccountRestrictionBody, req.body);
  const reason = reasonText(rawReason);
  const result = await adminWrite(req, false, (db, actor) => liftAdminAccountRestriction(
    db, actor, personId(id), type, reason,
  ));
  res.json(LiftAdminAccountRestrictionResponse.parse(result));
}));

router.get('/admin/direct-message-blocks', route(async (req, res) => {
  await adminActor(req);
  const query = parse(GetAdminDirectMessageBlocksQueryParams, req.query);
  res.json(GetAdminDirectMessageBlocksResponse.parse(await getAdminDirectMessageBlocks(query)));
}));

router.post('/admin/direct-message-blocks/lift', route(async (req, res) => {
  const input = parse(LiftAdminDirectMessageBlockBody, req.body);
  const reason = reasonText(input.reason);
  const result = await adminWrite(req, false, (db, actor) => liftAdminDirectMessageBlock(
    db, actor, personId(input.blockerId), personId(input.blockedId), reason,
  ));
  res.json(LiftAdminDirectMessageBlockResponse.parse(result));
}));

export default router;
