import { Router, type IRouter } from 'express';
import {
  ClaimWalletDailyRewardResponse, GetWalletCatalogResponse, GetWalletMeQueryParams, GetWalletMeResponse,
  CreateWalletCoinCreditRequestBody, CreateWalletCoinCreditRequestResponse,
  GetMyWalletCoinCreditRequestsQueryParams, GetMyWalletCoinCreditRequestsResponse,
  GetWalletCoinCreditRequestNotificationsResponse,
  MarkWalletCoinCreditRequestNotificationReadParams,
  GetWalletTransferAllowanceQueryParams, GetWalletTransferAllowanceResponse,
  PurchaseWalletItemBody, PurchaseWalletItemResponse, ResolveWalletTransferRecipientBody,
  ResolveWalletTransferRecipientResponse, CreateWalletTransferBody, CreateWalletTransferResponse,
  GetWalletTransferNotificationsResponse, MarkWalletTransferNotificationReadParams,
} from '@workspace/api-zod';
import { route, requirePerson, parse, uuid } from '../lib/community';
import { claimDailyReward, getWalletMe, purchaseWalletItem, WALLET_CATALOG } from '../lib/wallet';
import {
  getWalletTransferAllowance, markWalletTransferNotificationRead, resolveWalletTransferRecipient,
  transferWallet, walletTransferNotifications,
} from '../lib/wallet-transfers';
import {
  createWalletCoinCreditRequest, getMyWalletCoinCreditRequests,
  getWalletCoinCreditRequestNotifications, markWalletCoinCreditRequestNotificationRead,
} from '../lib/wallet-coin-requests';

const router: IRouter = Router();

router.get('/wallet/catalog', route(async (req, res) => {
  await requirePerson(req);
  res.json(GetWalletCatalogResponse.parse({ items: WALLET_CATALOG }));
}));

router.get('/wallet/me', route(async (req, res) => {
  const actor = await requirePerson(req);
  const { offset } = parse(GetWalletMeQueryParams, req.query);
  res.json(GetWalletMeResponse.parse(await getWalletMe(actor.id, offset)));
}));

router.get('/wallet/coin-credit-requests', route(async (req, res) => {
  const actor = await requirePerson(req);
  const { offset } = parse(GetMyWalletCoinCreditRequestsQueryParams, req.query);
  res.json(GetMyWalletCoinCreditRequestsResponse.parse(await getMyWalletCoinCreditRequests(actor.id, offset)));
}));

router.post('/wallet/coin-credit-requests', route(async (req, res) => {
  const actor = await requirePerson(req);
  const input = parse(CreateWalletCoinCreditRequestBody, req.body);
  const result = CreateWalletCoinCreditRequestResponse.parse(await createWalletCoinCreditRequest(
    actor.id, input.requestedAmount, input.idempotencyKey,
  ));
  res.status(result.replayed ? 200 : 201).json(result);
}));

router.get('/wallet/coin-credit-requests/notifications', route(async (req, res) => {
  const actor = await requirePerson(req);
  res.json(GetWalletCoinCreditRequestNotificationsResponse.parse(
    await getWalletCoinCreditRequestNotifications(actor.id),
  ));
}));

router.patch('/wallet/coin-credit-requests/notifications/:id/read', route(async (req, res) => {
  const actor = await requirePerson(req);
  const { id } = parse(MarkWalletCoinCreditRequestNotificationReadParams, req.params);
  await markWalletCoinCreditRequestNotificationRead(actor.id, uuid(id));
  res.status(204).end();
}));

router.post('/wallet/daily-reward', route(async (req, res) => {
  const actor = await requirePerson(req);
  res.json(ClaimWalletDailyRewardResponse.parse(await claimDailyReward(actor.id)));
}));

router.post('/wallet/purchase', route(async (req, res) => {
  const actor = await requirePerson(req);
  const input = parse(PurchaseWalletItemBody, req.body);
  res.json(PurchaseWalletItemResponse.parse(await purchaseWalletItem(actor.id, input.itemId, input.idempotencyKey)));
}));

router.post('/wallet/transfers/recipient', route(async (req, res) => {
  const actor = await requirePerson(req);
  const input = parse(ResolveWalletTransferRecipientBody, req.body);
  res.json(ResolveWalletTransferRecipientResponse.parse(await resolveWalletTransferRecipient(actor.id, input.username)));
}));

router.get('/wallet/transfers/allowance', route(async (req, res) => {
  const actor = await requirePerson(req);
  const { recipientId } = parse(GetWalletTransferAllowanceQueryParams, req.query);
  res.json(GetWalletTransferAllowanceResponse.parse(await getWalletTransferAllowance(actor.id, recipientId)));
}));

router.post('/wallet/transfers', route(async (req, res) => {
  const actor = await requirePerson(req);
  const input = parse(CreateWalletTransferBody, req.body);
  const result = CreateWalletTransferResponse.parse(await transferWallet(actor.id, input));
  res.status(result.replayed ? 200 : 201).json(result);
}));

router.get('/wallet/transfers/notifications', route(async (req, res) => {
  const actor = await requirePerson(req);
  res.json(GetWalletTransferNotificationsResponse.parse(await walletTransferNotifications(actor.id)));
}));

router.patch('/wallet/transfers/notifications/:id/read', route(async (req, res) => {
  const actor = await requirePerson(req);
  const { id } = parse(MarkWalletTransferNotificationReadParams, req.params);
  await markWalletTransferNotificationRead(actor.id, uuid(id));
  res.status(204).end();
}));

export default router;
