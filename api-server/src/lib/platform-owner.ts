import { createHash } from 'node:crypto';
import { pool, type PoolClient } from '@workspace/db';

export const PLATFORM_OWNER_IDENTIFIER_HASH =
  createHash('sha256').update('afilli-platform-owner-v1').digest('hex');

type Db = PoolClient | typeof pool;

export async function getPlatformOwnerId(db: Db = pool): Promise<string | null> {
  const row = (await db.query<{ user_id: string }>(
    'SELECT user_id FROM admin_bootstrap_grants WHERE identifier_hash=$1',
    [PLATFORM_OWNER_IDENTIFIER_HASH],
  )).rows[0];
  return row?.user_id ?? null;
}

export async function isPlatformOwner(db: Db, userId: string): Promise<boolean> {
  return (await getPlatformOwnerId(db)) === userId;
}
