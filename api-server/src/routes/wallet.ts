import { Router, type IRouter } from 'express';
import { fail, route } from '../lib/community';

const router: IRouter = Router();
const retiredCoinRoute = route(async () => fail(
  410,
  'Coin ve cüzdan işlemleri kullanımdan kaldırıldı. Eski bakiyeler, sahiplikler ve işlem geçmişi korunuyor.',
  'COIN_FEATURE_RETIRED',
));

// Keep legacy URLs as explicit compatibility responses. No authentication,
// database read/write, wallet event, or notification runs on these routes.
router.use('/wallet', retiredCoinRoute);

export default router;
