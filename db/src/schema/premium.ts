import { sql } from 'drizzle-orm';
import { pgTable, text, uuid, timestamp, uniqueIndex, index, check, boolean, integer, foreignKey, primaryKey } from 'drizzle-orm/pg-core';
import { communityUsers } from './community';
import { communityChatPaymentRequests } from './community-chat-memberships';
import { afilliWalletLedger } from './wallet';

export const premiumApplications = pgTable('premium_applications', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  packageId: text('package_id'),
  packageIdentifier: text('package_identifier'),
  productId: text('product_id'),
  productIdentifier: text('product_identifier'),
  planName: text('plan_name').notNull(),
  status: text('status').notNull().default('pending'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  decidedBy: text('decided_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  decision: text('decision'),
}, (t) => [
  index('premium_applications_user_created').on(t.userId, t.createdAt),
  index('premium_applications_queue').on(t.status, t.createdAt),
  uniqueIndex('premium_application_one_open_per_user').on(t.userId)
    .where(sql`${t.status} IN ('pending','paid_approved')`),
  check('premium_application_status', sql`${t.status} IN ('pending','paid_approved','active','rejected','expired')`),
  check('premium_application_decision', sql`${t.decision} IS NULL OR ${t.decision} IN ('paid','free','reject')`),
]);

export const premiumMemberships = pgTable('premium_memberships', {
  userId: text('user_id').primaryKey().references(() => communityUsers.id, { onDelete: 'cascade' }),
  applicationId: uuid('application_id').notNull().unique().references(() => premiumApplications.id, { onDelete: 'cascade' }),
  source: text('source').notNull(),
  status: text('status').notNull().default('active'),
  productId: text('product_id'),
  productIdentifier: text('product_identifier'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  storeTransactionId: text('store_transaction_id'),
  storeOriginalTransactionId: text('store_original_transaction_id'),
  lastStoreEventAt: timestamp('last_store_event_at', { withTimezone: true }),
  lastStoreEventId: text('last_store_event_id'),
  grantedBy: text('granted_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
}, (t) => [
  index('premium_membership_active_expiry').on(t.status, t.expiresAt),
  check('premium_membership_source', sql`${t.source} IN ('free','paid')`),
  check('premium_membership_status', sql`${t.status} IN ('active','revoked','expired')`),
  check('premium_membership_grant', sql`(${t.source}='free' AND ${t.expiresAt} IS NULL) OR (${t.source}='paid' AND ${t.expiresAt} IS NOT NULL)`),
]);

export const profilePurchasedBadges = pgTable('profile_purchased_badges', {
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  badgeKey: text('badge_key').notNull(),
  paymentRequestId: uuid('payment_request_id').notNull(),
  grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
  grantedBy: text('granted_by').references(() => communityUsers.id, { onDelete: 'set null' }),
}, (t) => [
  primaryKey({ columns: [t.userId, t.badgeKey] }),
  foreignKey({
    name: 'profile_purchased_badges_payment_request_id_community_chat_paym',
    columns: [t.paymentRequestId],
    foreignColumns: [communityChatPaymentRequests.id],
  }).onDelete('restrict'),
  uniqueIndex('profile_purchased_badges_payment_request').on(t.paymentRequestId),
  check('profile_purchased_badges_key', sql`${t.badgeKey} IN ('writer','master')`),
]);

export const coinPremiumPasses = pgTable('coin_premium_passes', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id').notNull(),
  price: integer('price').notNull().default(700),
  idempotencyKey: text('idempotency_key').notNull(),
  walletLedgerId: uuid('wallet_ledger_id').notNull().unique('coin_premium_passes_wallet_ledger_id_key'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  status: text('status').notNull().default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({ name: 'coin_premium_passes_user_id_fkey', columns: [t.userId], foreignColumns: [communityUsers.id] })
    .onDelete('cascade'),
  foreignKey({ name: 'coin_premium_passes_wallet_ledger_id_fkey', columns: [t.walletLedgerId], foreignColumns: [afilliWalletLedger.id] })
    .onDelete('cascade'),
  uniqueIndex('coin_premium_passes_owner_key').on(t.userId, t.idempotencyKey),
  index('coin_premium_passes_owner_expiry').on(t.userId, t.status, t.expiresAt),
  index('coin_premium_passes_admin_history').on(t.createdAt, t.id),
  check('coin_premium_passes_price', sql`${t.price} = 700`),
  check('coin_premium_passes_status', sql`${t.status} IN ('active','revoked')`),
  check('coin_premium_passes_duration', sql`${t.expiresAt} > ${t.startedAt}`),
  check('coin_premium_passes_idempotency_size', sql`length(${t.idempotencyKey}) BETWEEN 1 AND 120`),
]);

export const premiumStylePreferences = pgTable('premium_style_preferences', {
  userId: text('user_id').primaryKey().references(() => communityUsers.id, { onDelete: 'cascade' }),
  profileFrame: text('profile_frame').notNull().default('classic'),
  profileBackground: text('profile_background').notNull().default('classic'),
  chatEffect: text('chat_effect').notNull().default('none'),
  storeDesign: text('store_design').notNull().default('classic'),
  usernameColor: text('username_color').notNull().default('default'),
  usernameEffect: text('username_effect').notNull().default('none'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('premium_profile_frame', sql`${t.profileFrame} IN ('classic','gold','rose','midnight')`),
  check('premium_profile_background', sql`${t.profileBackground} IN ('classic','linen','wine','starlight')`),
  check('premium_chat_effect', sql`${t.chatEffect} IN ('none','gold','rose','violet')`),
  check('premium_store_design', sql`${t.storeDesign} IN ('classic','gold','wine','night')`),
  check('premium_username_color', sql`${t.usernameColor} IN ('default','gold','wine','rose','violet')`),
  check('premium_username_effect', sql`${t.usernameEffect} IN ('none','gold','rose','violet')`),
]);

export const premiumFeatureRequests = pgTable('premium_feature_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  featureIds: text('feature_ids').array().notNull(),
  packageId: text('package_id'),
  packageIdentifier: text('package_identifier'),
  productId: text('product_id'),
  productIdentifier: text('product_identifier'),
  planName: text('plan_name'),
  premiumApplicationId: uuid('premium_application_id').references(() => premiumApplications.id, { onDelete: 'set null' }),
  status: text('status').notNull().default('pending'),
  decision: text('decision'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  decidedBy: text('decided_by').references(() => communityUsers.id, { onDelete: 'set null' }),
}, (t) => [
  index('premium_feature_requests_queue').on(t.status, t.createdAt),
  index('premium_feature_requests_user_created').on(t.userId, t.createdAt),
  uniqueIndex('premium_feature_requests_one_open_per_user').on(t.userId)
    .where(sql`${t.status} IN ('pending','payment_pending')`),
  uniqueIndex('premium_feature_requests_application').on(t.premiumApplicationId)
    .where(sql`${t.premiumApplicationId} IS NOT NULL`),
  check('premium_feature_request_status', sql`${t.status} IN ('pending','payment_pending','approved','rejected')`),
  check('premium_feature_request_decision', sql`${t.decision} IS NULL OR ${t.decision} IN ('paid','free','reject')`),
  check('premium_feature_request_features', sql`cardinality(${t.featureIds}) BETWEEN 1 AND 6`),
  check('premium_feature_request_payment_package', sql`(${t.packageIdentifier} IS NULL AND ${t.productIdentifier} IS NULL AND ${t.packageId} IS NULL AND ${t.productId} IS NULL) OR (${t.packageIdentifier} IS NOT NULL AND ${t.productIdentifier} IS NOT NULL AND ${t.packageId} IS NOT NULL AND ${t.productId} IS NOT NULL)`),
]);

export const premiumFeatureEntitlements = pgTable('premium_feature_entitlements', {
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  featureId: text('feature_id').notNull(),
  requestId: uuid('request_id').references(() => premiumFeatureRequests.id, { onDelete: 'set null' }),
  source: text('source').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  grantedBy: text('granted_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('premium_feature_entitlements_owner_feature').on(t.userId, t.featureId),
  index('premium_feature_entitlements_request').on(t.requestId),
  check('premium_feature_entitlement_feature', sql`${t.featureId} IN ('profile_frame','profile_background','chat_effect','store_design','username_color','username_effect')`),
  check('premium_feature_entitlement_source', sql`${t.source} IN ('free','paid')`),
]);
