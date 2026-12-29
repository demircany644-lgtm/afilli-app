import { pool } from '@workspace/db';
import { fail, type Transaction } from './community';

export function directContactOpenSql(actorSql: string, peerSql: string) {
  return `NOT EXISTS(SELECT 1 FROM direct_message_blocks AS direct_contact_block
    WHERE (direct_contact_block.blocker_id=${actorSql} AND direct_contact_block.blocked_id=${peerSql})
       OR (direct_contact_block.blocker_id=${peerSql} AND direct_contact_block.blocked_id=${actorSql}))`;
}

export async function assertDirectContactOpen(client: Transaction | typeof pool, actor: string, peer: string) {
  const access = await client.query(`SELECT ${directContactOpenSql('$1', '$2')} AS open`, [actor, peer]);
  if (!access.rows[0]?.open) return fail(403, 'Bu kullanıcıyla etkileşim engellendi.', 'DIRECT_MESSAGE_BLOCKED');
}

export async function assertDirectProfileVisible(client: Transaction | typeof pool, viewerId: string | null, profileId: string) {
  if (!viewerId || viewerId === profileId) return;
  const visible = await client.query(`SELECT ${directContactOpenSql('$1', '$2')} AS open`, [viewerId, profileId]);
  if (!visible.rows[0]?.open) return fail(404, 'Profil bulunamadı.');
}
