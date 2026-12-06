import { sql } from 'drizzle-orm';
import { pgTable, uuid, text, timestamp, integer, index, uniqueIndex, check } from 'drizzle-orm/pg-core';
import { createInsertSchema } from 'drizzle-zod';
import { authoredBooks } from './community';

// Snapshots intentionally survive account changes and intentional book deletion.
export const bookPublicationActions = pgTable('book_publication_actions', {
  id: uuid('id').primaryKey().defaultRandom(),
  bookId: uuid('book_id').references(() => authoredBooks.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  authorId: text('author_id').notNull(),
  authorName: text('author_name').notNull(),
  firstPublishedAt: timestamp('first_published_at', { withTimezone: true }),
  publishedSince: timestamp('published_since', { withTimezone: true }),
  scheduledFor: timestamp('scheduled_for', { withTimezone: true }).notNull(),
  removedAt: timestamp('removed_at', { withTimezone: true }),
  publishedSeconds: integer('published_seconds'),
  totalPublishedSeconds: integer('total_published_seconds'),
  reason: text('reason').notNull(),
  explanation: text('explanation').notNull().default(''),
  actorId: text('actor_id').notNull(),
  actorName: text('actor_name').notNull(),
  status: text('status').notNull().default('scheduled'),
  republishedAt: timestamp('republished_at', { withTimezone: true }),
  republishedById: text('republished_by_id'),
  republishedByName: text('republished_by_name'),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelledById: text('cancelled_by_id'),
  cancelledByName: text('cancelled_by_name'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  index('book_publication_actions_book').on(t.bookId, t.createdAt),
  index('book_publication_actions_due').on(t.status, t.scheduledFor),
  uniqueIndex('book_publication_one_pending').on(t.bookId).where(sql`${t.status} = 'scheduled'`),
  check('book_publication_actions_status', sql`${t.status} IN ('scheduled','removed','cancelled')`),
  check('book_publication_actions_reason', sql`${t.reason} IN ('content_rules','copyright','book_information','user_report','admin_decision','other')`),
]);
export const insertBookPublicationActionSchema = createInsertSchema(bookPublicationActions).omit({ id: true });
export type BookPublicationAction = typeof bookPublicationActions.$inferSelect;
