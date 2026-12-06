import { sql } from 'drizzle-orm';
import {
  boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';

// This reserve is a separate singleton balance. It is not a user wallet and
// is only reachable through routes that re-check the superadmin role.
export const rootTreasury = pgTable('afilli_root_treasury', {
  singleton: boolean('singleton').notNull().default(true).primaryKey(),
  balance: integer('balance').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('afilli_root_treasury_singleton_true', sql`${t.singleton}`),
  check('afilli_root_treasury_nonnegative_balance', sql`${t.balance} >= 0`),
]);

// This table is append-only through the application: there are no update or
// delete routes. Names are snapshotted so history remains understandable if a
// user's profile is later renamed or deleted.
export const rootTreasuryLedger = pgTable('afilli_root_treasury_ledger', {
  id: uuid('id').defaultRandom().primaryKey(),
  entryType: text('entry_type').notNull(),
  delta: integer('delta').notNull(),
  balanceAfter: integer('balance_after').notNull(),
  recipientBalanceAfter: integer('recipient_balance_after'),
  idempotencyKey: uuid('idempotency_key').notNull(),
  actorId: text('actor_id').notNull(),
  actorNickname: text('actor_nickname').notNull(),
  recipientId: text('recipient_id'),
  recipientNickname: text('recipient_nickname'),
  reason: text('reason').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('afilli_root_treasury_ledger_idempotency').on(t.idempotencyKey),
  index('afilli_root_treasury_ledger_order').on(t.createdAt, t.id),
  check('afilli_root_treasury_ledger_type',
    sql`${t.entryType} IN ('reserve_credit','reserve_debit','transfer')`),
  check('afilli_root_treasury_ledger_balance',
    sql`${t.delta} <> 0 AND ${t.balanceAfter} >= 0 AND (${t.recipientBalanceAfter} IS NULL OR ${t.recipientBalanceAfter} >= 0)`),
  check('afilli_root_treasury_ledger_reason',
    sql`length(trim(${t.reason})) BETWEEN 3 AND 300`),
  check('afilli_root_treasury_ledger_shape', sql`
    (${t.entryType} = 'reserve_credit' AND ${t.delta} > 0
      AND ${t.recipientId} IS NULL AND ${t.recipientNickname} IS NULL AND ${t.recipientBalanceAfter} IS NULL)
    OR (${t.entryType} = 'reserve_debit' AND ${t.delta} < 0
      AND ${t.recipientId} IS NULL AND ${t.recipientNickname} IS NULL AND ${t.recipientBalanceAfter} IS NULL)
    OR (${t.entryType} = 'transfer' AND ${t.delta} < 0
      AND ${t.recipientId} IS NOT NULL AND ${t.recipientNickname} IS NOT NULL AND ${t.recipientBalanceAfter} IS NOT NULL)
  `),
]);
