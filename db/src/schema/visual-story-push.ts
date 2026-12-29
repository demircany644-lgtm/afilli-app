import { pgSequence } from 'drizzle-orm/pg-core';

export {
  authoredBooks,
} from './community';
export {
  visualStoryMedia,
  visualStoryBooks,
  visualStoryChapters,
  visualStoryScenes,
  visualStorySceneLikes,
  visualStorySceneComments,
  visualStoryCommentReactions,
  visualStoryChapterReads,
  visualStoryChapterRequests,
  visualStoryChapterSaves,
  visualStoryPayments,
  visualStoryCreatorAccess,
  visualStoryBookAccess,
  visualStorySettings,
  visualStoryAdminEvents,
} from './visual-story';
export { communityChatPaymentRequests } from './community-chat-memberships';
export { socialNotifications } from './social';

// Keep sequences outside this focused push's table scope visible to Drizzle.
export const communityChatMessagesChangeSequence = pgSequence('community_chat_messages_change_sequence_seq');
export const communityChatMessagesSequence = pgSequence('community_chat_messages_sequence_seq');
export const directMessagesSequence = pgSequence('direct_messages_sequence_seq');
export const directMessageChangeSequence = pgSequence('direct_message_change_seq');
export const readerCommentEventsIdSequence = pgSequence('reader_comment_events_id_seq');
export const videoModerationAuditIdSequence = pgSequence('video_moderation_audit_id_seq');
export const chatRoomPrivateMessagesSequence = pgSequence('chat_room_private_messages_sequence_seq');
