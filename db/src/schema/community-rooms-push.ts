import { pgSequence } from 'drizzle-orm/pg-core';

export {
  communityChatRooms,
  communityChatRoomRequests,
  communityChatRoomNotices,
  communityChatRoomPaymentSettings,
} from './community-chat';

// The filtered introspection omits the tables that own these sequences. Declaring
// them here keeps Drizzle from treating existing sequences as deletion candidates.
export { directMessageChangeSequence } from './social';
export const communityChatMessagesChangeSequence = pgSequence('community_chat_messages_change_sequence_seq');
export const communityChatMessagesSequence = pgSequence('community_chat_messages_sequence_seq');
export const directMessagesSequence = pgSequence('direct_messages_sequence_seq');
export const chatRoomPrivateMessagesSequence = pgSequence('chat_room_private_messages_sequence_seq');
export const readerCommentEventsIdSequence = pgSequence('reader_comment_events_id_seq');
export const videoModerationAuditIdSequence = pgSequence('video_moderation_audit_id_seq');
