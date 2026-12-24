import { sql } from 'drizzle-orm';
import {
  boolean, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';
import { communityUsers } from './community';
import { authoredBooks } from './community';

export const communityChatMembershipSettings = pgTable('community_chat_membership_settings', {
  id: boolean('id').primaryKey().notNull().default(true),
  bankName: text('bank_name').notNull().default(''),
  iban: text('iban').notNull().default(''),
  payeeName: text('payee_name').notNull().default(''),
  paymentDescription: text('payment_description').notNull().default(''),
  profilePremiumPriceTry: integer('profile_premium_price_try').notNull().default(0),
  writerBadgePriceTry: integer('writer_badge_price_try').notNull().default(0),
  masterWriterBadgePriceTry: integer('master_writer_badge_price_try').notNull().default(0),
  roomFeeTry: integer('room_fee_try').notNull().default(100),
  roomDurationDays: integer('room_duration_days').notNull().default(30),
  features: jsonb('features').notNull().default({}),
  updatedBy: text('updated_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('community_chat_membership_settings_singleton', sql`${t.id} = true`),
  foreignKey({
    name: 'community_chat_membership_settings_updated_by_community_users_i',
    columns: [t.updatedBy],
    foreignColumns: [communityUsers.id],
  }).onDelete('set null'),
  check('community_chat_profile_product_prices', sql`${t.profilePremiumPriceTry} >= 0 AND ${t.profilePremiumPriceTry} <= 1000000 AND (${t.writerBadgePriceTry} >= 0 AND ${t.writerBadgePriceTry} <= 1000000) AND (${t.masterWriterBadgePriceTry} >= 0 AND ${t.masterWriterBadgePriceTry} <= 1000000)`),
  check('community_chat_membership_settings_room_fee', sql`${t.roomFeeTry} BETWEEN 1 AND 1000000`),
  check('community_chat_membership_settings_room_duration', sql`${t.roomDurationDays} BETWEEN 1 AND 365`),
  check('community_chat_membership_settings_bank_name', sql`length(${t.bankName}) <= 160`),
  check('community_chat_membership_settings_iban', sql`length(${t.iban}) <= 64`),
  check('community_chat_membership_settings_payee', sql`length(${t.payeeName}) <= 160`),
  check('community_chat_membership_settings_description', sql`length(${t.paymentDescription}) <= 1000`),
]);

export const communityChatMembershipPlans = pgTable('community_chat_membership_plans', {
  id: uuid('id').defaultRandom().primaryKey(),
  planKey: text('plan_key').notNull(),
  tier: text('tier').notNull(),
  name: text('name').notNull(),
  priceTry: integer('price_try').notNull(),
  durationDays: integer('duration_days').notNull(),
  features: jsonb('features').notNull().default([]),
  enabled: boolean('enabled').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('community_chat_membership_plans_key').on(t.planKey),
  index('community_chat_membership_plans_public_order').on(t.enabled, t.sortOrder, t.createdAt),
  check('community_chat_membership_plans_tier', sql`${t.tier} IN ('vip','premium')`),
  check('community_chat_membership_plans_name', sql`length(trim(${t.name})) BETWEEN 1 AND 80`),
  check('community_chat_membership_plans_key_length', sql`length(${t.planKey}) BETWEEN 1 AND 80`),
  check('community_chat_membership_plans_price', sql`${t.priceTry} BETWEEN 1 AND 1000000`),
  check('community_chat_membership_plans_duration', sql`${t.durationDays} BETWEEN 1 AND 365`),
  check('community_chat_membership_plans_sort', sql`${t.sortOrder} BETWEEN 0 AND 10000`),
]);

export const communityChatPaymentRequests = pgTable('community_chat_payment_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'restrict' }),
  clientId: uuid('client_id').notNull(),
  purpose: text('purpose').notNull(),
  profileProductKey: text('profile_product_key'),
  planKey: text('plan_key'),
  tier: text('tier'),
  planName: text('plan_name'),
  planFeatures: jsonb('plan_features').notNull().default([]),
  amountTry: integer('amount_try').notNull(),
  amountKurus: integer('amount_kurus'),
  durationDays: integer('duration_days').notNull(),
  promotionBookId: uuid('promotion_book_id'),
  visualStoryBookId: uuid('visual_story_book_id'),
  visualStoryRequestId: uuid('visual_story_request_id'),
  bankName: text('bank_name').notNull(),
  iban: text('iban').notNull(),
  payeeName: text('payee_name').notNull(),
  paymentDescription: text('payment_description').notNull(),
  roomTitle: text('room_title'),
  roomDescription: text('room_description').notNull().default(''),
  status: text('status').notNull().default('awaiting_payment'),
  referenceCode: text('reference_code').notNull(),
  paymentDate: timestamp('payment_date', { withTimezone: true }),
  bankReference: text('bank_reference'),
  receiptClientId: uuid('receipt_client_id'),
  receiptContentType: text('receipt_content_type'),
  receiptSize: integer('receipt_size'),
  receiptSha256: text('receipt_sha256'),
  receiptReady: boolean('receipt_ready').notNull().default(false),
  decisionReason: text('decision_reason'),
  decidedBy: text('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  resultId: uuid('result_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  retryAfter: timestamp('retry_after', { withTimezone: true }),
}, (t) => [
  uniqueIndex('community_chat_payment_requests_user_client').on(t.userId, t.clientId),
  uniqueIndex('community_chat_payment_requests_reference').on(t.referenceCode),
  uniqueIndex('community_chat_payment_requests_bank_reference').on(sql`lower(${t.bankReference})`)
    .where(sql`${t.bankReference} IS NOT NULL`),
  uniqueIndex('community_chat_payment_requests_receipt_hash').on(t.receiptSha256)
    .where(sql`${t.receiptSha256} IS NOT NULL`),
  uniqueIndex('community_chat_payment_requests_one_open_v3').on(t.userId, t.purpose)
    .where(sql`${t.status} IN ('awaiting_payment','awaiting_receipt','under_review')
      AND ${t.purpose} NOT IN ('visual_story_creator_access','visual_story_book_access')`),
  uniqueIndex('community_chat_payment_requests_visual_story_creator_open').on(t.userId)
    .where(sql`${t.purpose}='visual_story_creator_access'
      AND ${t.status} IN ('awaiting_payment','awaiting_receipt','under_review')`),
  uniqueIndex('community_chat_payment_requests_visual_story_book_open').on(t.userId, t.visualStoryRequestId)
    .where(sql`${t.purpose}='visual_story_book_access'
      AND ${t.status} IN ('awaiting_payment','awaiting_receipt','under_review')`),
  index('community_chat_payment_requests_queue').on(t.purpose, t.status, t.createdAt, t.id),
  index('community_chat_payment_requests_user_history').on(t.userId, t.createdAt, t.id),
  index('community_chat_payment_retry_idx').on(t.userId, t.purpose, t.retryAfter),
  foreignKey({
    name: 'community_chat_payment_requests_promotion_book_id_authored_book',
    columns: [t.promotionBookId],
    foreignColumns: [authoredBooks.id],
  }).onDelete('set null'),
  foreignKey({
    name: 'community_chat_payment_requests_decided_by_community_users_id_f',
    columns: [t.decidedBy],
    foreignColumns: [communityUsers.id],
  }).onDelete('set null'),
  check('community_chat_payment_requests_purpose_v3', sql`${t.purpose} IN (
    'membership','room','book_promotion','profile_product','visual_story_creator_access','visual_story_book_access')`),
  check('community_chat_payment_requests_profile_product', sql`(${t.purpose}='profile_product' AND ${t.profileProductKey} IN ('afilli_premium','writer_badge_writer','writer_badge_master')) OR (${t.purpose}<>'profile_product' AND ${t.profileProductKey} IS NULL)`),
  check('community_chat_payment_requests_visual_story_target', sql`
    (${t.purpose}='visual_story_creator_access' AND ${t.visualStoryBookId} IS NULL AND ${t.visualStoryRequestId} IS NULL)
    OR (${t.purpose}='visual_story_book_access' AND ${t.visualStoryBookId} IS NOT NULL AND ${t.visualStoryRequestId} IS NOT NULL)
    OR (${t.purpose} NOT IN ('visual_story_creator_access','visual_story_book_access')
      AND ${t.visualStoryBookId} IS NULL AND ${t.visualStoryRequestId} IS NULL)`),
  check('community_chat_payment_requests_status', sql`${t.status} IN ('awaiting_payment','awaiting_receipt','under_review','approved','rejected')`),
  check('community_chat_payment_requests_tier', sql`${t.tier} IS NULL OR ${t.tier} IN ('vip','premium')`),
  check('community_chat_payment_requests_amount', sql`${t.amountTry} BETWEEN 1 AND 1000000`),
  check('community_chat_payment_requests_amount_kurus', sql`${t.amountKurus} IS NULL OR ${t.amountKurus} BETWEEN 1 AND 100000000`),
  check('community_chat_payment_requests_duration', sql`${t.durationDays} BETWEEN 1 AND 365`),
  check('community_chat_payment_requests_bank_name', sql`length(${t.bankName}) BETWEEN 1 AND 160`),
  check('community_chat_payment_requests_iban', sql`length(${t.iban}) BETWEEN 15 AND 64`),
  check('community_chat_payment_requests_payee', sql`length(${t.payeeName}) BETWEEN 1 AND 160`),
  check('community_chat_payment_requests_description', sql`length(${t.paymentDescription}) <= 1000`),
  check('community_chat_payment_requests_reference_length', sql`length(${t.referenceCode}) BETWEEN 8 AND 80`),
  check('community_chat_payment_requests_bank_reference_length', sql`${t.bankReference} IS NULL OR length(${t.bankReference}) BETWEEN 1 AND 120`),
  check('community_chat_payment_requests_receipt_size', sql`${t.receiptSize} IS NULL OR ${t.receiptSize} BETWEEN 1 AND 5242880`),
  check('community_chat_payment_requests_receipt_hash', sql`${t.receiptSha256} IS NULL OR ${t.receiptSha256} ~ '^[0-9a-f]{64}$'`),
  check('community_chat_payment_requests_receipt_ready', sql`NOT ${t.receiptReady} OR (
    ${t.receiptClientId} IS NOT NULL AND ${t.receiptContentType} = 'image/jpeg'
    AND ${t.receiptSize} IS NOT NULL AND ${t.receiptSha256} IS NOT NULL
    AND ${t.submittedAt} IS NOT NULL)`),
  check('community_chat_payment_requests_room_title', sql`${t.roomTitle} IS NULL OR length(trim(${t.roomTitle})) BETWEEN 1 AND 60`),
  check('community_chat_payment_requests_room_description', sql`length(${t.roomDescription}) <= 500`),
]);

export const communityChatPaymentEvents = pgTable('community_chat_payment_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  requestId: uuid('request_id').notNull(),
  actorId: text('actor_id').references(() => communityUsers.id, { onDelete: 'set null' }),
  eventType: text('event_type').notNull(),
  details: jsonb('details').notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('community_chat_payment_events_request').on(t.requestId, t.createdAt, t.id),
  foreignKey({
    name: 'community_chat_payment_events_request_id_community_chat_payment',
    columns: [t.requestId],
    foreignColumns: [communityChatPaymentRequests.id],
  }).onDelete('restrict'),
  check('community_chat_payment_events_type_v2', sql`${t.eventType} IN ('created','transfer_details_added','receipt_uploaded','approved','rejected','membership_granted','membership_revoked','room_created','profile_product_granted')`),
]);

export const communityChatMemberships = pgTable('community_chat_memberships', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'restrict' }),
  paymentRequestId: uuid('payment_request_id').references(() => communityChatPaymentRequests.id, { onDelete: 'restrict' }),
  tier: text('tier').notNull(),
  planName: text('plan_name').notNull(),
  source: text('source').notNull(),
  features: jsonb('features').notNull().default([]),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  grantedBy: text('granted_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokeReason: text('revoke_reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('community_chat_memberships_payment_request').on(t.paymentRequestId)
    .where(sql`${t.paymentRequestId} IS NOT NULL`),
  index('community_chat_memberships_user_expiry').on(t.userId, t.expiresAt, t.createdAt),
  check('community_chat_memberships_tier', sql`${t.tier} IN ('vip','premium')`),
  check('community_chat_memberships_source', sql`${t.source} IN ('payment','admin')`),
  check('community_chat_memberships_plan_name', sql`length(trim(${t.planName})) BETWEEN 1 AND 80`),
  check('community_chat_memberships_expiry', sql`${t.expiresAt} > ${t.startsAt}`),
]);

export const communityChatMembershipPreferences = pgTable('community_chat_membership_preferences', {
  userId: text('user_id').primaryKey().references(() => communityUsers.id, { onDelete: 'cascade' }),
  preferences: jsonb('preferences').notNull().default({}),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
