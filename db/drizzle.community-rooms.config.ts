import { defineConfig } from 'drizzle-kit';
import path from 'node:path';

if (
  process.env.NODE_ENV === 'production'
  || process.env.REPLIT_DEPLOYMENT === '1'
  || !process.env.REPLIT_DEV_DOMAIN
) {
  throw new Error('Community-room schema push is restricted to the Replit development database.');
}

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required for the development schema check.');
}

export default defineConfig({
  schema: path.join(__dirname, './src/schema/community-rooms-push.ts'),
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL },
  tablesFilter: [
    'community_chat_rooms',
    'community_chat_room_requests',
    'community_chat_room_notices',
    'community_chat_room_payment_settings',
  ],
  verbose: true,
  strict: true,
});
