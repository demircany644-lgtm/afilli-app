import { sql } from 'drizzle-orm';
import {
  pgTable, text, uuid, timestamp, integer, boolean, jsonb, foreignKey, primaryKey,
  uniqueIndex, index, check, type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { authoredBooks, communityUsers } from './community';
import { communityChatPaymentRequests } from './community-chat-memberships';

export const visualStoryMedia = pgTable('visual_story_media', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: text('owner_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  purpose: text('purpose').notNull(),
  contentType: text('content_type').notNull(),
  size: integer('size').notNull(),
  sha256: text('sha256'),
  ready: boolean('ready').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('visual_story_media_owner_created').on(t.ownerId, t.createdAt),
  check('visual_story_media_purpose', sql`${t.purpose} IN ('cover','scene','receipt')`),
  check('visual_story_media_content_type', sql`${t.contentType} IN ('image/jpeg','image/png','image/webp')`),
  check('visual_story_media_size', sql`${t.size} BETWEEN 1 AND 10485760`),
]);

export const visualStoryBooks = pgTable('visual_story_books', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: text('owner_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  title: text('title').notNull().default(''),
  description: text('description').notNull().default(''),
  categories: text('categories').array().notNull().default(sql`'{}'::text[]`),
  coverMediaId: uuid('cover_media_id').references(() => visualStoryMedia.id, { onDelete: 'set null' }),
  status: text('status').notNull().default('draft'),
  moderationHidden: boolean('moderation_hidden').notNull().default(false),
  revision: integer('revision').notNull().default(1),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({
    name: 'visual_story_books_canonical_book_fk',
    columns: [t.id],
    foreignColumns: [authoredBooks.id],
  }).onDelete('cascade'),
  index('visual_story_books_owner_updated').on(t.ownerId, t.updatedAt),
  index('visual_story_books_publication').on(t.status, t.publishedAt),
  check('visual_story_books_status', sql`${t.status} IN ('draft','published','unpublished')`),
  check('visual_story_books_title_length', sql`length(${t.title}) <= 120`),
  check('visual_story_books_description_length', sql`length(${t.description}) <= 2000`),
  check('visual_story_books_categories_count', sql`cardinality(${t.categories}) <= 5`),
  check('visual_story_books_revision', sql`${t.revision} >= 1`),
]);

export const visualStoryChapters = pgTable('visual_story_chapters', {
  id: uuid('id').primaryKey().defaultRandom(),
  bookId: uuid('book_id').notNull().references(() => visualStoryBooks.id, { onDelete: 'cascade' }),
  chapterNumber: integer('chapter_number').notNull(),
  title: text('title').notNull().default(''),
  status: text('status').notNull().default('draft'),
  revision: integer('revision').notNull().default(1),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('visual_story_chapters_book_number').on(t.bookId, t.chapterNumber),
  index('visual_story_chapters_book_status').on(t.bookId, t.status, t.chapterNumber),
  check('visual_story_chapters_number', sql`${t.chapterNumber} BETWEEN 1 AND 10000`),
  check('visual_story_chapters_status', sql`${t.status} IN ('draft','published')`),
  check('visual_story_chapters_title_length', sql`length(${t.title}) <= 120`),
  check('visual_story_chapters_revision', sql`${t.revision} >= 1`),
]);

export const visualStoryScenes = pgTable('visual_story_scenes', {
  id: uuid('id').primaryKey().defaultRandom(),
  chapterId: uuid('chapter_id').notNull().references(() => visualStoryChapters.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
  sortOrder: integer('sort_order'),
  title: text('title').notNull().default(''),
  description: text('description').notNull().default(''),
  body: text('body').notNull().default(''),
  mediaId: uuid('media_id').references(() => visualStoryMedia.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('visual_story_scenes_chapter_position').on(t.chapterId, t.position),
  index('visual_story_scenes_chapter_order').on(t.chapterId, t.sortOrder),
  index('visual_story_scenes_media').on(t.mediaId),
  check('visual_story_scenes_position', sql`${t.position} BETWEEN 1 AND 8`),
  check('visual_story_scenes_sort_order', sql`${t.sortOrder} IS NULL OR ${t.sortOrder} BETWEEN 1 AND 8`),
  check('visual_story_scenes_title_length', sql`length(${t.title}) <= 120`),
  check('visual_story_scenes_description_length', sql`length(${t.description}) <= 500`),
  check('visual_story_scenes_body_length_v2', sql`length(${t.body}) <= 20000`),
]);

export const visualStorySceneLikes = pgTable('visual_story_scene_likes', {
  sceneId: uuid('scene_id').notNull().references(() => visualStoryScenes.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.sceneId, t.userId] }),
  index('visual_story_scene_likes_user').on(t.userId, t.createdAt),
]);

export const visualStorySceneComments = pgTable('visual_story_scene_comments', {
  id: uuid('id').primaryKey().defaultRandom(),
  sceneId: uuid('scene_id').notNull().references(() => visualStoryScenes.id, { onDelete: 'cascade' }),
  authorId: text('author_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  clientId: uuid('client_id').notNull(),
  parentId: uuid('parent_id'),
  body: text('body').notNull(),
  moderationHidden: boolean('moderation_hidden').notNull().default(false),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('visual_story_scene_comments_client').on(t.authorId, t.clientId),
  index('visual_story_scene_comments_scene').on(t.sceneId, t.createdAt, t.id),
  index('visual_story_scene_comments_parent').on(t.parentId, t.createdAt, t.id),
  foreignKey({
    name: 'visual_story_scene_comments_parent_id_visual_story_scene_commen',
    columns: [t.parentId],
    foreignColumns: [t.id],
  }).onDelete('cascade'),
  check('visual_story_scene_comments_body_length', sql`length(trim(${t.body})) BETWEEN 1 AND 1000 OR ${t.deletedAt} IS NOT NULL`),
]);

export const visualStoryCommentReactions = pgTable('visual_story_comment_reactions', {
  commentId: uuid('comment_id').notNull(),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  reaction: text('reaction').notNull(),
}, (t) => [
  primaryKey({ columns: [t.commentId, t.userId, t.reaction] }),
  foreignKey({
    name: 'visual_story_comment_reactions_comment_id_visual_story_scene_co',
    columns: [t.commentId],
    foreignColumns: [visualStorySceneComments.id],
  }).onDelete('cascade'),
  check('visual_story_comment_reaction_value', sql`${t.reaction} IN ('❤️','😍','😂','😮','😢','👏','📖','👍')`),
]);

export const visualStoryChapterReads = pgTable('visual_story_chapter_reads', {
  chapterId: uuid('chapter_id').notNull(),
  readerId: text('reader_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.chapterId, t.readerId] }),
  index('visual_story_chapter_reads_reader').on(t.readerId, t.createdAt),
  foreignKey({
    name: 'visual_story_chapter_reads_chapter_id_visual_story_chapters_id_',
    columns: [t.chapterId],
    foreignColumns: [visualStoryChapters.id],
  }).onDelete('cascade'),
]);

export const visualStoryChapterRequests = pgTable('visual_story_chapter_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  bookId: uuid('book_id').notNull().references(() => visualStoryBooks.id, { onDelete: 'cascade' }),
  requesterId: text('requester_id').notNull(),
  clientId: uuid('client_id').notNull(),
  requestedChapters: integer('requested_chapters').notNull(),
  note: text('note').notNull().default(''),
  status: text('status').notNull().default('pending'),
  offeredChapters: integer('offered_chapters'),
  offeredPriceTry: integer('offered_price_try'),
  offerExpiresAt: timestamp('offer_expires_at', { withTimezone: true }),
  decisionReason: text('decision_reason'),
  decidedBy: text('decided_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
}, (t) => [
  uniqueIndex('visual_story_chapter_requests_client').on(t.requesterId, t.clientId),
  index('visual_story_chapter_requests_queue').on(t.status, t.createdAt, t.id),
  index('visual_story_chapter_requests_book').on(t.bookId, t.requesterId, t.createdAt),
  uniqueIndex('visual_story_chapter_requests_one_open').on(t.bookId, t.requesterId)
    .where(sql`${t.status} IN ('pending','offered','awaiting_payment','under_review')`),
  foreignKey({
    name: 'visual_story_chapter_requests_requester_id_community_users_id_f',
    columns: [t.requesterId],
    foreignColumns: [communityUsers.id],
  }).onDelete('cascade'),
  check('visual_story_chapter_requests_count', sql`${t.requestedChapters} >= 5 AND ${t.requestedChapters} <= 1000 AND ${t.requestedChapters} % 5 = 0`),
  check('visual_story_chapter_requests_note_length', sql`length(${t.note}) <= 500`),
  check('visual_story_chapter_requests_status', sql`${t.status} IN ('pending','offered','awaiting_payment','under_review','approved','rejected','cancelled','expired')`),
  check('visual_story_chapter_requests_offer', sql`(${t.offeredChapters} IS NULL AND ${t.offeredPriceTry} IS NULL) OR (${t.offeredChapters} >= 5 AND ${t.offeredChapters} <= 1000 AND ${t.offeredChapters} % 5 = 0 AND (${t.offeredPriceTry} >= 1 AND ${t.offeredPriceTry} <= 1000000))`),
]);

export const visualStoryChapterSaves = pgTable('visual_story_chapter_saves', {
  chapterId: uuid('chapter_id').notNull(),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  saveId: uuid('save_id').notNull(),
  payloadHash: text('payload_hash').notNull(),
  revision: integer('revision').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.chapterId, t.saveId] }),
  index('visual_story_chapter_saves_created').on(t.createdAt),
  foreignKey({
    name: 'visual_story_chapter_saves_chapter_id_visual_story_chapters_id_',
    columns: [t.chapterId],
    foreignColumns: [visualStoryChapters.id],
  }).onDelete('cascade'),
]);

