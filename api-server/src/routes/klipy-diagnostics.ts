import { Router, type IRouter } from 'express';
import { pool } from '@workspace/db';
import { ReportKlipyDiagnosticBody, ReportKlipyDiagnosticResponse } from '@workspace/api-zod';
import { route, parse, fail, requirePerson } from '../lib/community';
import { adminActor, adminPage } from '../lib/admin';
import { listAdminKlipyDiagnostics } from '../lib/klipy-diagnostics';

const router: IRouter = Router();
const reportWindows = new Map<string, { startedAt: number; count: number }>();
const REPORT_LIMIT = 12;
const REPORT_WINDOW_MS = 60 * 60 * 1000;

function canReport(userId: string) {
  const now = Date.now();
  if (reportWindows.size > 5000) {
    for (const [id, window] of reportWindows) if (now - window.startedAt >= REPORT_WINDOW_MS) reportWindows.delete(id);
  }
  const current = reportWindows.get(userId);
  if (!current || now - current.startedAt >= REPORT_WINDOW_MS) {
    reportWindows.set(userId, { startedAt: now, count: 1 });
    return true;
  }
  if (current.count >= REPORT_LIMIT) return false;
  current.count++;
  return true;
}

router.post('/klipy-diagnostics', route(async (req, res) => {
  const input = parse(ReportKlipyDiagnosticBody, req.body);
  const actor = await requirePerson(req);
  if (!canReport(actor.id)) return fail(429, 'Tanılama kayıt sınırına ulaşıldı.');
  await pool.query(`INSERT INTO klipy_client_diagnostics
    (operation,error_code,status_code,app_version,platform) VALUES($1,$2,$3,$4,$5)`,
  [input.operation, input.errorCode, input.statusCode ?? null, input.appVersion, input.platform]);
  res.status(201).json(ReportKlipyDiagnosticResponse.parse({ accepted: true }));
}));

router.get('/admin/klipy-diagnostics', route(async (req, res) => {
  await adminActor(req);
  const { offset } = adminPage(req.query);
  res.json(await listAdminKlipyDiagnostics(offset));
}));

export default router;
