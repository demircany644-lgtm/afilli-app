import { pool } from '@workspace/db';
import type { AdminKlipyDiagnostic } from '@workspace/api-zod';
import { GetAdminKlipyDiagnosticsResponse as AdminDiagnosticsSchema } from '@workspace/api-zod';

export async function assertKlipyDiagnosticsSchema() {
  await pool.query(`CREATE TABLE IF NOT EXISTS klipy_client_diagnostics (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    operation text NOT NULL CHECK (operation IN ('trending','search','media','share')),
    error_code text NOT NULL CHECK (error_code IN ('APP_KEY_MISSING','NETWORK','HTTP_ERROR','INVALID_RESPONSE','INVALID_RESULT','SHARE_FAILED','MEDIA_LOAD_FAILED')),
    status_code integer CHECK (status_code IS NULL OR status_code BETWEEN 100 AND 599),
    app_version text NOT NULL CHECK (length(app_version) BETWEEN 1 AND 32),
    platform text NOT NULL CHECK (platform IN ('android','ios','web','other')),
    created_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS klipy_client_diagnostics_created
    ON klipy_client_diagnostics(created_at DESC, id DESC)`);
}

export async function listAdminKlipyDiagnostics(offset: number) {
  const [rows, total] = await Promise.all([
    pool.query<AdminKlipyDiagnostic & { createdAt: Date }>(`SELECT id,operation,
      error_code AS "errorCode",status_code AS "statusCode",app_version AS "appVersion",
      platform,created_at AS "createdAt" FROM klipy_client_diagnostics
      ORDER BY created_at DESC,id DESC LIMIT 50 OFFSET $1`, [offset]),
    pool.query<{ total: number }>('SELECT count(*)::int AS total FROM klipy_client_diagnostics'),
  ]);
  return AdminDiagnosticsSchema.parse({
    items: rows.rows.map((row) => ({ ...row, createdAt: new Date(row.createdAt).toISOString() })),
    total: total.rows[0]?.total ?? 0,
    nextOffset: offset + 50 < (total.rows[0]?.total ?? 0) ? offset + 50 : null,
  });
}
