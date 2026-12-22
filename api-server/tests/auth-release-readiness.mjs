import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'esbuild';
import { pool } from '@workspace/db';
import { authCodes } from '../../db/src/schema/auth.ts';
import { assertAuthSchemaReady, emailChangeSchemaReady } from '../src/lib/auth-schema.ts';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1') {
  throw new Error('Run readiness tests locally, never in a deployment');
}
after(() => pool.end());

test('schema readiness uses metadata SELECTs only and requires typed auth and session-binding columns', async () => {
  let calls = 0;
  await assertAuthSchemaReady({ query: async sql => {
    calls++;
    assert.match(sql, /^SELECT\b/);
    assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|TRUNCATE|COPY)\b/i);
    for (const name of ['afilli_auth_accounts', 'afilli_auth_sessions', 'afilli_auth_codes',
      'afilli_auth_limits', 'afilli_auth_migration']) assert.ok(sql.includes(name));
    assert.match(sql, /column_name='purpose'/);
    assert.match(sql, /data_type='text'/);
    assert.match(sql, /is_nullable='NO'/);
    assert.match(sql, /column_name='source_session_hash'/);
    assert.match(sql, /column_name='parent_session_hash'/);
    return { rows: [{ tables_ready: true, purpose_ready: true, source_binding_ready: true, parent_binding_ready: true }] };
  } });
  assert.equal(calls, 1);
});

test('missing schema, missing purpose, and ambiguous readiness all block release', async () => {
  for (const rows of [
    [], [{ tables_ready: false, purpose_ready: true }],
    [{ tables_ready: true, purpose_ready: false, source_binding_ready: true, parent_binding_ready: true }],
    [{ tables_ready: true, purpose_ready: true, source_binding_ready: false, parent_binding_ready: true }],
    [{ tables_ready: true, purpose_ready: true, source_binding_ready: true, parent_binding_ready: false }],
    [{ tables_ready: true }], [{ tables_ready: true, purpose_ready: null }],
  ]) {
    await assert.rejects(assertAuthSchemaReady({ query: async () => ({ rows }) }),
      /Authentication release blocked:.*source_session_hash.*parent_session_hash/);
  }
});

test('email change readiness is a read-only feature gate isolated from service startup', async () => {
  let sql = '';
  const ready = await emailChangeSchemaReady({ query: async value => {
    sql = value;
    assert.match(value, /^SELECT\b/);
    assert.doesNotMatch(value, /\b(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|TRUNCATE|COPY)\b/i);
    return { rows: [{ ready: true }] };
  } });
  assert.equal(ready, true);
  assert.match(sql, /column_name='target_email'/);
  assert.match(sql, /afilli_auth_codes_purpose_check_v3/);
  assert.match(sql, /afilli_auth_codes_target_email_check/);
  assert.match(sql, /NOT EXISTS/);
  assert.match(sql, /afilli_auth_codes_purpose_check_v2/);
  assert.equal(await emailChangeSchemaReady({ query: async () => ({ rows: [{ ready: false }] }) }), false);
});

test('database lookup failure is not treated as a ready schema', async () => {
  await assert.rejects(assertAuthSchemaReady({ query: async () => {
    throw new Error('Synthetic metadata lookup failure');
  } }), /Synthetic metadata lookup failure/);
});

test('local PostgreSQL has the required schema; this check never mutates it', async () => {
  await assertAuthSchemaReady();
  assert.equal(await emailChangeSchemaReady(), true, 'the development database has the additive email-change schema');
});

test('ORM preserves password reset as the default purpose for pre-existing codes', () => {
  assert.equal(authCodes.purpose.notNull, true);
  assert.equal(authCodes.purpose.default, 'password_reset');
  assert.equal(authCodes.targetEmail.notNull, false);
});

