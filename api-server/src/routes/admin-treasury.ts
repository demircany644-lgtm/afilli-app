import { Router, type IRouter } from 'express';
import {
  AdjustAdminTreasuryBody, AdjustAdminTreasuryResponse,
  GetAdminTreasuryQueryParams, GetAdminTreasuryResponse,
  SearchAdminTreasuryRecipientsQueryParams, SearchAdminTreasuryRecipientsResponse,
  TransferAdminTreasuryBody, TransferAdminTreasuryResponse,
} from '@workspace/api-zod';
import { fail, route, parse } from '../lib/community';
import { adminActor, adminWrite, reasonText } from '../lib/admin';
import { getAdminTreasury, searchAdminTreasuryRecipients, adjustRootTreasury, transferRootTreasury } from '../lib/root-treasury';

const router: IRouter = Router();

async function actorNickname(db: Parameters<Parameters<typeof adminWrite>[2]>[0], id: string) {
  const row = (await db.query<{ nickname: string }>('SELECT nickname FROM community_users WHERE id=$1', [id])).rows[0];
  return row?.nickname ?? fail(401, 'Yönetici hesabı bulunamadı.');
}

router.get('/admin/treasury', route(async (req, res) => {
  await adminActor(req, undefined, true);
  const { offset } = parse(GetAdminTreasuryQueryParams, req.query);
  res.json(GetAdminTreasuryResponse.parse(await getAdminTreasury(offset)));
}));

router.get('/admin/treasury/recipients', route(async (req, res) => {
  await adminActor(req, undefined, true);
  const params = parse(SearchAdminTreasuryRecipientsQueryParams, req.query);
  res.json(SearchAdminTreasuryRecipientsResponse.parse(
    await searchAdminTreasuryRecipients(params.offset, params.q),
  ));
}));

router.post('/admin/treasury/adjust', route(async (req, res) => {
  const input = parse(AdjustAdminTreasuryBody, req.body);
  if (input.amount === 0) return fail(400, 'Hazine tutarı sıfır olamaz.');
  const reason = reasonText(input.reason);
  const result = await adminWrite(req, true, async (db, actor) => adjustRootTreasury(
    db, { id: actor.id, nickname: await actorNickname(db, actor.id) },
    input.amount, reason, input.idempotencyKey,
  ));
  res.json(AdjustAdminTreasuryResponse.parse(result));
}));

router.post('/admin/treasury/transfers', route(async (req, res) => {
  const input = parse(TransferAdminTreasuryBody, req.body);
  const reason = reasonText(input.reason);
  const result = await adminWrite(req, true, async (db, actor) => transferRootTreasury(
    db, { id: actor.id, nickname: await actorNickname(db, actor.id) },
    input.recipientId, input.amount, reason, input.idempotencyKey,
  ));
  res.json(TransferAdminTreasuryResponse.parse(result));
}));

export default router;
