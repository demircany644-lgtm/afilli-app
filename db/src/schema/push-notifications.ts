import { sql } from 'drizzle-orm';
import {
  boolean, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';
import { communityUsers } from './community';

export const pushSubscriptions = pgTable('push_subscriptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: text('owner_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  deviceId: uuid('device_id').notNull(),
  deviceSecretHash: text('device_secret_hash').notNull(),
  platform: text('platform').notNull(),
  deviceName: text('device_name'),
  deviceType: text('device_type'),
  notificationsEnabled: boolean('notifications_enabled').notNull().default(true),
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

export const pushNotificationPreferences = pgTable('push_notification_preferences', {
  userId: text('user_id').primaryKey().references(() => communityUsers.id, { onDelete: 'cascade' }),
  allPushEnabled: boolean('all_push_enabled').notNull().default(true),
  booksEnabled: boolean('books_enabled').notNull().default(true),
  chaptersEnabled: boolean('chapters_enabled').notNull().default(true),
  commentsEnabled: boolean('comments_enabled').notNull().default(true),
  likesEnabled: boolean('likes_enabled').notNull().default(true),
  followsEnabled: boolean('follows_enabled').notNull().default(true),
  messagesEnabled: boolean('messages_enabled').notNull().default(true),
  systemEnabled: boolean('system_enabled').notNull().default(true),
  soundEnabled: boolean('sound_enabled').notNull().default(false),
  showMessageContent: boolean('show_message_content').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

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
  eventId: uuid('event_id').notNull(),
  subscriptionId: uuid('subscription_id').notNull(),
  status: text('status').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({
    name: 'push_notification_deliveries_event_id_push_notification_events_',
    columns: [t.eventId],
    foreignColumns: [pushNotificationEvents.id],
  }).onDelete('cascade'),
  foreignKey({
    name: 'push_notification_deliveries_subscription_id_push_subscriptions',
    columns: [t.subscriptionId],
    foreignColumns: [pushSubscriptions.id],
  }).onDelete('cascade'),
  uniqueIndex('push_delivery_event_subscription').on(t.eventId, t.subscriptionId),
  index('push_delivery_pending').on(t.status, t.nextAttemptAt, t.leaseUntil),
  check('push_delivery_status', sql`${t.status} IN ('pending','sending','delivered','expired')`),
  check('push_delivery_attempts', sql`${t.attempts} BETWEEN 0 AND 20`),
]);

export const pushNotificationBroadcasts = pgTable('push_notification_broadcasts', {
  id: uuid('id').primaryKey().defaultRandom(),
  requestId: uuid('request_id').notNull(),
  payloadHash: text('payload_hash').notNull(),
  createdBy: text('created_by').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  body: text('body').notNull(),
  cursorUserId: text('cursor_user_id'),
  maxUserId: text('max_user_id').notNull(),
  recipientCount: integer('recipient_count').notNull().default(0),
  status: text('status').notNull().default('pending'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
}, (t) => [
  uniqueIndex('push_broadcast_request').on(t.createdBy, t.requestId),
  index('push_broadcast_queue').on(t.status, t.createdAt),
  check('push_broadcast_status', sql`${t.status} IN ('pending','processing','complete')`),
  check('push_broadcast_title_length', sql`length(trim(${t.title})) BETWEEN 1 AND 100`),
  check('push_broadcast_body_length', sql`length(trim(${t.body})) BETWEEN 1 AND 500`),
  check('push_broadcast_recipient_count', sql`${t.recipientCount} >= 0`),
]);

export const pushProviderSettings = pgTable('push_provider_settings', {
  id: boolean('id').primaryKey().default(true),
  webPushPublicKey: text('web_push_public_key').notNull(),
  webPushPrivateKey: text('web_push_private_key').notNull(),
  webPushSubject: text('web_push_subject').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [check('push_provider_settings_singleton', sql`${t.id}=true`)]);
