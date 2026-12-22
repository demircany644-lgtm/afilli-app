import { defineConfig } from 'drizzle-kit';
import path from 'node:path';

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL, ensure the database is provisioned');
}

export default defineConfig({
  schema: path.join(__dirname, './src/schema/auth-email-change-push.ts'),
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL },
  tablesFilter: ['afilli_auth_codes'],
});
