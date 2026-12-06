import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

// Task records keep identity snapshots so assignments remain understandable
// if a user is later renamed or removed.
export const adminTasks = pgTable('afilli_admin_tasks', {
  id: uuid('id').defaultRandom().primaryKey(),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  status: text('status').notNull().default('pending'),
  createdBy: text('created_by').notNull(),
  creatorNickname: text('creator_nickname').notNull(),
  assignedTo: text('assigned_to').notNull(),
  assignedNickname: text('assigned_nickname').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
}, (t) => [
  index('afilli_admin_tasks_assignee_order').on(t.assignedTo, t.updatedAt, t.id),
  index('afilli_admin_tasks_creator_order').on(t.createdBy, t.updatedAt, t.id),
  check('afilli_admin_tasks_status', sql`${t.status} IN ('pending','in_progress','completed')`),
  check('afilli_admin_tasks_title', sql`length(trim(${t.title})) BETWEEN 3 AND 120`),
  check('afilli_admin_tasks_description', sql`length(${t.description}) <= 2000`),
]);
