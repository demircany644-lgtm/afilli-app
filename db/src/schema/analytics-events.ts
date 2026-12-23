import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createInsertSchema } from 'drizzle-zod';

export const analyticsEvents = pgTable('analytics_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  event: text('event').notNull(),
  source: text('source').notNull(),
  bulletinId: uuid('bulletin_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('analytics_events_event_bulletin').on(t.event, t.bulletinId),
  index('analytics_events_created').on(t.createdAt, t.id),
  check('analytics_events_event_check', sql`${t.event} IN ('quote_card_posted')`),
  check('analytics_events_source_check', sql`${t.source} IN ('app')`),
]);

export const insertAnalyticsEventSchema = createInsertSchema(analyticsEvents)
  .omit({ id: true, createdAt: true });
export type InsertAnalyticsEvent = typeof analyticsEvents.$inferInsert;
export type AnalyticsEvent = typeof analyticsEvents.$inferSelect;
