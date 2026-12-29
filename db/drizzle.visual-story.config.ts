import { defineConfig } from 'drizzle-kit';
import path from 'node:path';

if (
  process.env.NODE_ENV === 'production'
  || process.env.REPLIT_DEPLOYMENT === '1'
  || !process.env.REPLIT_DEV_DOMAIN
) {
  throw new Error('Visual Story schema push is restricted to the Replit development database.');
}

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required for the development schema push.');
}

export default defineConfig({
  schema: path.join(__dirname, './src/schema/visual-story-push.ts'),
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL },
  tablesFilter: [
    'community_chat_payment_requests',
    'authored_books',
    'visual_story_media',
    'visual_story_books',
    'visual_story_chapters',
    'visual_story_scenes',
    'visual_story_scene_likes',
    'visual_story_scene_comments',
    'visual_story_comment_reactions',
    'visual_story_chapter_reads',
    'visual_story_chapter_requests',
    'visual_story_chapter_saves',
    'visual_story_payments',
    'visual_story_creator_access',
    'visual_story_book_access',
    'visual_story_settings',
    'visual_story_admin_events',
    'social_notifications',
  ],
  verbose: true,
});
