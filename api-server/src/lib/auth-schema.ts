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
        AND column_name='purpose' AND data_type='text' AND is_nullable='NO') AS purpose_ready,
    EXISTS(SELECT 1 FROM information_schema.columns
      WHERE table_schema=current_schema() AND table_name='afilli_auth_codes'
        AND column_name='source_session_hash' AND data_type='text' AND is_nullable='YES') AS source_binding_ready,
    EXISTS(SELECT 1 FROM information_schema.columns
      WHERE table_schema=current_schema() AND table_name='afilli_auth_sessions'
        AND column_name='parent_session_hash' AND data_type='text' AND is_nullable='YES') AS parent_binding_ready`);
  if (rows[0]?.tables_ready !== true || rows[0]?.purpose_ready !== true
    || rows[0]?.source_binding_ready !== true || rows[0]?.parent_binding_ready !== true) {
    throw new Error('Authentication release blocked: authentication tables, afilli_auth_codes.purpose, source_session_hash, and afilli_auth_sessions.parent_session_hash must be present. Review the schema in the approved Publish flow; startup does not change the database.');
  }
}

/** Email changes fail closed until the feature's additive schema reaches this database. */
export async function emailChangeSchemaReady(db: Pick<typeof pool, 'query'> = pool): Promise<boolean> {
  const { rows } = await db.query(`SELECT
    EXISTS(SELECT 1 FROM information_schema.columns
      WHERE table_schema=current_schema() AND table_name='afilli_auth_codes'
        AND column_name='target_email' AND data_type='text' AND is_nullable='YES')
    AND EXISTS(SELECT 1 FROM information_schema.table_constraints tc
      JOIN information_schema.check_constraints cc
        ON cc.constraint_schema=tc.constraint_schema AND cc.constraint_name=tc.constraint_name
      WHERE tc.table_schema=current_schema() AND tc.table_name='afilli_auth_codes'
        AND tc.constraint_name='afilli_auth_codes_purpose_check_v3'
        AND cc.check_clause LIKE '%email_change%')
    AND EXISTS(SELECT 1 FROM information_schema.table_constraints tc
      JOIN information_schema.check_constraints cc
        ON cc.constraint_schema=tc.constraint_schema AND cc.constraint_name=tc.constraint_name
      WHERE tc.table_schema=current_schema() AND tc.table_name='afilli_auth_codes'
        AND tc.constraint_name='afilli_auth_codes_target_email_check'
        AND cc.check_clause LIKE '%target_email%' AND cc.check_clause LIKE '%email_change%')
    AND NOT EXISTS(SELECT 1 FROM information_schema.table_constraints
      WHERE table_schema=current_schema() AND table_name='afilli_auth_codes'
        AND constraint_name='afilli_auth_codes_purpose_check_v2' AND constraint_type='CHECK')
      AS ready`);
  return rows[0]?.ready === true;
}
