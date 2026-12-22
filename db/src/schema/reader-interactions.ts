import { sql } from 'drizzle-orm';
import { pgTable, uuid, text, timestamp, date, bigserial, integer, foreignKey, unique, uniqueIndex, index, check, primaryKey } from 'drizzle-orm/pg-core';
import { authoredBooks, communityUsers } from './community';
import { writerCommentNodes } from './writer';
import { createInsertSchema } from 'drizzle-zod';
import type { z } from 'zod/v4';

export const readerParagraphs = pgTable('reader_paragraphs', {
  id: uuid('id').primaryKey().defaultRandom(),
  bookId: uuid('book_id').notNull(),
  chapterId: uuid('chapter_id').notNull(), contentKey: text('content_key').notNull(), quote: text('quote').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [unique('reader_paragraphs_identity').on(t.bookId, t.chapterId, t.contentKey),
  foreignKey({ name: 'reader_paragraphs_book_id_fkey', columns: [t.bookId], foreignColumns: [authoredBooks.id] }).onDelete('cascade')]);
export const readerCommentTargets = pgTable('reader_comment_targets', {
  commentId: uuid('comment_id').primaryKey(),
  paragraphId: uuid('paragraph_id').notNull(),
}, t => [index('reader_comment_targets_paragraph').on(t.paragraphId, t.commentId),
  foreignKey({ name: 'reader_comment_targets_comment_id_fkey', columns: [t.commentId], foreignColumns: [writerCommentNodes.id] }).onDelete('cascade'),
  foreignKey({ name: 'reader_comment_targets_paragraph_id_fkey', columns: [t.paragraphId], foreignColumns: [readerParagraphs.id] }).onDelete('cascade')]);
export const readerLikes = pgTable('reader_likes', {
  id: uuid('id').primaryKey().defaultRandom(),
  bookId: uuid('book_id').notNull(),
  chapterId: uuid('chapter_id').notNull(),
  paragraphId: uuid('paragraph_id'),
  userId: text('user_id').notNull(),
}, t => [
  uniqueIndex('reader_chapter_like_once').on(t.bookId, t.chapterId, t.userId).where(sql`${t.paragraphId} IS NULL`),
  uniqueIndex('reader_paragraph_like_once').on(t.paragraphId, t.userId).where(sql`${t.paragraphId} IS NOT NULL`),
  foreignKey({ name: 'reader_likes_book_id_fkey', columns: [t.bookId], foreignColumns: [authoredBooks.id] }).onDelete('cascade'),
  foreignKey({ name: 'reader_likes_paragraph_id_fkey', columns: [t.paragraphId], foreignColumns: [readerParagraphs.id] }).onDelete('cascade'),
  foreignKey({ name: 'reader_likes_user_id_fkey', columns: [t.userId], foreignColumns: [communityUsers.id] }).onDelete('cascade'),
]);
export const readerChapterReads = pgTable('reader_chapter_reads', {
  bookId: uuid('book_id').notNull(),
  chapterId: uuid('chapter_id').notNull(),
  readerId: text('reader_id').notNull(),
  day: date('day').notNull().default(sql`CURRENT_DATE`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  primaryKey({ columns: [t.bookId, t.chapterId, t.readerId, t.day] }),
  foreignKey({ name: 'reader_chapter_reads_book_id_fkey', columns: [t.bookId], foreignColumns: [authoredBooks.id] }).onDelete('cascade'),
  foreignKey({ name: 'reader_chapter_reads_reader_id_fkey', columns: [t.readerId], foreignColumns: [communityUsers.id] }).onDelete('cascade'),
  index('reader_chapter_reads_count').on(t.bookId, t.chapterId, t.day),
]);
export const readerCommentEvents = pgTable('reader_comment_events', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  userId: text('user_id').notNull(),
  bodyHash: text('body_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [index('reader_comment_events_owner').on(t.userId, t.createdAt), index('reader_comment_events_age').on(t.createdAt),
  foreignKey({ name: 'reader_comment_events_user_id_fkey', columns: [t.userId], foreignColumns: [communityUsers.id] }).onDelete('cascade')]);
export const readerReports = pgTable('reader_reports', {
  id: uuid('id').primaryKey().defaultRandom(),
  commentId: uuid('comment_id').notNull(),
  reporterId: text('reporter_id').notNull(),
  reason: text('reason').notNull(), details: text('details').notNull().default(''), status: text('status').notNull().default('pending'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [unique('reader_reports_once').on(t.commentId, t.reporterId),
  foreignKey({ name: 'reader_reports_comment_id_fkey', columns: [t.commentId], foreignColumns: [writerCommentNodes.id] }).onDelete('cascade'),
  foreignKey({ name: 'reader_reports_reporter_id_fkey', columns: [t.reporterId], foreignColumns: [communityUsers.id] }).onDelete('cascade'),
  index('reader_reports_inbox').on(t.status, t.createdAt, t.id),
  check('reader_report_reason', sql`${t.reason} IN ('spam','abuse','other')`),
  check('reader_report_status', sql`${t.status} IN ('pending','dismissed','hidden')`)]);
export const readerParagraphHighlights = pgTable('reader_paragraph_highlights', {
  paragraphId: uuid('paragraph_id').notNull(),
  userId: text('user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  primaryKey({ name: 'reader_paragraph_highlights_pkey', columns: [t.paragraphId, t.userId] }),
  foreignKey({ name: 'reader_paragraph_highlights_paragraph_id_fkey', columns: [t.paragraphId], foreignColumns: [readerParagraphs.id] }).onDelete('cascade'),
  foreignKey({ name: 'reader_paragraph_highlights_user_id_fkey', columns: [t.userId], foreignColumns: [communityUsers.id] }).onDelete('cascade'),
]);
export const readerChapterApplause = pgTable('reader_chapter_applause', {
  bookId: uuid('book_id').notNull(),
  chapterId: uuid('chapter_id').notNull(),
  userId: text('user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  primaryKey({ name: 'reader_chapter_applause_pkey', columns: [t.bookId, t.chapterId, t.userId] }),
  foreignKey({ name: 'reader_chapter_applause_book_id_fkey', columns: [t.bookId], foreignColumns: [authoredBooks.id] }).onDelete('cascade'),
  foreignKey({ name: 'reader_chapter_applause_user_id_fkey', columns: [t.userId], foreignColumns: [communityUsers.id] }).onDelete('cascade'),
  index('reader_chapter_applause_count').on(t.bookId, t.chapterId),
]);
export const readerBookRatings = pgTable('reader_book_ratings', {
  bookId: uuid('book_id').notNull(),
  userId: text('user_id').notNull(),
  rating: integer('rating').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  primaryKey({ name: 'reader_book_ratings_pkey', columns: [t.bookId, t.userId] }),
  foreignKey({ name: 'reader_book_ratings_book_id_fkey', columns: [t.bookId], foreignColumns: [authoredBooks.id] }).onDelete('cascade'),
  foreignKey({ name: 'reader_book_ratings_user_id_fkey', columns: [t.userId], foreignColumns: [communityUsers.id] }).onDelete('cascade'),
  index('reader_book_ratings_summary').on(t.bookId, t.rating),
  check('reader_book_rating_range', sql`(${t.rating} >= 1) AND (${t.rating} <= 5)`),
]);

export const insertReaderParagraphSchema = createInsertSchema(readerParagraphs).omit({ id: true, createdAt: true });
export const insertReaderCommentTargetSchema = createInsertSchema(readerCommentTargets);
export const insertReaderLikeSchema = createInsertSchema(readerLikes).omit({ id: true });
export const insertReaderChapterReadSchema = createInsertSchema(readerChapterReads).omit({ createdAt: true });
export const insertReaderCommentEventSchema = createInsertSchema(readerCommentEvents).omit({ id: true, createdAt: true });
export const insertReaderReportSchema = createInsertSchema(readerReports).omit({ id: true, createdAt: true });
export const insertReaderParagraphHighlightSchema = createInsertSchema(readerParagraphHighlights).omit({ createdAt: true });
export const insertReaderChapterApplauseSchema = createInsertSchema(readerChapterApplause).omit({ createdAt: true });
export const insertReaderBookRatingSchema = createInsertSchema(readerBookRatings).omit({ createdAt: true, updatedAt: true });
export type InsertReaderParagraph = z.infer<typeof insertReaderParagraphSchema>;
export type InsertReaderCommentTarget = z.infer<typeof insertReaderCommentTargetSchema>;
export type InsertReaderLike = z.infer<typeof insertReaderLikeSchema>;
export type InsertReaderChapterRead = z.infer<typeof insertReaderChapterReadSchema>;
export type InsertReaderCommentEvent = z.infer<typeof insertReaderCommentEventSchema>;
export type InsertReaderReport = z.infer<typeof insertReaderReportSchema>;
export type InsertReaderParagraphHighlight = z.infer<typeof insertReaderParagraphHighlightSchema>;
export type InsertReaderChapterApplause = z.infer<typeof insertReaderChapterApplauseSchema>;
export type InsertReaderBookRating = z.infer<typeof insertReaderBookRatingSchema>;
