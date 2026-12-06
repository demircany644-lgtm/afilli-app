import type { Transaction } from './community';

export type PublicAdminPublication = 'bulletin' | 'video' | 'book';

const PUBLICATION_COLUMNS: Record<PublicAdminPublication, string> = {
  bulletin: 'bulletin_id',
  video: 'video_id',
  book: 'book_id',
};

const PUBLICATION_BODIES: Record<PublicAdminPublication, string> = {
  bulletin: 'En üst yönetici yeni bir bülten paylaştı.',
  video: 'En üst yönetici yeni bir video paylaştı.',
  book: 'En üst yönetici yeni bir kitap yayımladı.',
};

/**
 * Fan out a single idempotent inbox event when an active Superadmin publishes
 * new public content. The role check and fan-out share the caller's transaction.
 */
export async function notifyAdminPublication(
  db: Transaction,
  actorId: string,
  publication: PublicAdminPublication,
  publicationId: string,
) {
  const role = await db.query<{ user_id: string }>(
    `SELECT user_id FROM afilli_auth_accounts
      WHERE user_id=$1 AND role='superadmin' AND NOT disabled
      FOR SHARE`,
    [actorId],
  );
  if (!role.rowCount) return 0;

  const eventKey = `admin-publication:${publication}:${publicationId}`;
  const column = PUBLICATION_COLUMNS[publication];
  const result = await db.query(
    `INSERT INTO social_notifications
      (recipient_id,actor_id,kind,event_key,notification_body,${column})
     SELECT recipient.id,$1,'admin_publication',$2,$3,$4
     FROM community_users recipient
     WHERE recipient.id<>$1
       AND NOT EXISTS (
         SELECT 1 FROM afilli_auth_accounts disabled_account
         WHERE disabled_account.user_id=recipient.id AND disabled_account.disabled
       )
     ON CONFLICT(recipient_id,event_key) DO NOTHING`,
    [actorId, eventKey, PUBLICATION_BODIES[publication], publicationId],
  );
  return result.rowCount ?? 0;
}
