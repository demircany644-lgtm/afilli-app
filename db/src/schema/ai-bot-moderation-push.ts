import { pgSequence } from 'drizzle-orm/pg-core';

export { communityChatTermViolations } from './community-chat';
export { aiBotRequests, aiBotDailyWordUsage } from './ai-bot';

// Keep sequences outside the table filter visible to Drizzle's global sequence diff.
export const communityChatMessagesChangeSequence = pgSequence('community_chat_messages_change_sequence_seq');
export const communityChatMessagesSequence = pgSequence('community_chat_messages_sequence_seq');
export const directMessagesSequence = pgSequence('direct_messages_sequence_seq');
export const directMessageChangeSequence = pgSequence('direct_message_change_seq');
export const readerCommentEventsIdSequence = pgSequence('reader_comment_events_id_seq');
export const videoModerationAuditIdSequence = pgSequence('video_moderation_audit_id_seq');
export const chatRoomPrivateMessagesSequence = pgSequence('chat_room_private_messages_sequence_seq');
