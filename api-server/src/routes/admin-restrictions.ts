import { Router, type IRouter } from 'express';
import {
  CreateAdminAccountRestrictionBody, CreateAdminAccountRestrictionParams,
  CreateAdminAccountRestrictionResponse, GetAdminAccountRestrictionsParams,
  GetAdminAccountRestrictionsResponse, LiftAdminAccountRestrictionBody,
  LiftAdminAccountRestrictionParams, LiftAdminAccountRestrictionResponse,
} from '@workspace/api-zod';
import { fail, parse, route } from '../lib/community';
import { adminActor, adminWrite, reasonText } from '../lib/admin';
import { createAdminAccountRestriction, getAdminAccountRestrictions, liftAdminAccountRestriction } from '../lib/account-restrictions';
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

export default router;
