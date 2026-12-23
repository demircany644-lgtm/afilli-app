import { Router, type IRouter } from 'express';
import {
  GetAdminQuoteCardAnalyticsQueryParams,
  GetAdminQuoteCardAnalyticsResponse,
} from '@workspace/api-zod';
import { adminActor } from '../lib/admin';
import { getAdminQuoteCardAnalytics } from '../lib/admin-quote-card-analytics';
import { parse, route } from '../lib/community';

const router: IRouter = Router();

router.get('/admin/analytics/quote-card-events', route(async (req, res) => {
  await adminActor(req);
  const rawDays = req.query.days;
  const query = parse(GetAdminQuoteCardAnalyticsQueryParams, {
    ...req.query,
    days: typeof rawDays === 'string' ? Number(rawDays) : rawDays,
  });
  const report = await getAdminQuoteCardAnalytics(query.days);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(GetAdminQuoteCardAnalyticsResponse.parse(report));
}));

export default router;
