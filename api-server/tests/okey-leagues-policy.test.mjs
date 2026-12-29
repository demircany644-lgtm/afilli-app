import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  DEFAULT_LEAGUE_THRESHOLDS,
  isOkeyLeagueThresholdsValid,
  isOkeyLeagueUnlocked,
  leagueForPoints,
} from '../src/lib/okey-league-policy.ts';

const migration = readFileSync(new URL('../tools/apply-okey-leagues-schema.ts', import.meta.url), 'utf8');
const sql = readFileSync(new URL('../tools/okey-leagues.sql', import.meta.url), 'utf8');
const service = readFileSync(new URL('../src/lib/okey-admin-service.ts', import.meta.url), 'utf8');
const routes = readFileSync(new URL('../src/routes/okey.ts', import.meta.url), 'utf8');

test('default Okey league boundaries assign exact edge points consistently', () => {
  assert.equal(leagueForPoints(0, DEFAULT_LEAGUE_THRESHOLDS), 'acemiler');
  assert.equal(leagueForPoints(499, DEFAULT_LEAGUE_THRESHOLDS), 'acemiler');
  assert.equal(leagueForPoints(500, DEFAULT_LEAGUE_THRESHOLDS), 'caylaklar');
  assert.equal(leagueForPoints(1499, DEFAULT_LEAGUE_THRESHOLDS), 'caylaklar');
  assert.equal(leagueForPoints(1500, DEFAULT_LEAGUE_THRESHOLDS), 'ustalar');
  assert.equal(leagueForPoints(3499, DEFAULT_LEAGUE_THRESHOLDS), 'ustalar');
  assert.equal(leagueForPoints(3500, DEFAULT_LEAGUE_THRESHOLDS), 'profesyoneller');
});

test('league access opens through the current league and Okey VIP opens every league', () => {
  assert.equal(isOkeyLeagueUnlocked('caylaklar', 'acemiler', false), true);
  assert.equal(isOkeyLeagueUnlocked('caylaklar', 'caylaklar', false), true);
  assert.equal(isOkeyLeagueUnlocked('caylaklar', 'ustalar', false), false);
  assert.equal(isOkeyLeagueUnlocked('acemiler', 'profesyoneller', true), true);
});

test('league threshold edits must be safe integers and strictly increasing', () => {
  assert.equal(isOkeyLeagueThresholdsValid(DEFAULT_LEAGUE_THRESHOLDS), true);
  assert.equal(isOkeyLeagueThresholdsValid({ noviceMax: 500, rookieMax: 500, masterMax: 900 }), false);
  assert.equal(isOkeyLeagueThresholdsValid({ noviceMax: 800, rookieMax: 700, masterMax: 900 }), false);
  assert.equal(isOkeyLeagueThresholdsValid({ noviceMax: -1, rookieMax: 20, masterMax: 40 }), false);
  assert.equal(isOkeyLeagueThresholdsValid({ noviceMax: 1.5, rookieMax: 20, masterMax: 40 }), false);
  assert.equal(isOkeyLeagueThresholdsValid({ noviceMax: 1, rookieMax: 20, masterMax: 2_000_000_001 }), false);
});

test('Okey admin API schemas reject invalid threshold and VIP duration ranges', () => {
  assert.match(routes, /noviceMax: z\.number\(\)\.int\(\)\.min\(0\)\.max\(2_000_000_000\)/);
  assert.match(routes, /rookieMax: z\.number\(\)\.int\(\)\.min\(1\)\.max\(2_000_000_000\)/);
  assert.match(routes, /masterMax: z\.number\(\)\.int\(\)\.min\(2\)\.max\(2_000_000_000\)/);
  assert.match(routes, /days: z\.number\(\)\.int\(\)\.min\(1\)\.max\(3650\)\.nullable\(\)/);
  assert.ok(
    service.indexOf('if (!isOkeyLeagueThresholdsValid') < service.indexOf('await transaction(async (client) =>'),
    'threshold order validation must finish before settings and audit writes begin',
  );
});

test('Okey league schema setup is development-guarded and additive only', () => {
  assert.ok(migration.indexOf("assertDevelopmentDatabaseTarget('Okey league schema update')") < migration.indexOf("await import('@workspace/db')"));
  assert.match(sql, /CREATE TABLE IF NOT EXISTS okey_league_settings/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS okey_vip_memberships/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS okey_admin_audit/);
  assert.match(sql, /INSERT INTO okey_league_settings\(id\) VALUES \(1\) ON CONFLICT \(id\) DO NOTHING/);
  assert.match(sql, /ALTER TABLE public\.okey_admin_audit DROP CONSTRAINT/);
  assert.doesNotMatch(sql, /^\s*(?:DROP TABLE|DELETE FROM|TRUNCATE)\b/im);
});

test('Okey admin actions enforce platform-owner and waiting-table checks server-side', () => {
  assert.equal((service.match(/isOkeyPlatformOwner\(actorId\)/g) ?? []).length >= 3, true);
  assert.match(service, /process\.env\.NODE_ENV !== 'development'/);
  assert.match(service, /afilli-okey-test-owner-v1:/);
  assert.match(service, /row\.ownerId !== actorId/);
  assert.match(service, /row\.status !== 'waiting'/);
  assert.match(service, /targetUserId === actorId/);
  assert.equal(routes.includes("router.post('/okey/tables/:id/kick'"), true);
});
