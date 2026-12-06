import { sql } from 'drizzle-orm';
import {
  check, date, foreignKey, index, integer, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';
import { communityUsers } from './community';

export const afilliWallets = pgTable('afilli_wallets', {
  userId: text('user_id').primaryKey().references(() => communityUsers.id, { onDelete: 'cascade' }),
  balance: integer('balance').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [check('afilli_wallet_nonnegative_balance', sql`${t.balance} >= 0`)]);

export const afilliWalletLedger = pgTable('afilli_wallet_ledger', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  entryType: text('entry_type').notNull(),
  delta: integer('delta').notNull(),
  balanceAfter: integer('balance_after').notNull(),
  itemId: text('item_id'),
  localDay: date('local_day'),
  idempotencyKey: text('idempotency_key').notNull(),
  description: text('description').notNull(),
  reason: text('reason'),
  actorId: text('actor_id').references(() => communityUsers.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('afilli_wallet_ledger_owner_key').on(t.userId, t.idempotencyKey),
  uniqueIndex('afilli_wallet_daily_reward_once').on(t.userId, t.localDay)
    .where(sql`${t.entryType} = 'daily_reward'`),
  index('afilli_wallet_ledger_owner_created').on(t.userId, t.createdAt, t.id),
  check('afilli_wallet_ledger_valid_type', sql`${t.entryType} IN ('daily_reward','purchase','coin_premium_purchase','wallet_transfer_out','wallet_transfer_in','wallet_transfer_correction_in','wallet_transfer_correction_out','admin_credit','admin_debit','refund')`),
  check('afilli_wallet_ledger_nonzero_delta', sql`${t.delta} <> 0 AND ${t.balanceAfter} >= 0`),
  check('afilli_wallet_daily_reward_shape', sql`(${t.entryType} = 'daily_reward' AND ${t.localDay} IS NOT NULL AND ${t.delta} = 1) OR (${t.entryType} <> 'daily_reward' AND ${t.localDay} IS NULL)`),
  check('afilli_wallet_idempotency_key_size', sql`length(${t.idempotencyKey}) BETWEEN 1 AND 120`),
]);

export const afilliWalletOwnedItems = pgTable('afilli_wallet_owned_items', {
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  itemId: text('item_id').notNull(),
  sourceLedgerId: uuid('source_ledger_id').notNull().references(() => afilliWalletLedger.id, { onDelete: 'cascade' }),
  grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.userId, t.itemId] }),
  index('afilli_wallet_owned_items_item').on(t.itemId),
]);

