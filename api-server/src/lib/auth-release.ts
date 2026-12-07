import { pool } from '@workspace/db';
import { authMailReady, verifyAuthMailSender } from './auth-mail';
import { assertAuthSchemaReady } from './auth-schema';
import { AFILLI_BOT_ID } from './afilli-bot-identity';

export async function assertAuthReleaseReady() {
  if (process.env.NODE_ENV !== 'production') return;
  if (!authMailReady()) throw new Error('Authentication release blocked: configure a verified password-email sender before replacing the existing service');
  await assertAuthSchemaReady();
  await verifyAuthMailSender();
  const state = await pool.query("SELECT 1 FROM afilli_auth_migration WHERE id='legacy' AND complete=true");
  // The system bot deliberately has no login account; real content owners must.
  const users = await pool.query('SELECT 1 FROM community_users WHERE id <> $1 LIMIT 1', [AFILLI_BOT_ID]);
  const unmapped = await pool.query(`SELECT 1 FROM community_users u LEFT JOIN afilli_auth_accounts a ON a.user_id=u.id
    WHERE a.user_id IS NULL AND u.id <> $1 LIMIT 1`, [AFILLI_BOT_ID]);
  if ((users.rowCount && !state.rowCount) || unmapped.rowCount) {
    throw new Error('Authentication release blocked: existing account identities must be safely migrated before cutover');
  }
}
