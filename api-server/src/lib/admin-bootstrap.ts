import { pool } from '@workspace/db';
import { transaction } from './community';
import { getSettings } from './social';
import { PLATFORM_OWNER_IDENTIFIER_HASH } from './platform-owner';

/**
 * Bind the configured owner email to one verified account exactly once. The
 * database mapping is stable even if the deployment setting is later changed.
 */
export async function ensureConfiguredPlatformOwner(userId?: string) {
  const email = process.env.AFILLI_BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
  if (!email) return false;

  return transaction(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext('afilli-admin-governance'))");
    const candidate = (await db.query<{ user_id: string }>(`SELECT user_id FROM afilli_auth_accounts
      WHERE email=$1 AND email_verified=true AND ($2::text IS NULL OR user_id=$2)
      FOR UPDATE`, [email, userId ?? null])).rows[0];
    if (!candidate) return false;

    const current = (await db.query<{ user_id: string }>(
      'SELECT user_id FROM admin_bootstrap_grants WHERE identifier_hash=$1 FOR UPDATE',
      [PLATFORM_OWNER_IDENTIFIER_HASH],
    )).rows[0];
    if (current && current.user_id !== candidate.user_id) return false;
    if (!current) {
      await db.query(`INSERT INTO admin_bootstrap_grants(identifier_hash,user_id,applied_at)
        VALUES($1,$2,now()) ON CONFLICT(identifier_hash) DO NOTHING`,
      [PLATFORM_OWNER_IDENTIFIER_HASH, candidate.user_id]);
      const confirmed = (await db.query<{ user_id: string }>(
        'SELECT user_id FROM admin_bootstrap_grants WHERE identifier_hash=$1 FOR UPDATE',
        [PLATFORM_OWNER_IDENTIFIER_HASH],
      )).rows[0];
      if (confirmed?.user_id !== candidate.user_id) return false;
    }

    const changed = await db.query(`UPDATE afilli_auth_accounts SET role='superadmin',disabled=false
      WHERE user_id=$1 AND email=$2 AND email_verified=true
        AND (role<>'superadmin' OR disabled) RETURNING user_id`, [candidate.user_id, email]);
    if (changed.rowCount) {
      await db.query(`UPDATE afilli_auth_sessions SET revoked_at=now()
        WHERE user_id=$1 AND revoked_at IS NULL`, [candidate.user_id]);
    }
    await db.query(`INSERT INTO admin_audit(actor_id,action,target_type,target_id,reason,changes)
      SELECT $1,'platform_owner.bootstrap','platform_owner',$1,
        'Doğrulanmış platform sahibi sunucu yapılandırmasıyla eşleştirildi.',
        jsonb_build_object('role','superadmin','verifiedEmailRequired',true)
      WHERE NOT EXISTS (
        SELECT 1 FROM admin_audit
        WHERE action='platform_owner.bootstrap' AND target_id=$1
      )`, [candidate.user_id]);
    return true;
  });
}

// A matching email is never sufficient on its own: only an already verified
// identity can receive the one-time, immutable owner mapping.
export async function bootstrapAdministrator() {
  const email = process.env.AFILLI_BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
  if (email) {
    await ensureConfiguredPlatformOwner();
  } else {
    await pool.query('SELECT 1 FROM afilli_auth_accounts LIMIT 1');
  }
  await getSettings();
}
