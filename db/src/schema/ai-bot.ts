import { sql } from 'drizzle-orm';
import { boolean, check, date, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { communityUsers } from './community';

export const aiBotSettings = pgTable('ai_bot_settings', {
  id: boolean('id').primaryKey().default(true),
  greeting: text('greeting').notNull().default('Merhaba, ben Afilli Bot. Kitap ve hikâye fikirlerinde sana yardımcı olabilirim.'),
  personality: text('personality').notNull().default('Sıcakkanlı, açık sözlü ve yaratıcı ol.'),
  updatedBy: text('updated_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('ai_bot_settings_singleton', sql`${t.id}`),
  check('ai_bot_greeting_length', sql`length(${t.greeting}) BETWEEN 1 AND 500`),
  check('ai_bot_personality_length', sql`length(${t.personality}) BETWEEN 1 AND 2000`),
]);

export const aiBotRequests = pgTable('ai_bot_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  ownerId: text('owner_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  clientId: uuid('client_id').notNull(),
  scope: text('scope').notNull(),
  payloadHash: text('payload_hash').notNull(),
  status: text('status').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(1),
  sourceMessageId: uuid('source_message_id'),
  responseMessageId: uuid('response_message_id'),
  quotaDate: date('quota_date', { mode: 'string' }),
  reservedWords: integer('reserved_words').notNull().default(0),
  errorCode: text('error_code'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('ai_bot_private_request_client').on(t.ownerId, t.clientId).where(sql`${t.scope} = 'private'`),
  uniqueIndex('ai_bot_group_request_source').on(t.sourceMessageId).where(sql`${t.scope} = 'group' AND ${t.sourceMessageId} IS NOT NULL`),
  index('ai_bot_requests_owner_created').on(t.ownerId, t.createdAt),
  check('ai_bot_request_scope', sql`${t.scope} IN ('private','group')`),
  check('ai_bot_request_status', sql`${t.status} IN ('pending','completed','failed')`),
  check('ai_bot_request_attempts', sql`${t.attempts} BETWEEN 1 AND 5`),
  check('ai_bot_request_hash', sql`length(${t.payloadHash}) = 64`),
  check('ai_bot_request_reserved_words', sql`${t.reservedWords} BETWEEN 0 AND 500`),
]);

export const aiBotDailyWordUsage = pgTable('ai_bot_daily_word_usage', {
  ownerId: text('owner_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  usageDate: date('usage_date', { mode: 'string' }).notNull(),
  usedWords: integer('used_words').notNull().default(0),
  quotaNoticeSent: boolean('quota_notice_sent').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.ownerId, t.usageDate] }),
  index('ai_bot_daily_word_usage_date').on(t.usageDate),
  check('ai_bot_daily_word_usage_count', sql`${t.usedWords} BETWEEN 0 AND 500`),
]);

export const aiBotPrivateMessages = pgTable('ai_bot_private_messages', {
  id: uuid('id').defaultRandom().primaryKey(),
  ownerId: text('owner_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  requestId: uuid('request_id').notNull().references(() => aiBotRequests.id, { onDelete: 'cascade' }),
  role: text('role').notNull(),
  content: text('content').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('ai_bot_private_message_request_role').on(t.requestId, t.role),
  index('ai_bot_private_message_owner_created').on(t.ownerId, t.createdAt, t.id),
  check('ai_bot_private_message_role', sql`${t.role} IN ('user','assistant')`),
  check('ai_bot_private_message_content_length', sql`length(${t.content}) BETWEEN 1 AND 8000`),
]);

export const aiBotDiagnostics = pgTable('ai_bot_diagnostics', {
  id: uuid('id').defaultRandom().primaryKey(),
  scope: text('scope').notNull(),
  outcome: text('outcome').notNull(),
  model: text('model').notNull(),
  promptTokens: integer('prompt_tokens').notNull().default(0),
  completionTokens: integer('completion_tokens').notNull().default(0),
  latencyMs: integer('latency_ms').notNull().default(0),
  errorCode: text('error_code'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('ai_bot_diagnostics_recent').on(t.createdAt, t.id),
  check('ai_bot_diagnostic_scope', sql`${t.scope} IN ('private','group')`),
  check('ai_bot_diagnostic_outcome', sql`${t.outcome} IN ('success','error')`),
  check('ai_bot_diagnostic_model', sql`length(${t.model}) BETWEEN 1 AND 80`),
  check('ai_bot_diagnostic_tokens', sql`${t.promptTokens} >= 0 AND ${t.completionTokens} >= 0`),
  check('ai_bot_diagnostic_latency', sql`${t.latencyMs} >= 0`),
]);
