import { spawnSync } from 'node:child_process';

if (
  process.env.NODE_ENV === 'production'
  || process.env.REPLIT_DEPLOYMENT === '1'
  || !process.env.REPLIT_DEV_DOMAIN
) {
  throw new Error('Bot moderation schema push is restricted to the Replit development database. Use Publish for managed production.');
}

const result = spawnSync(
  'pnpm',
  ['exec', 'drizzle-kit', 'push', '--config', './drizzle.ai-bot-moderation.config.ts', '--verbose'],
  { stdio: 'inherit', env: process.env },
);

if (result.error) throw result.error;
if (result.signal) {
  console.error(`Bot moderation schema push stopped by signal ${result.signal}.`);
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}
