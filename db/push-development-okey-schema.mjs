import { spawnSync } from 'node:child_process';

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

const result = spawnSync(
  'pnpm',
  ['exec', 'drizzle-kit', 'push', '--config', './drizzle.okey.config.ts', '--verbose', ...process.argv.slice(2)],
  { stdio: 'inherit', env: process.env },
);

if (result.error) throw result.error;
if (result.signal) {
  console.error(`Okey schema push stopped by signal ${result.signal}.`);
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}
