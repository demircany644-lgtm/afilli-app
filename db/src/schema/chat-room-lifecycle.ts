import { sql } from 'drizzle-orm';
import { check, foreignKey, index, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { createInsertSchema } from 'drizzle-zod';
import { communityChatRooms } from './community-chat';

export const chatRoomLifecycleRequests = pgTable('chat_room_lifecycle_requests', {
  actorId: text('actor_id').notNull(),
  clientId: uuid('client_id').notNull(),
  roomId: uuid('room_id').notNull(),
  action: text('action').notNull(),
  reason: text('reason').notNull().default(''),
  result: jsonb('result').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  primaryKey({ name: 'chat_room_lifecycle_requests_actor_id_client_id_pk', columns: [t.actorId, t.clientId] }),
  foreignKey({ name: 'chat_room_lifecycle_requests_room_fk', columns: [t.roomId], foreignColumns: [communityChatRooms.id] }).onDelete('cascade'),
  index('chat_room_lifecycle_requests_room').on(t.roomId),
  check('chat_room_lifecycle_requests_action', sql`${t.action} IN ('close','reopen','archive')`),
  check('chat_room_lifecycle_requests_reason', sql`length(${t.reason}) <= 300`),
]);
export const insertChatRoomLifecycleRequestSchema = createInsertSchema(chatRoomLifecycleRequests);
export type ChatRoomLifecycleRequest = typeof chatRoomLifecycleRequests.$inferSelect;
export type InsertChatRoomLifecycleRequest = typeof chatRoomLifecycleRequests.$inferInsert;
