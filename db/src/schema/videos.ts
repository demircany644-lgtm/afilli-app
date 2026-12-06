import { sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  text,
  integer,
  boolean,
  bigserial,
  jsonb,
  timestamp,
  primaryKey,
  uniqueIndex,
  index,
  check,
} from 'drizzle-orm/pg-core';
import { communityUsers } from './community';
import { createInsertSchema } from 'drizzle-zod';
import type { z } from 'zod/v4';

export const videos = pgTable('videos', {
  id: uuid('id').defaultRandom().primaryKey(),
  authorId: text('author_id').references(() => communityUsers.id, { onDelete: 'set null' }),
  status: text('status').notNull().default('uploading'),
  caption: text('caption').notNull().default(''),
  audioName: text('audio_name'),
  contentType: text('content_type').notNull(),
  size: integer('size').notNull(),
  durationMs: integer('duration_ms'),
  uploadExpiresAt: timestamp('upload_expires_at', { withTimezone: true }).notNull(),
  sourceCleanedAt: timestamp('source_cleaned_at', { withTimezone: true }),
  canonicalCleanedAt: timestamp('canonical_cleaned_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deletedBy: text('deleted_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  moderationHidden: boolean('moderation_hidden').notNull().default(false),
  moderationHiddenAt: timestamp('moderation_hidden_at', { withTimezone: true }),
  moderationHiddenBy: text('moderation_hidden_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  moderationReason: text('moderation_reason'),
}, (t) => [
  index('videos_feed_order').on(t.status, t.createdAt, t.id),
  index('videos_expiry_due').on(t.status, t.expiresAt),
  check('videos_status_v2', sql`${t.status} IN ('uploading','published','deleted','expired')`),
  check('videos_size', sql`${t.size} BETWEEN 1 AND 104857600`),
  check('videos_duration', sql`${t.durationMs} IS NULL OR ${t.durationMs} >= 0`),
  check('videos_published_owner', sql`${t.status} <> 'published' OR (${t.authorId} IS NOT NULL AND ${t.publishedAt} IS NOT NULL)`),
  check('videos_hidden_timestamp', sql`NOT ${t.moderationHidden} OR ${t.moderationHiddenAt} IS NOT NULL`),
]);

export const videoPublishAccessRequests = pgTable('video_publish_access_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('pending'),
  requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  decidedBy: text('decided_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  decisionReason: text('decision_reason'),
}, (t) => [
  uniqueIndex('video_publish_access_one_pending').on(t.userId).where(sql`${t.status}='pending'`),
  index('video_publish_access_queue').on(t.status, t.requestedAt, t.id),
  index('video_publish_access_owner_history').on(t.userId, t.requestedAt, t.id),
  check('video_publish_access_status', sql`${t.status} IN ('pending','approved','rejected')`),
  check('video_publish_access_decision', sql`(${t.status}='pending' AND ${t.decidedAt} IS NULL AND ${t.decisionReason} IS NULL)
    OR (${t.status} IN ('approved','rejected') AND ${t.decidedAt} IS NOT NULL
      AND length(trim(${t.decisionReason})) BETWEEN 3 AND 300)`),
]);

export const videoLikes = pgTable('video_likes', {
  videoId: uuid('video_id').notNull().references(() => videos.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.videoId, t.userId] })]);

export const videoViews = pgTable('video_views', {
  videoId: uuid('video_id').notNull().references(() => videos.id, { onDelete: 'cascade' }),
  viewerId: text('viewer_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ name: 'video_views_once', columns: [t.videoId, t.viewerId] }),
  index('video_views_viewer_order').on(t.viewerId, t.createdAt),
]);

export const savedVideos = pgTable('saved_videos', {
  videoId: uuid('video_id').notNull().references(() => videos.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.videoId, t.userId] }), index('saved_videos_owner_order').on(t.userId, t.createdAt)]);

export const videoComments = pgTable('video_comments', {
  id: uuid('id').defaultRandom().primaryKey(),
  videoId: uuid('video_id').notNull().references(() => videos.id, { onDelete: 'cascade' }),
  authorId: text('author_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  clientId: uuid('client_id').notNull(),
  body: text('body').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
}, (t) => [
  uniqueIndex('video_comment_idempotency').on(t.videoId, t.authorId, t.clientId),
  index('video_comments_order').on(t.videoId, t.createdAt, t.id),
  check('video_comment_body', sql`length(trim(${t.body})) <= 1000`),
]);

export const videoReports = pgTable('video_reports', {
  id: uuid('id').defaultRandom().primaryKey(),
  videoId: uuid('video_id').notNull().references(() => videos.id, { onDelete: 'restrict' }),
  reporterId: text('reporter_id').references(() => communityUsers.id, { onDelete: 'set null' }),
  reason: text('reason').notNull(),
  details: text('details').notNull().default(''),
  status: text('status').notNull().default('pending'),
  duplicateCount: integer('duplicate_count').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  decidedBy: text('decided_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  decisionReason: text('decision_reason'),
}, (t) => [
  uniqueIndex('video_reports_video_reporter_once').on(t.videoId, t.reporterId),
  index('video_reports_status_order').on(t.status, t.createdAt, t.id),
  check('video_report_reason', sql`${t.reason} IN ('spam','harassment','sexual_content','violence','copyright','other')`),
  check('video_report_status', sql`${t.status} IN ('pending','dismissed','hidden')`),
  check('video_report_duplicate_count', sql`${t.duplicateCount} >= 0`),
]);

/** Kept separately from video rows so moderation and deletion history survives soft deletion. */
export const videoModerationAudit = pgTable('video_moderation_audit', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  videoId: uuid('video_id').notNull(),
  reportId: uuid('report_id'),
  actorId: text('actor_id').references(() => communityUsers.id, { onDelete: 'set null' }),
  action: text('action').notNull(),
  reason: text('reason').notNull(),
  changes: jsonb('changes').notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('video_moderation_audit_video_order').on(t.videoId, t.createdAt, t.id),
  check('video_moderation_audit_action', sql`${t.action} IN ('report_submitted','report_duplicate','report_dismissed','video_hidden','video_deleted')`),
]);

export const insertVideoReportSchema = createInsertSchema(videoReports).omit({ id: true, createdAt: true, decidedAt: true, decidedBy: true });
export const insertVideoModerationAuditSchema = createInsertSchema(videoModerationAudit).omit({ id: true, createdAt: true });
export type InsertVideoReport = z.infer<typeof insertVideoReportSchema>;
export type InsertVideoModerationAudit = z.infer<typeof insertVideoModerationAuditSchema>;
