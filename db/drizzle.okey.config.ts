import { defineConfig } from 'drizzle-kit';
import path from 'node:path';

if (
  process.env.NODE_ENV === 'production'
  || process.env.REPLIT_DEPLOYMENT === '1'
  || !process.env.REPLIT_DEV_DOMAIN
) {
  throw new Error('Okey schema push is restricted to the Replit development database.');
}

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required for the development Okey schema push.');
}

export default defineConfig({
  schema: path.join(__dirname, './src/schema/okey-push.ts'),
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL },
  tablesFilter: ['okey_games', 'okey_game_players', 'okey_live_connections', 'okey_player_scores', 'okey_game_rematches', 'okey_game_rematch_responses'],
  verbose: true,
});