export const visualStoryPayments = pgTable('visual_story_payments', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  clientId: uuid('client_id').notNull(),
  purpose: text('purpose').notNull(),
  bookId: uuid('book_id').references(() => visualStoryBooks.id, { onDelete: 'set null' }),
  requestId: uuid('request_id'),
  amountTry: integer('amount_try').notNull(),
  bankName: text('bank_name').notNull(),
  iban: text('iban').notNull(),
  payeeName: text('payee_name').notNull(),
  paymentDescription: text('payment_description').notNull(),
  referenceCode: text('reference_code').notNull(),
  paymentDate: text('payment_date'),
  bankReference: text('bank_reference'),
  receiptMediaId: uuid('receipt_media_id').references(() => visualStoryMedia.id, { onDelete: 'set null' }),
  receiptSha256: text('receipt_sha256'),
  status: text('status').notNull().default('awaiting_payment'),
  decisionReason: text('decision_reason'),
  decidedBy: text('decided_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
}, (t) => [
  uniqueIndex('visual_story_payment_client').on(t.userId, t.clientId),
  uniqueIndex('visual_story_payment_reference').on(t.referenceCode),
  uniqueIndex('visual_story_payment_bank_reference').on(sql`lower(${t.bankReference})`)
    .where(sql`${t.bankReference} IS NOT NULL`),
  uniqueIndex('visual_story_payment_receipt_hash').on(t.receiptSha256).where(sql`${t.receiptSha256} IS NOT NULL`),
  uniqueIndex('visual_story_payment_open_access').on(t.userId)
    .where(sql`${t.purpose} = 'creator_access' AND ${t.status} IN ('awaiting_payment','awaiting_receipt','under_review')`),
  uniqueIndex('visual_story_payment_request').on(t.requestId).where(sql`${t.requestId} IS NOT NULL`),
  index('visual_story_payment_queue').on(t.status, t.createdAt, t.id),
  foreignKey({
    name: 'visual_story_payments_request_id_visual_story_chapter_requests_',
    columns: [t.requestId],
    foreignColumns: [visualStoryChapterRequests.id],
  }).onDelete('set null'),
  check('visual_story_payment_purpose', sql`${t.purpose} IN ('creator_access','book_unlock')`),
  check('visual_story_payment_amount', sql`${t.amountTry} BETWEEN 1 AND 1000000`),
  check('visual_story_payment_status', sql`${t.status} IN ('awaiting_payment','awaiting_receipt','under_review','approved','rejected')`),
  check('visual_story_payment_bank_reference_length', sql`${t.bankReference} IS NULL OR length(trim(${t.bankReference})) BETWEEN 1 AND 120`),
  check('visual_story_payment_decision_reason_length', sql`${t.decisionReason} IS NULL OR length(${t.decisionReason}) <= 300`),
  check('visual_story_payment_target', sql`(${t.purpose} = 'creator_access' AND ${t.bookId} IS NULL AND ${t.requestId} IS NULL) OR (${t.purpose} = 'book_unlock' AND ${t.bookId} IS NOT NULL AND ${t.requestId} IS NOT NULL)`),
]);

