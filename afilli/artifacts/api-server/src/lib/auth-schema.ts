import { pool } from '@workspace/db';

// Readiness only. Schema changes belong to the reviewed Publish flow, never
// server startup. In particular, do not silently classify verification codes
// as password-reset codes when an older schema is still serving production.
export async function assertAuthSchemaReady(db: Pick<typeof pool, 'query'> = pool) {
  const { rows } = await db.query(`SELECT
    to_regclass('afilli_auth_accounts') IS NOT NULL
    AND to_regclass('afilli_auth_sessions') IS NOT NULL
    AND to_regclass('afilli_auth_codes') IS NOT NULL
    AND to_regclass('afilli_auth_limits') IS NOT NULL
    AND to_regclass('afilli_auth_migration') IS NOT NULL AS tables_ready,
    EXISTS(SELECT 1 FROM information_schema.columns
      WHERE table_schema=current_schema() AND table_name='afilli_auth_codes'
        AND column_name='purpose' AND data_type='text' AND is_nullable='NO') AS purpose_ready`);
  if (rows[0]?.tables_ready !== true || rows[0]?.purpose_ready !== true) {
    throw new Error('Authentication release blocked: authentication tables and the required afilli_auth_codes.purpose text NOT NULL column must be present. Review the schema in the approved Publish flow; startup does not change the database.');
  }
}
