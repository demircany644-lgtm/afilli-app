import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

// Mutes and bans are separate from account.disablement: a mute only blocks
// communication, while a ban temporarily blocks authenticated app access.
// Historical rows intentionally keep identity snapshots without user FKs.
export const accountRestrictions = pgTable('afilli_account_restrictions', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: text('user_id').notNull(),
  userNickname: text('user_nickname').notNull(),
  restrictionType: text('restriction_type').notNull(),
  actorId: text('actor_id').notNull(),
  actorNickname: text('actor_nickname').notNull(),
  reason: text('reason').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  endedBy: text('ended_by'),
  endedByNickname: text('ended_by_nickname'),
  endReason: text('end_reason'),
}, (t) => [
  index('afilli_account_restrictions_active_lookup').on(t.userId, t.restrictionType, t.expiresAt)
    .where(sql`${t.endedAt} IS NULL`),
  index('afilli_account_restrictions_history').on(t.userId, t.createdAt, t.id),
  check('afilli_account_restrictions_type', sql`${t.restrictionType} IN ('mute','ban')`),
  check('afilli_account_restrictions_reason', sql`length(trim(${t.reason})) BETWEEN 3 AND 300`),
  check('afilli_account_restrictions_expiry', sql`${t.expiresAt} IS NULL OR ${t.expiresAt} > ${t.createdAt}`),
  check('afilli_account_restrictions_end_shape', sql`
    (${t.endedAt} IS NULL AND ${t.endedBy} IS NULL AND ${t.endedByNickname} IS NULL AND ${t.endReason} IS NULL)
    OR (${t.endedAt} IS NOT NULL AND ${t.endReason} IS NOT NULL
      AND length(trim(${t.endReason})) BETWEEN 3 AND 300)
  `),
]);
