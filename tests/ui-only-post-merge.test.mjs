import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../../scripts/post-merge.sh', import.meta.url));

async function simulate(changes, baselineAvailable = true) {
  const dir = await mkdtemp(path.join(tmpdir(), 'afilli-post-merge-test-'));
  try {
    const log = path.join(dir, 'commands');
    await writeFile(path.join(dir, 'pnpm'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$COMMAND_LOG"\n', { mode: 0o755 });
    await writeFile(path.join(dir, 'git'), '#!/bin/sh\nif [ "$1" = "rev-parse" ]; then exit "$BASELINE_EXIT"; fi\nprintf "%s\\n" "$CHANGES"\n', { mode: 0o755 });
    const result = spawnSync('bash', [script], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, COMMAND_LOG: log, CHANGES: changes, BASELINE_EXIT: baselineAvailable ? '0' : '1' },
    });
    assert.equal(result.status, 0, result.stderr);
    return { commands: (await readFile(log, 'utf8')).trim().split('\n'), output: result.stdout };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('UI-only removal skips every database setup command after installing dependencies', async () => {
  const result = await simulate('artifacts/afilli/app/wallet.tsx\nartifacts/afilli/app/(tabs)/profile.tsx\ndocs/afilli-wallet-removal-verification.md\nscripts/post-merge.sh');
  assert.deepEqual(result.commands, ['install --frozen-lockfile']);
  assert.match(result.output, /skipping database setup/);
});

test('backend changes retain the existing setup sequence without touching a real database in this test', async () => {
  const result = await simulate('artifacts/afilli/app/premium.tsx\nlib/db/src/schema/wallet.ts');
  assert.equal(result.commands.length, 11);
  assert.match(result.commands.at(-2), /--filter @workspace\/db run push/);
});

test('missing baseline or empty change list cannot accidentally bypass existing backend setup', async () => {
  assert.equal((await simulate('', true)).commands.length, 10);
  assert.equal((await simulate('artifacts/afilli/app/wallet.tsx', false)).commands.length, 11);
});
