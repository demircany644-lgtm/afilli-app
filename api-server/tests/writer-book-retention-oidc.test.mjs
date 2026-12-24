import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import express from 'express';
import { test } from 'node:test';
import { verifyGitHubActionsToken } from '../src/lib/github-actions-oidc.ts';
import writerBookRetentionRouter from '../src/routes/writer-book-retention.ts';

const now = 1_900_000_000;
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const claims = {
  iss: 'https://token.actions.githubusercontent.com',
  aud: 'afilli-writer-book-retention',
  sub: 'repo:demircany644-lgtm/afilli-app:ref:refs/heads/main',
  repository: 'demircany644-lgtm/afilli-app',
  repository_owner: 'demircany644-lgtm',
  ref: 'refs/heads/main',
  workflow_ref: 'demircany644-lgtm/afilli-app/.github/workflows/writer-book-retention.yml@refs/heads/main',
  event_name: 'schedule',
  iat: now - 10,
  nbf: now - 10,
  exp: now + 300,
};

function jwt(payload = claims, key = privateKey) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = `${encode({ alg: 'RS256', typ: 'JWT', kid: 'test-key' })}.${encode(payload)}`;
  return `${input}.${sign('RSA-SHA256', Buffer.from(input), key).toString('base64url')}`;
}

const verify = token => verifyGitHubActionsToken(token, {
  now,
  resolveSigningKey: async kid => {
    assert.equal(kid, 'test-key');
    return publicKey;
  },
});

test('GitHub Actions OIDC accepts only the designated repository workflow', async () => {
  await assert.doesNotReject(verify(jwt()));
  for (const [claim, changed] of [
    ['repository', { repository: 'attacker/other' }],
    ['repository owner', { repository_owner: 'attacker' }],
    ['branch', { ref: 'refs/heads/feature' }],
    ['workflow file', { workflow_ref: 'demircany644-lgtm/afilli-app/.github/workflows/other.yml@refs/heads/main' }],
    ['audience', { aud: 'other-audience' }],
    ['event', { event_name: 'push' }],
    ['expiry', { exp: now - 1 }],
    ['token age', { iat: now - 601 }],
  ]) {
    await assert.rejects(verify(jwt({ ...claims, ...changed })), undefined, `rejects incorrect ${claim}`);
  }
  await assert.rejects(verify(jwt(claims, generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey)),
    'a valid claim set signed by another key is rejected');
  await assert.rejects(verify('not-a-jwt'));
});

test('retention endpoint refuses unauthenticated and malformed requests without touching the database', async () => {
  const app = express();
  app.use(express.json());
  app.use(writerBookRetentionRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    for (const authorization of [undefined, 'Bearer not-a-jwt']) {
      const response = await fetch(`http://127.0.0.1:${address.port}/internal/maintenance/writer-book-deletions`, {
        method: 'POST',
        headers: authorization ? { Authorization: authorization } : {},
      });
      assert.equal(response.status, 401);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('hourly workflow uses OIDC and waits safely when the production endpoint is not published', async () => {
  const workflow = await readFile(new URL('../../../.github/workflows/writer-book-retention.yml', import.meta.url), 'utf8');
  assert.match(workflow, /cron: '17 \* \* \* \*'/);
  assert.match(workflow, /id-token: write/);
  assert.match(workflow, /core\.getIDToken\('afilli-writer-book-retention'\)/);
  assert.match(workflow, /vars\.WRITER_BOOK_RETENTION_ENABLED == 'true'/);
  assert.match(workflow, /response\.status === 404/);
  assert.match(workflow, /retentionDays !== 15/);
});
