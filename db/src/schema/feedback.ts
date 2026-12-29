import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { authAccounts } from './auth';

export const feedbackMedia = pgTable('feedback_media', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: text('owner_id').notNull().references(() => authAccounts.userId, { onDelete: 'cascade' }),
  contentType: text('content_type').notNull(),
  size: integer('size').notNull(),
  ready: boolean('ready').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  index('feedback_media_owner_created').on(t.ownerId, t.createdAt),
  check('feedback_media_content_type', sql`${t.contentType} IN ('image/jpeg','image/png','image/webp')`),
  check('feedback_media_size', sql`${t.size} BETWEEN 1 AND 10485760`),
]);

export const userFeedback = pgTable('user_feedback', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id').notNull().references(() => authAccounts.userId, { onDelete: 'cascade' }),
  requestId: uuid('request_id').notNull(),
  type: text('type').notNull(),
  subject: text('subject').notNull(),
  description: text('description').notNull(),
  status: text('status').notNull().default('new'),
  attachmentId: uuid('attachment_id').references(() => feedbackMedia.id, { onDelete: 'set null' }),
  adminReply: text('admin_reply'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  uniqueIndex('user_feedback_request_unique').on(t.userId, t.requestId),
  uniqueIndex('user_feedback_attachment_unique').on(t.attachmentId).where(sql`${t.attachmentId} IS NOT NULL`),
  index('user_feedback_owner_created').on(t.userId, t.createdAt, t.id),
  index('user_feedback_admin_queue').on(t.status, t.type, t.createdAt, t.id),
  check('user_feedback_type', sql`${t.type} IN ('complaint','suggestion')`),
  check('user_feedback_status', sql`${t.status} IN ('new','reviewing','answered','resolved','rejected')`),
]);

export type FeedbackMedia = typeof feedbackMedia.$inferSelect;
export type UserFeedback = typeof userFeedback.$inferSelect;
