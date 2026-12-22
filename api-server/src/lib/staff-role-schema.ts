import { pool, type PoolClient } from '@workspace/db';
import { STAFF_ROLE_APPEARANCE, type StaffRole } from './staff-styling';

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

/** Stores global role colors without changing account roles or existing permissions. */
export async function ensureStaffRoleAppearanceSchema(db: typeof pool | PoolClient = pool) {
  await db.query(`CREATE TABLE IF NOT EXISTS community_chat_staff_role_appearances (
    role text PRIMARY KEY CHECK (role IN ('superadmin','management','admin','operator','master','vip')),
    color text NOT NULL CHECK (color ~ '^#[0-9A-Fa-f]{6}$'),
    badge_text_color text NOT NULL CHECK (badge_text_color ~ '^#[0-9A-Fa-f]{6}$'),
    updated_by text REFERENCES community_users(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  for (const [role, appearance] of Object.entries(STAFF_ROLE_APPEARANCE) as [StaffRole, typeof STAFF_ROLE_APPEARANCE[StaffRole]][]) {
    await db.query(`INSERT INTO community_chat_staff_role_appearances(role,color,badge_text_color)
      VALUES($1,$2,$3) ON CONFLICT(role) DO NOTHING`,
    [role, appearance.color, appearance.badgeTextColor]);
  }
}

export type StaffRoleAppearanceSetting = {
  role: StaffRole;
  label: string;
  color: string;
  badgeTextColor: string;
};

export async function getStaffRoleAppearances(db: typeof pool | PoolClient = pool): Promise<StaffRoleAppearanceSetting[]> {
  const rows = await db.query<{ role: StaffRole; color: string; badgeTextColor: string }>(
    `SELECT role,color,badge_text_color AS "badgeTextColor"
     FROM community_chat_staff_role_appearances`,
  );
  const saved = new Map(rows.rows.map((row) => [row.role, row]));
  return (Object.keys(STAFF_ROLE_APPEARANCE) as StaffRole[]).map((role) => {
    const appearance = saved.get(role);
    return {
      role,
      label: STAFF_ROLE_APPEARANCE[role].label,
      color: appearance?.color ?? STAFF_ROLE_APPEARANCE[role].color,
      badgeTextColor: appearance?.badgeTextColor ?? STAFF_ROLE_APPEARANCE[role].badgeTextColor,
    };
  });
}