export const afilliWalletTransfers = pgTable('afilli_wallet_transfers', {
  id: uuid('id').defaultRandom().primaryKey(),
  senderId: text('sender_id').notNull(),
  recipientId: text('recipient_id').notNull(),
  amount: integer('amount').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  senderLedgerId: uuid('sender_ledger_id').notNull(),
  recipientLedgerId: uuid('recipient_ledger_id').notNull(),
  outcome: text('outcome').notNull().default('completed'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({ name: 'afilli_wallet_transfers_sender_id_fkey', columns: [t.senderId], foreignColumns: [communityUsers.id] })
    .onDelete('cascade'),
  foreignKey({ name: 'afilli_wallet_transfers_recipient_id_fkey', columns: [t.recipientId], foreignColumns: [communityUsers.id] })
    .onDelete('cascade'),
  foreignKey({ name: 'afilli_wallet_transfers_sender_ledger_id_fkey', columns: [t.senderLedgerId], foreignColumns: [afilliWalletLedger.id] })
    .onDelete('cascade'),
  foreignKey({ name: 'afilli_wallet_transfers_recipient_ledger_id_fkey', columns: [t.recipientLedgerId], foreignColumns: [afilliWalletLedger.id] })
    .onDelete('cascade'),
  unique('afilli_wallet_transfer_sender_key').on(t.senderId, t.idempotencyKey),
  unique('afilli_wallet_transfers_sender_ledger_id_key').on(t.senderLedgerId),
  unique('afilli_wallet_transfers_recipient_ledger_id_key').on(t.recipientLedgerId),
  index('afilli_wallet_transfer_sender_order').on(t.senderId, t.createdAt, t.id),
  index('afilli_wallet_transfer_recipient_order').on(t.recipientId, t.createdAt, t.id),
  index('afilli_wallet_transfer_admin_order').on(t.createdAt, t.id),
  check('afilli_wallet_transfers_amount_check', sql`${t.amount} > 0`),
  check('afilli_wallet_transfer_parties', sql`${t.senderId} <> ${t.recipientId}`),
  check('afilli_wallet_transfers_idempotency_key_check', sql`length(${t.idempotencyKey}) BETWEEN 1 AND 120`),
  check('afilli_wallet_transfers_outcome_check', sql`${t.outcome} = 'completed'`),
]);

export const afilliCoinCreditRequests = pgTable('afilli_coin_credit_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id').notNull(),
  emailSnapshot: text('email_snapshot').notNull(),
  requestedAmount: integer('requested_amount').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  status: text('status').notNull().default('pending'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  decidedBy: text('decided_by'),
  decisionReason: text('decision_reason'),
  ledgerId: uuid('ledger_id'),
}, (t) => [
  foreignKey({ name: 'afilli_coin_credit_requests_user_id_fkey', columns: [t.userId], foreignColumns: [communityUsers.id] })
    .onDelete('cascade'),
  foreignKey({ name: 'afilli_coin_credit_requests_ledger_id_fkey', columns: [t.ledgerId], foreignColumns: [afilliWalletLedger.id] })
    .onDelete('cascade'),
  unique('afilli_coin_credit_requests_owner_key').on(t.userId, t.idempotencyKey),
  unique('afilli_coin_credit_requests_ledger_key').on(t.ledgerId),
  uniqueIndex('afilli_coin_credit_requests_pending_owner').on(t.userId)
    .where(sql`${t.status} = 'pending'`),
  index('afilli_coin_credit_requests_admin_order').on(t.status, t.createdAt, t.id),
  index('afilli_coin_credit_requests_user_order').on(t.userId, t.createdAt, t.id),
  check('afilli_coin_credit_requests_amount', sql`${t.requestedAmount} BETWEEN 1 AND 100000`),
  check('afilli_coin_credit_requests_status', sql`${t.status} IN ('pending','approved','rejected')`),
  check('afilli_coin_credit_requests_state', sql`(
    (${t.status} = 'pending' AND ${t.decidedAt} IS NULL AND ${t.decidedBy} IS NULL AND ${t.ledgerId} IS NULL)
    OR (${t.status} = 'approved' AND ${t.decidedAt} IS NOT NULL AND ${t.decidedBy} IS NOT NULL AND ${t.ledgerId} IS NOT NULL)
    OR (${t.status} = 'rejected' AND ${t.decidedAt} IS NOT NULL AND ${t.decidedBy} IS NOT NULL AND ${t.ledgerId} IS NULL)
  )`),
  check('afilli_coin_credit_requests_email', sql`length(trim(${t.emailSnapshot})) BETWEEN 3 AND 254`),
  check('afilli_coin_credit_requests_key_size', sql`length(${t.idempotencyKey}) BETWEEN 1 AND 120`),
  check('afilli_coin_credit_requests_reason', sql`${t.decisionReason} IS NULL OR length(trim(${t.decisionReason})) BETWEEN 3 AND 300`),
]);

export const afilliWalletTransferCorrections = pgTable('afilli_wallet_transfer_corrections', {
  id: uuid('id').primaryKey().defaultRandom(),
  transferId: uuid('transfer_id').notNull().references(() => afilliWalletTransfers.id, { onDelete: 'cascade' }),
  adminId: text('admin_id').references(() => communityUsers.id, { onDelete: 'set null' }),
  reason: text('reason').notNull(),
  senderLedgerId: uuid('sender_ledger_id').notNull().unique()
    .references(() => afilliWalletLedger.id, { onDelete: 'cascade' }),
  recipientLedgerId: uuid('recipient_ledger_id').notNull().unique()
    .references(() => afilliWalletLedger.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('afilli_wallet_transfer_correction_transfer').on(t.transferId),
  check('afilli_wallet_transfer_correction_reason', sql`length(trim(${t.reason})) BETWEEN 3 AND 300`),
]);
