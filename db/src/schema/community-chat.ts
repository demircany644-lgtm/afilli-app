import { sql } from 'drizzle-orm';
import { AnyPgColumn, bigserial, boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createInsertSchema } from 'drizzle-zod';
import { authoredBooks, communityUsers } from './community';

export const COMMUNITY_CHAT_SHARED_ROOM_ID = '00000000-0000-0000-0000-000000000000';
export const COMMUNITY_CHAT_WRITER_ROOM_ID = '1a000000-0000-4000-8000-000000000001';

export const communityChatRooms = pgTable('community_chat_rooms', {
  id: uuid('id').primaryKey(),
  ownerId: text('owner_id').references(() => communityUsers.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  isSystem: boolean('is_system').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  reopenedAt: timestamp('reopened_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
}, (t) => [
  index('community_chat_rooms_public_order').on(t.isSystem, t.createdAt, t.id),
  index('community_chat_rooms_expiry').on(t.expiresAt, t.id),
  check('community_chat_room_title_length', sql`length(trim(${t.title})) BETWEEN 1 AND 60`),
  check('community_chat_room_description_length', sql`length(${t.description}) <= 500`),
]);

// Installed by the targeted community-chat startup migration for databases that predate this table.
export const communityChatGuestSessions = pgTable('community_chat_guest_sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, (t) => [
  uniqueIndex('community_chat_guest_session_user').on(t.userId),
  index('community_chat_guest_session_expiry').on(t.expiresAt),
]);

export const communityChatRoomNotices = pgTable('community_chat_room_notices', {
  id: uuid('id').defaultRandom().primaryKey(),
  roomId: uuid('room_id').references(() => communityChatRooms.id, { onDelete: 'cascade' }),
  recipientId: text('recipient_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  eventKey: text('event_key').notNull(),
  message: text('message').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  readAt: timestamp('read_at', { withTimezone: true }),
}, (t) => [
  uniqueIndex('community_chat_room_notices_event').on(t.eventKey),
  index('community_chat_room_notices_recipient').on(t.recipientId, t.readAt, t.createdAt),
  check('community_chat_room_notices_kind', sql`${t.kind} IN (
    'room_closed','room_reopened','room_expired','room_expiring','room_request_approved','room_request_rejected',
    'membership_approved','membership_rejected','membership_revoked','room_payment_rejected',
    'book_promotion_approved','book_promotion_rejected')`),
  check('community_chat_room_notices_message_length', sql`length(${t.message}) BETWEEN 1 AND 500`),
]);

export const communityChatRoomRequests = pgTable('community_chat_room_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  requesterId: text('requester_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  status: text('status').notNull().default('pending'),
  roomId: uuid('room_id').references(() => communityChatRooms.id, { onDelete: 'set null' }),
  feeTry: integer('fee_try').notNull().default(0),
  durationDays: integer('duration_days').notNull().default(30),
  receiptClientId: uuid('receipt_client_id'),
  receiptContentType: text('receipt_content_type'),
  receiptSize: integer('receipt_size'),
  receiptReady: boolean('receipt_ready').notNull().default(false),
  decisionReason: text('decision_reason'),
  decidedBy: text('decided_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
}, (t) => [
  index('community_chat_room_requests_queue').on(t.status, t.createdAt, t.id),
  uniqueIndex('community_chat_room_requests_one_pending').on(t.requesterId).where(sql`${t.status} = 'pending'`),
  uniqueIndex('community_chat_room_requests_room').on(t.roomId).where(sql`${t.roomId} IS NOT NULL`),
  check('community_chat_room_request_status', sql`${t.status} IN ('pending','approved','rejected','cancelled')`),
  check('community_chat_room_request_title_length', sql`length(trim(${t.title})) BETWEEN 1 AND 60`),
  check('community_chat_room_request_description_length', sql`length(${t.description}) <= 500`),
  check('community_chat_room_request_fee', sql`${t.feeTry} BETWEEN 0 AND 1000000`),
  check('community_chat_room_request_duration', sql`${t.durationDays} BETWEEN 1 AND 365`),
  check('community_chat_room_request_receipt_size', sql`${t.receiptSize} IS NULL OR ${t.receiptSize} BETWEEN 1 AND 5242880`),
  check('community_chat_room_request_receipt_ready', sql`NOT ${t.receiptReady} OR (${t.receiptClientId} IS NOT NULL AND ${t.receiptContentType} IS NOT NULL AND ${t.receiptContentType} IN ('image/jpeg','image/png','image/webp') AND ${t.receiptSize} IS NOT NULL AND ${t.receiptSize} BETWEEN 1 AND 5242880)`),
]);

export const communityChatRoomPaymentSettings = pgTable('community_chat_room_payment_settings', {
  id: boolean('id').primaryKey().notNull().default(true),
  feeTry: integer('fee_try').notNull().default(100),
  durationDays: integer('duration_days').notNull().default(30),
  paymentIn: text('payment_in').notNull().default(''),
  payeeName: text('payee_name').notNull().default(''),
  paymentDescription: text('payment_description').notNull().default(''),
  updatedBy: text('updated_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({
    name: 'community_chat_room_payment_settings_updated_by_community_users',
    columns: [t.updatedBy],
    foreignColumns: [communityUsers.id],
  }).onDelete('set null'),
  check('community_chat_room_payment_settings_singleton', sql`${t.id} = true`),
  check('community_chat_room_payment_settings_fee', sql`${t.feeTry} BETWEEN 1 AND 1000000`),
  check('community_chat_room_payment_settings_duration', sql`${t.durationDays} BETWEEN 1 AND 365`),
  check('community_chat_room_payment_settings_payment_in_length', sql`length(${t.paymentIn}) <= 200`),
  check('community_chat_room_payment_settings_payee_length', sql`length(${t.payeeName}) <= 160`),
  check('community_chat_room_payment_settings_description_length', sql`length(${t.paymentDescription}) <= 1000`),
]);

export const communityChatRoomMutes = pgTable('community_chat_room_mutes', {
  roomId: uuid('room_id').notNull().references(() => communityChatRooms.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  mutedUntil: timestamp('muted_until', { withTimezone: true }).notNull(),
  reason: text('reason').notNull().default(''),
  mutedBy: text('muted_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.roomId, t.userId] }),
  index('community_chat_room_mutes_until').on(t.roomId, t.mutedUntil),
]);

export const communityChatUploads = pgTable('community_chat_uploads', {
  id: uuid('id').defaultRandom().primaryKey(),
  ownerId: text('owner_id').references(() => communityUsers.id, { onDelete: 'set null' }),
  clientId: uuid('client_id').notNull(),
  kind: text('kind').notNull(),
  contentType: text('content_type').notNull(),
  size: integer('size').notNull(),
  ready: boolean('ready').notNull().default(false),
  durationMs: integer('duration_ms'),
  sourcePutUntil: timestamp('source_put_until', { withTimezone: true }).notNull(),
  deleteRequestedAt: timestamp('delete_requested_at', { withTimezone: true }),
  sourceDeletedAt: timestamp('source_deleted_at', { withTimezone: true }),
  purgedAt: timestamp('purged_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('community_chat_upload_owner_client').on(t.ownerId, t.clientId),
  index('community_chat_upload_cleanup').on(t.deleteRequestedAt, t.sourcePutUntil, t.createdAt),
  check('community_chat_upload_kind', sql`${t.kind} IN ('photo','audio','background')`),
  check('community_chat_upload_size', sql`${t.size} BETWEEN 1 AND 16777216`),
  check('community_chat_upload_duration_v2', sql`${t.durationMs} IS NULL OR ${t.durationMs} BETWEEN 1000 AND 600000`),
]);

export const communityChatMessages = pgTable('community_chat_messages', {
  sequence: bigserial('sequence', { mode: 'bigint' }).primaryKey(),
  changeSequence: bigserial('change_sequence', { mode: 'bigint' }).notNull(),
  id: uuid('id').defaultRandom().notNull(),
  roomId: uuid('room_id').notNull().default(COMMUNITY_CHAT_SHARED_ROOM_ID),
  senderId: text('sender_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  clientId: uuid('client_id').notNull(),
  payloadHash: text('payload_hash').notNull(),
  body: text('body').notNull().default(''),
  type: text('type').notNull().default('text'),
  gif: jsonb('gif'),
  style: jsonb('style'),
  mediaId: uuid('media_id').references(() => communityChatUploads.id, { onDelete: 'set null' }),
  sharedBookId: uuid('shared_book_id').references(() => authoredBooks.id, { onDelete: 'set null' }),
  replyToId: uuid('reply_to_id').references((): AnyPgColumn => communityChatMessages.id, { onDelete: 'set null' }),
  highlightedUntil: timestamp('highlighted_until', { withTimezone: true }),
  durationMs: integer('duration_ms'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  mediaExpiresAt: timestamp('media_expires_at', { withTimezone: true }),
}, (t) => [
  uniqueIndex('community_chat_message_id').on(t.id),
  uniqueIndex('community_chat_message_owner_client').on(t.senderId, t.clientId),
  uniqueIndex('community_chat_message_change').on(t.changeSequence),
  uniqueIndex('community_chat_message_media').on(t.mediaId),
  index('community_chat_message_order').on(t.sequence),
  index('community_chat_message_changes').on(t.changeSequence),
  index('community_chat_message_media_expiry').on(t.mediaExpiresAt, t.id),
  index('community_chat_message_book').on(t.sharedBookId),
  index('community_chat_message_reply_to').on(t.replyToId, t.sequence),
  index('community_chat_message_highlight').on(t.highlightedUntil, t.roomId),
  check('community_chat_message_type_v2', sql`${t.type} IN ('text','photo','gif','voice','book')`),
  check('community_chat_message_duration_v2', sql`${t.durationMs} IS NULL OR ${t.durationMs} BETWEEN 1000 AND 600000`),
  check('community_chat_message_payload_v2', sql`length(trim(${t.body})) > 0 OR ${t.gif} IS NOT NULL OR ${t.mediaId} IS NOT NULL OR ${t.sharedBookId} IS NOT NULL OR ${t.type} = 'book' OR ${t.deletedAt} IS NOT NULL OR ${t.mediaExpiresAt} IS NOT NULL`),
]);

export const communityChatMessageReactions = pgTable('community_chat_message_reactions', {
  messageId: uuid('message_id').notNull().references(() => communityChatMessages.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  emoji: text('emoji'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.messageId, t.userId, t.kind] }),
  check('community_chat_message_reaction_kind', sql`${t.kind} IN ('like','reaction')`),
  check('community_chat_message_reaction_value', sql`(${t.kind} = 'like' AND ${t.emoji} IS NULL) OR (${t.kind} = 'reaction' AND ${t.emoji} IN ('❤️','😍','😂','😮','😢','👏','📖','👍','💞','✨','⭐','🔥','🎉','💎'))`),
]);

export const communityChatMutes = pgTable('community_chat_mutes', {
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  mutedUntil: timestamp('muted_until', { withTimezone: true }).notNull(),
  reason: text('reason').notNull().default(''),
  mutedBy: text('muted_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.userId] }),
  index('community_chat_mutes_until').on(t.mutedUntil),
]);

export const communityChatBannedTerms = pgTable('community_chat_banned_terms', {
  id: uuid('id').defaultRandom().primaryKey(),
  term: text('term').notNull(),
  normalizedTerm: text('normalized_term').notNull(),
  createdBy: text('created_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  updatedBy: text('updated_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('community_chat_banned_terms_normalized').on(t.normalizedTerm),
  index('community_chat_banned_terms_created').on(t.createdAt, t.id),
  check('community_chat_banned_terms_term_length', sql`length(trim(${t.term})) BETWEEN 2 AND 80`),
  check('community_chat_banned_terms_normalized_length', sql`length(${t.normalizedTerm}) BETWEEN 2 AND 80`),
]);

export const communityChatTermStates = pgTable('community_chat_term_states', {
  userId: text('user_id').primaryKey().references(() => communityUsers.id, { onDelete: 'cascade' }),
  violationCount: integer('violation_count').notNull().default(0),
  resetAt: timestamp('reset_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('community_chat_term_states_reset').on(t.resetAt),
  check('community_chat_term_states_count', sql`${t.violationCount} BETWEEN 0 AND 2`),
]);

export const communityChatTermViolations = pgTable('community_chat_term_violations', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  clientId: uuid('client_id').notNull(),
  payloadHash: text('payload_hash').notNull(),
  roomId: uuid('room_id'),
  source: text('source').notNull().default('public_chat'),
  targetId: text('target_id'),
  bannedTermId: uuid('banned_term_id'),
  matchedTerm: text('matched_term').notNull(),
  violationNumber: integer('violation_number').notNull(),
  mutedUntil: timestamp('muted_until', { withTimezone: true }),
  liftedAt: timestamp('lifted_at', { withTimezone: true }),
  liftedBy: text('lifted_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({
    name: 'community_chat_term_violations_room_id_community_chat_rooms_id_',
    columns: [t.roomId],
    foreignColumns: [communityChatRooms.id],
  }).onDelete('cascade'),
  foreignKey({
    name: 'community_chat_term_violations_banned_term_id_community_chat_ba',
    columns: [t.bannedTermId],
    foreignColumns: [communityChatBannedTerms.id],
  }).onDelete('set null'),
  uniqueIndex('community_chat_term_violations_user_client').on(t.userId, t.clientId),
  index('community_chat_term_violations_recent').on(t.createdAt, t.id),
  index('community_chat_term_violations_user_recent').on(t.userId, t.createdAt),
  index('community_chat_term_violations_source_recent').on(t.source, t.createdAt),
  check('community_chat_term_violations_payload_hash', sql`length(${t.payloadHash}) = 64`),
  check('community_chat_term_violations_matched_term_length', sql`length(${t.matchedTerm}) BETWEEN 2 AND 80`),
  check('community_chat_term_violations_number', sql`${t.violationNumber} IN (1,2)`),
  check('community_chat_term_violations_source', sql`${t.source} IN ('public_chat','direct_message','room_private_message','book_comment','bulletin_comment')`),
]);

export const communityChatSettings = pgTable('community_chat_settings', {
  id: boolean('id').primaryKey().notNull().default(true),
  backgroundColor: text('background_color').notNull().default('#808080'),
  backgroundUploadId: uuid('background_upload_id').references(() => communityChatUploads.id, { onDelete: 'set null' }),
  updatedBy: text('updated_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('community_chat_settings_singleton', sql`${t.id} = true`),
  check('community_chat_settings_color', sql`${t.backgroundColor} ~ '^#[0-9A-Fa-f]{6}$'`),
]);

export const communityChatStaffRoleAppearances = pgTable('community_chat_staff_role_appearances', {
  role: text('role').primaryKey().notNull(),
  color: text('color').notNull(),
  badgeTextColor: text('badge_text_color').notNull(),
  updatedBy: text('updated_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({
    name: 'community_chat_staff_role_appearances_updated_by_fkey',
    columns: [t.updatedBy],
    foreignColumns: [communityUsers.id],
  }).onDelete('set null'),
  check('community_chat_staff_role_appearances_role_check',
    sql`${t.role} IN ('superadmin','management','admin','operator','master','vip')`),
  check('community_chat_staff_role_appearances_color_check', sql`${t.color} ~ '^#[0-9A-Fa-f]{6}$'`),
  check('community_chat_staff_role_appearances_badge_text_color_check', sql`${t.badgeTextColor} ~ '^#[0-9A-Fa-f]{6}$'`),
]);

export const communityChatUserPreferences = pgTable('community_chat_user_preferences', {
  userId: text('user_id').primaryKey().references(() => communityUsers.id, { onDelete: 'cascade' }),
  roomColor: text('room_color'),
  staffTextColor: text('staff_text_color'),
  staffBubbleColor: text('staff_bubble_color'),
  staffNameColor: text('staff_name_color'),
  staffStylePermission: boolean('staff_style_permission').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('community_chat_user_preferences_room_color_v2',
    sql`${t.roomColor} IS NULL OR ${t.roomColor} IN ('blue','green','pink','orange','purple','lilac','violet','aqua','ice_blue','burgundy','light_burgundy')`),
  check('community_chat_user_preferences_staff_text_color',
    sql`${t.staffTextColor} IS NULL OR ${t.staffTextColor} IN ('gold','purple','lilac','burgundy','pink','blue','aqua_blue','ice_blue','dark_purple','black','white')`),
  check('community_chat_user_preferences_staff_bubble_color',
    sql`${t.staffBubbleColor} IS NULL OR ${t.staffBubbleColor} IN ('gold','purple','lilac','burgundy','pink','blue','aqua_blue','ice_blue','dark_purple','black')`),
  check('community_chat_user_preferences_staff_name_color',
    sql`${t.staffNameColor} IS NULL OR ${t.staffNameColor} IN ('gold','purple','lilac','burgundy','pink','blue','aqua_blue','ice_blue','dark_purple','black','white')`),
]);

export const insertCommunityChatUploadSchema = createInsertSchema(communityChatUploads);
export const insertCommunityChatMessageSchema = createInsertSchema(communityChatMessages);
export const insertCommunityChatMuteSchema = createInsertSchema(communityChatMutes);
export const insertCommunityChatSettingsSchema = createInsertSchema(communityChatSettings);
export const insertCommunityChatUserPreferenceSchema = createInsertSchema(communityChatUserPreferences);

export type CommunityChatUploadRow = typeof communityChatUploads.$inferSelect;
export type CommunityChatMessageRow = typeof communityChatMessages.$inferSelect;
export type CommunityChatMuteRow = typeof communityChatMutes.$inferSelect;
export type CommunityChatSettingsRow = typeof communityChatSettings.$inferSelect;
export type CommunityChatUserPreferenceRow = typeof communityChatUserPreferences.$inferSelect;
