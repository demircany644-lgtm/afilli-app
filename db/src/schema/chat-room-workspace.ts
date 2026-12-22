import { sql } from 'drizzle-orm';
import { AnyPgColumn, pgTable, text, uuid, timestamp, index, uniqueIndex, check, primaryKey, bigserial } from 'drizzle-orm/pg-core';
import { createInsertSchema } from 'drizzle-zod';
import { communityChatRooms, communityChatUploads } from './community-chat';
import { communityUsers } from './community';

export const chatRoomPresence = pgTable('chat_room_presence', {
  roomId: uuid('room_id').notNull().references(() => communityChatRooms.id),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  connectionId: uuid('connection_id').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  typingUntil: timestamp('typing_until', { withTimezone: true }),
  typingStartedAt: timestamp('typing_started_at', { withTimezone: true }),
}, t => [primaryKey({ columns: [t.roomId, t.userId, t.connectionId] }), index('chat_room_presence_active').on(t.roomId, t.expiresAt)]);

export const chatRoomBans = pgTable('chat_room_bans', {
  id: uuid('id').primaryKey().defaultRandom(),
  roomId: uuid('room_id').notNull().references(() => communityChatRooms.id),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  actorId: text('actor_id').notNull(), actorName: text('actor_name').notNull(),
  reason: text('reason').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedBy: text('revoked_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [uniqueIndex('chat_room_bans_one_open').on(t.roomId, t.userId).where(sql`${t.revokedAt} IS NULL`),
  index('chat_room_bans_history').on(t.roomId, t.createdAt)]);

export const chatRoomThemes = pgTable('chat_room_themes', {
  roomId: uuid('room_id').primaryKey().references(() => communityChatRooms.id),
  backgroundColor: text('background_color').notNull().default('#808080'),
  backgroundUploadId: uuid('background_upload_id').references(() => communityChatUploads.id),
  updatedBy: text('updated_by').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [check('chat_room_theme_color', sql`${t.backgroundColor} ~ '^#[0-9A-Fa-f]{6}$'`)]);

export const chatRoomPrivateMessages = pgTable('chat_room_private_messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  sequence: bigserial('sequence', { mode: 'bigint' }).notNull(),
  roomId: uuid('room_id').notNull().references(() => communityChatRooms.id),
  senderId: text('sender_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  recipientId: text('recipient_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  clientId: uuid('client_id').notNull(),
  body: text('body').notNull(),
  replyToId: uuid('reply_to_id').references((): AnyPgColumn => chatRoomPrivateMessages.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  readAt: timestamp('read_at', { withTimezone: true }).defaultNow(),
}, t => [uniqueIndex('chat_room_private_retry').on(t.roomId, t.senderId, t.clientId),
  index('chat_room_private_pair').on(t.roomId, t.senderId, t.recipientId, t.sequence),
  index('chat_room_private_recipient').on(t.roomId, t.recipientId, t.senderId, t.sequence),
  index('chat_room_private_reply_target').on(t.replyToId),
  index('chat_room_private_unread').on(t.roomId, t.recipientId, t.senderId, t.sequence).where(sql`${t.readAt} IS NULL`),
  check('chat_room_private_body', sql`length(trim(${t.body})) BETWEEN 1 AND 4000`),
  check('chat_room_private_not_self', sql`${t.senderId} <> ${t.recipientId}`)]);
export const insertChatRoomPrivateMessageSchema = createInsertSchema(chatRoomPrivateMessages).omit({ id: true, sequence: true, createdAt: true });
