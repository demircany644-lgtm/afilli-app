import { defineConfig } from 'drizzle-kit';
import path from 'node:path';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL, ensure the database is provisioned');

export default defineConfig({
  schema: path.join(__dirname, './src/schema/push-notifications-push.ts'),
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL },
  tablesFilter: [
    'push_subscriptions', 'push_notification_preferences', 'push_notification_events',
    'push_notification_deliveries', 'push_provider_settings',
    'conversation_push_mutes', 'push_notification_broadcasts',
  ],
});
