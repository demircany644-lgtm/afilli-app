import { pool, type PoolClient } from '@workspace/db';

/** Expands the legacy role constraint to the exact roles already supported by the application. */
export async function ensureStaffRoleSchema(db: typeof pool | PoolClient = pool) {
  await db.query(`DO $staff_role_schema$
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtext('afilli_auth_accounts_supported_role_schema'));
      ALTER TABLE afilli_auth_accounts
        DROP CONSTRAINT IF EXISTS afilli_auth_accounts_supported_role_v2,
        DROP CONSTRAINT IF EXISTS afilli_auth_accounts_supported_role_v3;
      ALTER TABLE afilli_auth_accounts
        ADD CONSTRAINT afilli_auth_accounts_supported_role_v3
        CHECK (role IN ('user','vip','master','operator','admin','management','superadmin'));
    END
  $staff_role_schema$`);
}