export const visualStoryCreatorAccess = pgTable('visual_story_creator_access', {
  userId: text('user_id').primaryKey().references(() => communityUsers.id, { onDelete: 'cascade' }),
  paymentId: uuid('payment_id').unique(),
  paymentRequestId: uuid('payment_request_id').unique(),
  grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({
    name: 'visual_story_creator_access_payment_id_visual_story_payments_id',
    columns: [t.paymentId],
    foreignColumns: [visualStoryPayments.id],
  }),
  foreignKey({
    name: 'visual_story_creator_access_payment_request_id_community_chat_p',
    columns: [t.paymentRequestId],
    foreignColumns: [communityChatPaymentRequests.id],
  }),
  check('visual_story_creator_access_payment_source', sql`(${t.paymentId} IS NOT NULL) <> (${t.paymentRequestId} IS NOT NULL)`),
]);

export const visualStoryBookAccess = pgTable('visual_story_book_access', {
  bookId: uuid('book_id').notNull().references(() => visualStoryBooks.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  paymentId: uuid('payment_id').unique().references(() => visualStoryPayments.id),
  paymentRequestId: uuid('payment_request_id').unique(),
  grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.bookId, t.userId] }),
  index('visual_story_book_access_user').on(t.userId, t.grantedAt),
  foreignKey({
    name: 'visual_story_book_access_payment_request_id_community_chat_paym',
    columns: [t.paymentRequestId],
    foreignColumns: [communityChatPaymentRequests.id],
  }),
  check('visual_story_book_access_payment_source', sql`(${t.paymentId} IS NOT NULL) <> (${t.paymentRequestId} IS NOT NULL)`),
]);

