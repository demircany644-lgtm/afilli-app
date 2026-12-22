import { sql } from 'drizzle-orm';
import {
  boolean, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';
import { communityUsers } from './community';

export const pushSubscriptions = pgTable('push_subscriptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: text('owner_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  deviceId: uuid('device_id').notNull(),
  deviceSecretHash: text('device_secret_hash').notNull(),
  platform: text('platform').notNull(),
  expoPushToken: text('expo_push_token'),
  endpoint: text('endpoint'),
  p256dhKey: text('p256dh_key'),
  authKey: text('auth_key'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
}, (t) => [
  uniqueIndex('push_subscription_device').on(t.deviceId),
  uniqueIndex('push_subscription_expo_token').on(t.expoPushToken).where(sql`${t.expoPushToken} IS NOT NULL`),
  uniqueIndex('push_subscription_web_endpoint').on(t.endpoint).where(sql`${t.endpoint} IS NOT NULL`),
  index('push_subscription_owner_active').on(t.ownerId, t.revokedAt, t.lastSeenAt),
  check('push_subscription_platform', sql`${t.platform} IN ('web','expo')`),
  check('push_subscription_transport', sql`
    (${t.platform}='web' AND ${t.endpoint} IS NOT NULL AND ${t.p256dhKey} IS NOT NULL AND ${t.authKey} IS NOT NULL AND ${t.expoPushToken} IS NULL)
    OR (${t.platform}='expo' AND ${t.expoPushToken} IS NOT NULL AND ${t.endpoint} IS NULL AND ${t.p256dhKey} IS NULL AND ${t.authKey} IS NULL)
  `),
]);

export const pushNotificationEvents = pgTable('push_notification_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  recipientId: text('recipient_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  eventKey: text('event_key').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  data: jsonb('data').notNull().$type<Record<string, string>>(),
  isEligible: boolean('is_eligible').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, (t) => [
  uniqueIndex('push_notification_event_owner_key').on(t.recipientId, t.eventKey),
  index('push_notification_event_created').on(t.createdAt, t.id),
]);

export const pushNotificationDeliveries = pgTable('push_notification_deliveries', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => pushNotificationEvents.id, { onDelete: 'cascade' }),
  subscriptionId: uuid('subscription_id').notNull().references(() => pushSubscriptions.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('push_delivery_event_subscription').on(t.eventId, t.subscriptionId),
  index('push_delivery_pending').on(t.status, t.nextAttemptAt, t.leaseUntil),
  check('push_delivery_status', sql`${t.status} IN ('pending','sending','delivered','expired')`),
  check('push_delivery_attempts', sql`${t.attempts} BETWEEN 0 AND 20`),
]);

export const pushProviderSettings = pgTable('push_provider_settings', {
  id: boolean('id').primaryKey().default(true),
  webPushPublicKey: text('web_push_public_key').notNull(),
  webPushPrivateKey: text('web_push_private_key').notNull(),
  webPushSubject: text('web_push_subject').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [check('push_provider_settings_singleton', sql`${t.id}=true`)]);
