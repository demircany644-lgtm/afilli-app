import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const klipyClientDiagnostics = pgTable('klipy_client_diagnostics', {
  id: uuid('id').defaultRandom().primaryKey(),
  operation: text('operation').notNull(),
  errorCode: text('error_code').notNull(),
  statusCode: integer('status_code'),
  appVersion: text('app_version').notNull(),
  platform: text('platform').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('klipy_client_diagnostics_created').on(t.createdAt, t.id),
  check('klipy_client_diagnostics_operation_check', sql`${t.operation} IN ('trending','search','media','share')`),
  check('klipy_client_diagnostics_error_code_check', sql`${t.errorCode} IN ('APP_KEY_MISSING','NETWORK','HTTP_ERROR','INVALID_RESPONSE','INVALID_RESULT','SHARE_FAILED','MEDIA_LOAD_FAILED')`),
  check('klipy_client_diagnostics_status_code_check', sql`${t.statusCode} IS NULL OR ${t.statusCode} BETWEEN 100 AND 599`),
  check('klipy_client_diagnostics_app_version_check', sql`length(${t.appVersion}) BETWEEN 1 AND 32`),
  check('klipy_client_diagnostics_platform_check', sql`${t.platform} IN ('android','ios','web','other')`),
]);
