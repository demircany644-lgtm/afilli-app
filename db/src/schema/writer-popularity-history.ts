import { sql } from 'drizzle-orm';
import { createInsertSchema } from 'drizzle-zod';
import { boolean, date, integer, pgTable, primaryKey, text, timestamp, index, check } from 'drizzle-orm/pg-core';
import type { z } from 'zod/v4';
import { communityUsers } from './community';

export const writerPopularitySnapshots = pgTable('writer_popularity_snapshots', {
  authorId: text('author_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  snapshotDate: date('snapshot_date', { mode: 'string' }).notNull(),
  rank: integer('rank').notNull(),
  recentReadCount: integer('recent_read_count').notNull(),
  capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  primaryKey({ columns: [t.authorId, t.snapshotDate] }),
  index('writer_popularity_snapshot_date_rank').on(t.snapshotDate, t.rank),
  check('writer_popularity_snapshot_rank_range', sql`${t.rank} BETWEEN 1 AND 100`),
  check('writer_popularity_snapshot_read_count_nonnegative', sql`${t.recentReadCount} >= 0`),
]);

export const writerPopularBadgeAuthors = pgTable('writer_popular_badge_authors', {
  authorId: text('author_id').primaryKey().references(() => communityUsers.id, { onDelete: 'cascade' }),
  isPopular: boolean('is_popular').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const writerPopularBadgeSync = pgTable('writer_popular_badge_sync', {
  id: boolean('id').primaryKey().default(true),
  initializedAt: timestamp('initialized_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  check('writer_popular_badge_sync_singleton', sql`${t.id} = true`),
]);

export const insertWriterPopularitySnapshotSchema = createInsertSchema(writerPopularitySnapshots);
export type InsertWriterPopularitySnapshot = z.infer<typeof insertWriterPopularitySnapshotSchema>;
export type WriterPopularitySnapshot = typeof writerPopularitySnapshots.$inferSelect;
