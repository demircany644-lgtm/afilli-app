import { Router, type IRouter } from 'express';
import {
  AdjustAdminWalletBody, AdjustAdminWalletResponse, GetAdminWalletLedgerQueryParams,
  GetAdminWalletLedgerResponse, GetAdminWalletsQueryParams, GetAdminWalletsResponse,
  GetAdminCoinPremiumPassesQueryParams, GetAdminCoinPremiumPassesResponse,
  GetAdminWalletTransfersQueryParams, GetAdminWalletTransfersResponse,
  CorrectAdminWalletTransferBody, CorrectAdminWalletTransferResponse,
  GetAdminWalletCoinCreditRequestsQueryParams, GetAdminWalletCoinCreditRequestsResponse,
  ApproveAdminWalletCoinCreditRequestParams, ApproveAdminWalletCoinCreditRequestResponse,
  RejectAdminWalletCoinCreditRequestBody, RejectAdminWalletCoinCreditRequestParams,
  RejectAdminWalletCoinCreditRequestResponse,
} from '@workspace/api-zod';
import { fail, route, parse, uuid } from '../lib/community';
import { adminActor, adminPage, adminWrite, audit, reasonText } from '../lib/admin';
import { personId } from '../lib/social';
import { adjustWallet, adminWalletList, getWalletLedger } from '../lib/wallet';
import { adminCoinPremiumPassList } from '../lib/coin-premium';
import { adminWalletTransferList, correctWalletTransferInTransaction } from '../lib/wallet-transfers';
import { decideWalletCoinCreditRequest, getAdminWalletCoinCreditRequests } from '../lib/wallet-coin-requests';

const router: IRouter = Router();

router.get('/admin/wallet-coin-requests', route(async (req, res) => {
  await adminActor(req);
  const { status, offset } = parse(GetAdminWalletCoinCreditRequestsQueryParams, req.query);
  res.json(GetAdminWalletCoinCreditRequestsResponse.parse(await getAdminWalletCoinCreditRequests(status, offset)));
}));

router.post('/admin/wallet-coin-requests/:requestId/approve', route(async (req, res) => {
  const { requestId } = parse(ApproveAdminWalletCoinCreditRequestParams, req.params);
  const result = await adminWrite(req, false, (db, actor) =>
    decideWalletCoinCreditRequest(db, actor.id, uuid(requestId), 'approved'));
  res.json(ApproveAdminWalletCoinCreditRequestResponse.parse(result));
}));

router.post('/admin/wallet-coin-requests/:requestId/reject', route(async (req, res) => {
  const { requestId } = parse(RejectAdminWalletCoinCreditRequestParams, req.params);
  const input = parse(RejectAdminWalletCoinCreditRequestBody, req.body ?? {});
  const result = await adminWrite(req, false, (db, actor) =>
    decideWalletCoinCreditRequest(db, actor.id, uuid(requestId), 'rejected', input.reason));
  res.json(RejectAdminWalletCoinCreditRequestResponse.parse(result));
}));

router.get('/admin/wallets', route(async (req, res) => {
  await adminActor(req);
  const params = parse(GetAdminWalletsQueryParams, req.query);
  const { offset, search } = adminPage({ offset: params.offset, q: params.q });
  res.json(GetAdminWalletsResponse.parse(await adminWalletList(offset, search)));
}));

router.get('/admin/coin-premium-purchases', route(async (req, res) => {
  await adminActor(req);
  const { offset } = parse(GetAdminCoinPremiumPassesQueryParams, req.query);
  res.json(GetAdminCoinPremiumPassesResponse.parse(await adminCoinPremiumPassList(offset)));
}));

router.get('/admin/wallet-transfers', route(async (req, res) => {
  await adminActor(req);
  const { offset } = parse(GetAdminWalletTransfersQueryParams, req.query);
  res.json(GetAdminWalletTransfersResponse.parse(await adminWalletTransferList(offset)));
}));

router.post('/admin/wallet-transfers/:transferId/correct', route(async (req, res) => {
  const transferId = uuid(req.params.transferId);
  const input = parse(CorrectAdminWalletTransferBody, req.body);
  const reason = reasonText(input.reason);
  const result = await adminWrite(req, false, async (db, actor) => {
    const correction = await correctWalletTransferInTransaction(transferId, actor.id, reason, db);
    if (!correction.replayed) {
      await audit(db, actor.id, 'wallet.transfer.correct', 'wallet_transfer', transferId, reason, {
        correctionId: correction.correctionId,
        amount: correction.amount,
        senderBalance: correction.senderBalance,
        recipientBalance: correction.recipientBalance,
      });
    }
    return correction;
  });
  res.json(CorrectAdminWalletTransferResponse.parse(result));
}));

router.get('/admin/wallets/:userId/ledger', route(async (req, res) => {
  await adminActor(req);
  const userId = personId(req.params.userId);
  const { offset } = parse(GetAdminWalletLedgerQueryParams, req.query);
  res.json(GetAdminWalletLedgerResponse.parse(await getWalletLedger(userId, offset)));
}));

router.post('/admin/wallets/:userId/adjust', route(async (req, res) => {
  const userId = personId(req.params.userId);
  const input = parse(AdjustAdminWalletBody, req.body);
  if (input.amount === 0) return fail(400, 'Düzeltme tutarı sıfır olamaz.');
  const reason = reasonText(input.reason);
  const result = await adminWrite(req, false, async (db, actor) => {
    const adjustment = await adjustWallet(db, userId, actor.id, input.amount, reason, input.idempotencyKey);
    if (!adjustment.replayed) {
      await audit(db, actor.id, input.amount > 0 ? 'wallet.credit' : 'wallet.debit', 'wallet', userId, reason, {
        amount: input.amount, balance: adjustment.balance, ledgerId: adjustment.ledgerId,
      });
    }
    return adjustment;
  });
  res.json(AdjustAdminWalletResponse.parse(result));
}));

export default router;
