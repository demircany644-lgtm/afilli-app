import { Router, type IRouter } from 'express';
import { pool } from '@workspace/db';
import { fail, route } from '../lib/community';
import { adminActor } from '../lib/admin';

const router: IRouter = Router();

router.use('/admin/treasury', route(async (req) => {
  await adminActor(req, pool, true);
  return fail(
    410,
    'Coin rezervi ve yönetici hazine işlemleri kullanımdan kaldırıldı. Geçmiş kayıtlar korunuyor.',
    'COIN_FEATURE_RETIRED',
  );
}));

export default router;
