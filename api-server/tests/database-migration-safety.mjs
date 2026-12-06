import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { assertDevelopmentDatabaseTarget } from '../tools/development-db-guard.ts';

test('development database guard rejects production and missing development context', () => {
  assert.throws(
    () => assertDevelopmentDatabaseTarget('test setup', { NODE_ENV: 'production', REPLIT_DEV_DOMAIN: 'dev.example' }),
    /restricted to the Replit development database/,
  );
  assert.throws(
    () => assertDevelopmentDatabaseTarget('test setup', { NODE_ENV: 'development', REPLIT_DEV_DOMAIN: 'dev.example', REPLIT_DEPLOYMENT: '1' }),
    /restricted to the Replit development database/,
  );
  assert.throws(
    () => assertDevelopmentDatabaseTarget('test setup', { NODE_ENV: 'development' }),
    /restricted to the Replit development database/,
  );
  assert.doesNotThrow(
    () => assertDevelopmentDatabaseTarget('test setup', { NODE_ENV: 'development', REPLIT_DEV_DOMAIN: 'dev.example' }),
  );
});

test('every schema setup runner uses the same production-blocking guard', async () => {
  const toolsDir = new URL('../tools/', import.meta.url);
  const files = await readdir(toolsDir);
  const runners = files.filter((file) => file.startsWith('apply-') && file.endsWith('.ts'));
  assert.ok(runners.length > 0, 'Expected schema setup runners to audit.');

  for (const runner of runners) {
    const source = await readFile(new URL(runner, toolsDir), 'utf8');
    assert.match(source, /assertDevelopmentDatabaseTarget\(/, `${runner} must guard its database target.`);
    assert.match(source, /development-db-guard/, `${runner} must use the shared guard.`);
  }
});

test('database setup SQL contains no table/data deletion commands', async () => {
  const toolsDir = new URL('../tools/', import.meta.url);
  const files = (await readdir(toolsDir)).filter((file) => file.endsWith('.sql'));
  assert.ok(files.length > 0, 'Expected database setup SQL files to audit.');

  for (const file of files) {
    const sql = await readFile(new URL(file, toolsDir), 'utf8');
    assert.doesNotMatch(sql, /(?:^|;)\s*(?:DROP\s+TABLE|TRUNCATE(?:\s+TABLE)?|DELETE\s+FROM)\b/im, `${file} must not delete existing data.`);
  }
});

test('Drizzle package exposes only the non-force development schema push', async () => {
  const packageJson = JSON.parse(await readFile(new URL('../../db/package.json', import.meta.url), 'utf8'));
  assert.equal(packageJson.scripts.push, 'node ./push-development-schema.mjs');
  assert.equal(packageJson.scripts['push-force'], undefined);
  const runner = await readFile(new URL('../../db/push-development-schema.mjs', import.meta.url), 'utf8');
  assert.match(runner, /NODE_ENV === 'production'/);
  assert.match(runner, /REPLIT_DEPLOYMENT === '1'/);
  assert.match(runner, /!process\.env\.REPLIT_DEV_DOMAIN/);
  assert.match(runner, /Use Publish for managed production/);
  assert.doesNotMatch(runner, /--force/);
});
