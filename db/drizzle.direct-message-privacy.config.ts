import { defineConfig } from 'drizzle-kit';
import path from 'node:path';

if (
  process.env.NODE_ENV === 'production'
  || process.env.REPLIT_DEPLOYMENT === '1'
  || !process.env.REPLIT_DEV_DOMAIN
) {
  throw new Error('Direct-message privacy schema push is restricted to the Replit development database.');
}

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required for the development direct-message privacy schema push.');
}

export default defineConfig({
  schema: path.join(__dirname, './src/schema/direct-message-privacy-push.ts'),
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL },
  tablesFilter: ['direct_message_user_deletions'],
  verbose: true,
});
