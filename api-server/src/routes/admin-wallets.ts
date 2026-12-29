import { Router, type IRouter } from 'express';
import { pool } from '@workspace/db';
import { fail, route } from '../lib/community';
import { adminActor } from '../lib/admin';

const router: IRouter = Router();
const retiredCoinRoute = route(async (req) => {
  await adminActor(req, pool, true);
  return fail(
    410,
    'Yönetici Coin ve cüzdan işlemleri kullanımdan kaldırıldı. Geçmiş kayıtlar ve kazanılmış haklar korunuyor.',
    'COIN_FEATURE_RETIRED',
  );
});

for (const path of [
  '/admin/wallet-coin-requests',
  '/admin/wallets',
  '/admin/coin-premium-purchases',
  '/admin/wallet-transfers',
]) {
  router.use(path, retiredCoinRoute);
}

export default router;