// Exercise the real production startup function with an isolated module loader:
// no environment secrets, mail service, legacy provider or live database needed.
const releaseSource = readFileSync(new URL('../src/lib/auth-release.ts', import.meta.url), 'utf8');
const compiledRelease = transformSync(releaseSource, { loader: 'ts', format: 'cjs' }).code;
function releaseHarness({ mode = 'production', mailReady = true, schemaReady = true,
  senderReady = true, users = true, migrated = true, unmapped = false, systemBot = false } = {}) {
  const calls = [];
  const dependencies = {
    '@workspace/db': { pool: { query: async (sql, params) => {
      calls.push('query');
      assert.match(sql, /^SELECT\b/);
      assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|TRUNCATE)\b/i);
      if (sql.includes('afilli_auth_migration')) return { rowCount: migrated ? 1 : 0 };
      if (sql.includes('LEFT JOIN')) {
        assert.match(sql, /a\.user_id IS NULL AND u\.id <> \$1/);
        assert.equal(params?.[0], 'afilli_system_bot');
        return { rowCount: unmapped || (systemBot && !sql.includes('u.id <> $1')) ? 1 : 0 };
      }
      if (sql.includes('FROM community_users WHERE')) {
        assert.match(sql, /WHERE id <> \$1 LIMIT 1/);
        assert.equal(params?.[0], 'afilli_system_bot');
        return { rowCount: users ? 1 : 0 };
      }
      throw new Error('Unexpected readiness query');
    } } },
    './afilli-bot-identity': { AFILLI_BOT_ID: 'afilli_system_bot' },
    './auth-schema': { assertAuthSchemaReady: async () => {
      calls.push('schema');
      if (!schemaReady) throw new Error('Synthetic schema blocked');
    } },
    './auth-mail': {
      authMailReady: () => { calls.push('mail-config'); return mailReady; },
      verifyAuthMailSender: async () => {
        calls.push('sender');
        if (!senderReady) throw new Error('Synthetic sender blocked');
      },
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(compiledRelease, { module, exports: module.exports,
    process: { env: { NODE_ENV: mode } },
    require: name => {
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected import: ${name}`);
      return dependencies[name];
    },
  });
  return { run: module.exports.assertAuthReleaseReady, calls };
}

test('development startup does not probe production readiness or send mail', async () => {
  const h = releaseHarness({ mode: 'development' });
  await h.run();
  assert.deepEqual(h.calls, []);
});

test('missing mail configuration keeps the existing production release gate', async () => {
  const h = releaseHarness({ mailReady: false });
  await assert.rejects(h.run, /verified password-email sender/);
  assert.deepEqual(h.calls, ['mail-config']);
});

test('incompatible schema blocks startup before any provider request or account lookup', async () => {
  const h = releaseHarness({ schemaReady: false });
  await assert.rejects(h.run, /Synthetic schema blocked/);
  assert.deepEqual(h.calls, ['mail-config', 'schema']);
});

test('sender verification failure cannot bypass the release gate', async () => {
  const h = releaseHarness({ senderReady: false });
  await assert.rejects(h.run, /Synthetic sender blocked/);
  assert.deepEqual(h.calls, ['mail-config', 'schema', 'sender']);
});

test('incomplete migration or an unmapped content owner still prevents release', async () => {
  for (const state of [{ migrated: false }, { unmapped: true }]) {
    const h = releaseHarness(state);
    await assert.rejects(h.run, /identities must be safely migrated/);
    assert.deepEqual(h.calls.slice(0, 3), ['mail-config', 'schema', 'sender']);
  }
});

test('mapped accounts pass without rewriting or automatically verifying existing users', async () => {
  const h = releaseHarness();
  await h.run();
  assert.deepEqual(h.calls, ['mail-config', 'schema', 'sender', 'query', 'query', 'query']);
});

test('a system bot without a login does not block fully mapped real accounts', async () => {
  await releaseHarness({ systemBot: true }).run();
});

test('the system bot exception never permits an unmapped real user', async () => {
  await assert.rejects(releaseHarness({ systemBot: true, unmapped: true }).run,
    /identities must be safely migrated/);
});

test('a bot-only database does not require a legacy human migration', async () => {
  await releaseHarness({ systemBot: true, users: false, migrated: false }).run();
});

test('release assertions finish before the API starts listening', () => {
  const entry = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.ok(entry.indexOf('await assertAuthReleaseReady()') < entry.indexOf('app.listen('));
  assert.ok(entry.includes('await assertAuthReleaseReady()'));
});
