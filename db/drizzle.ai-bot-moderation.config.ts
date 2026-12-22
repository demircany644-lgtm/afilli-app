import { defineConfig } from 'drizzle-kit';
import path from 'node:path';

if (
  process.env.NODE_ENV === 'production'
  || process.env.REPLIT_DEPLOYMENT === '1'
  || !process.env.REPLIT_DEV_DOMAIN
) {
  throw new Error('Bot moderation schema push is restricted to the Replit development database.');
}

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required for the development schema check.');
}

export default defineConfig({
  schema: path.join(__dirname, './src/schema/ai-bot-moderation-push.ts'),
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL },
  tablesFilter: ['community_chat_term_violations', 'ai_bot_requests', 'ai_bot_daily_word_usage'],
  verbose: true,
  strict: true,
});
