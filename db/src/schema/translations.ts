import { pgTable, text, timestamp, foreignKey, primaryKey, index } from 'drizzle-orm/pg-core';
import { communityUsers } from './community';

// Each account gets a private cache; only source hashes and translated output
// are stored, and deletion of the account cascades to its derived translations.
export const accountTranslations = pgTable('account_translations', {
  userId: text('user_id').notNull(),
  sourceHash: text('source_hash').notNull(),
  targetLanguage: text('target_language').notNull(),
  sourceLanguage: text('source_language').notNull(),
  translatedText: text('translated_text').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, t => [
  primaryKey({ columns: [t.userId, t.sourceHash, t.targetLanguage], name: 'account_translations_pkey' }),
  foreignKey({
    name: 'account_translations_user_id_fkey',
    columns: [t.userId],
    foreignColumns: [communityUsers.id],
  }).onDelete('cascade'),
  index('account_translations_expiry').on(t.expiresAt),
]);
