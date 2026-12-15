import { defineConfig } from 'drizzle-kit';
import path from 'node:path';

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL, ensure the database is provisioned');
}

export default defineConfig({
  schema: path.join(__dirname, './src/schema/profile-purchase-push.ts'),
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL },
  tablesFilter: [
    'community_chat_membership_settings',
    'community_chat_payment_events',
    'community_chat_payment_requests',
    'profile_purchased_badges',
    'store_settings',
  ],
});
