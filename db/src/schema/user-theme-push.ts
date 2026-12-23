import { pgSequence } from 'drizzle-orm/pg-core';

export { communityUsers } from './community';
export { directMessageChangeSequence } from './social';

// Drizzle push inspects all public sequences even when this schema is filtered
// to a single table. Keep every current public sequence visible to the diff.
export const communityChatMessagesChangeSequence = pgSequence('community_chat_messages_change_sequence_seq');
export const communityChatMessagesSequence = pgSequence('community_chat_messages_sequence_seq');
export const directMessagesSequence = pgSequence('direct_messages_sequence_seq');
export const readerCommentEventsIdSequence = pgSequence('reader_comment_events_id_seq');
export const videoModerationAuditIdSequence = pgSequence('video_moderation_audit_id_seq');
export const chatRoomPrivateMessagesSequence = pgSequence('chat_room_private_messages_sequence_seq');
