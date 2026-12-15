import { pgSequence } from 'drizzle-orm/pg-core';

export {
  communityChatMembershipSettings,
  communityChatPaymentEvents,
  communityChatPaymentRequests,
} from './community-chat-memberships';
export { profilePurchasedBadges } from './premium';
export { storeSettings } from './store-orders';
export { directMessageChangeSequence } from './social';

// Keep sequences outside the table filter visible to Drizzle's global sequence diff.
export const communityChatMessagesChangeSequence = pgSequence('community_chat_messages_change_sequence_seq');
export const communityChatMessagesSequence = pgSequence('community_chat_messages_sequence_seq');
export const directMessagesSequence = pgSequence('direct_messages_sequence_seq');
export const readerCommentEventsIdSequence = pgSequence('reader_comment_events_id_seq');
export const videoModerationAuditIdSequence = pgSequence('video_moderation_audit_id_seq');
export const chatRoomPrivateMessagesSequence = pgSequence('chat_room_private_messages_sequence_seq');