export const visualStorySettings = pgTable('visual_story_settings', {
  id: boolean('id').primaryKey().notNull().default(true),
  creatorAccessPriceTry: integer('creator_access_price_try'),
  accessEnabled: boolean('access_enabled').notNull().default(false),
  chapterRequestsEnabled: boolean('chapter_requests_enabled').notNull().default(true),
  updatedBy: text('updated_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('visual_story_settings_singleton', sql`${t.id} = true`),
  check('visual_story_settings_price', sql`${t.creatorAccessPriceTry} IS NULL OR ${t.creatorAccessPriceTry} BETWEEN 1 AND 1000000`),
]);

export const visualStoryAdminEvents = pgTable('visual_story_admin_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  actorId: text('actor_id').notNull().references(() => communityUsers.id),
  action: text('action').notNull(),
  targetType: text('target_type').notNull(),
  targetId: text('target_id').notNull(),
  reason: text('reason').notNull().default(''),
  details: jsonb('details').notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('visual_story_admin_events_created').on(t.createdAt, t.id),
  check('visual_story_admin_events_action', sql`${t.action} IN ('settings_updated','payment_approved','payment_rejected','offer_created','request_rejected','content_hidden','content_restored')`),
  check('visual_story_admin_events_reason_length', sql`length(${t.reason}) <= 300`),
]);
