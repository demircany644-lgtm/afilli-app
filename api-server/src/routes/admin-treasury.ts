import { Router, type IRouter } from 'express';
import { fail, route } from '../lib/community';

const router: IRouter = Router();

router.use('/admin/treasury', route(async () => fail(
  410,
  'Coin rezervi ve yönetici hazine işlemleri kullanımdan kaldırıldı. Geçmiş kayıtlar korunuyor.',
  'COIN_FEATURE_RETIRED',
)));

export default router;
