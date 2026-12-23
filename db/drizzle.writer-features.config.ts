import { defineConfig } from 'drizzle-kit';
import path from 'node:path';

if (
  process.env.NODE_ENV === 'production'
  || process.env.REPLIT_DEPLOYMENT === '1'
  || !process.env.REPLIT_DEV_DOMAIN
) {
  throw new Error('Writer feature schema push is restricted to the Replit development database.');
}

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required for the development schema push.');
}

export default defineConfig({
  schema: path.join(__dirname, './src/schema/writer-features-push.ts'),
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL },
  tablesFilter: [
    'authored_books',
    'writer_media_refs',
    'writer_book_series',
    'writer_book_series_books',
    'writer_book_reviews',
    'writer_share_intents',
  ],
  verbose: true,
});
