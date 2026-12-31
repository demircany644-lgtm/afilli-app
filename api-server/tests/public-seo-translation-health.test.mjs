import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  getPublicSeoTranslationHealth,
  PUBLIC_SEO_REPEATED_FAILURE_THRESHOLD,
  recordPublicSeoTranslationOutcome,
} from '../src/lib/locale-schema.ts';

test('health flags repeated recent failures and leaves normal locale signals unflagged', async () => {
  let queryText = '';
  const healthDatabase = {
    async query(sql) {
      queryText = String(sql);
      return {
        rows: [{
          locale: 'en',
          successCount7d: 12,
          failureCount7d: 4,
          failureCount24h: 3,
          lastSuccessAt: new Date('2026-12-30T09:00:00.000Z'),
          lastFailureAt: new Date('2026-12-30T08:00:00.000Z'),
        }, {
          locale: 'de',
          successCount7d: 8,
          failureCount7d: 2,
          failureCount24h: 2,
          lastSuccessAt: new Date('2026-12-30T09:00:00.000Z'),
          lastFailureAt: new Date('2026-12-30T08:00:00.000Z'),
        }],
      };
    },
  };

  const health = await getPublicSeoTranslationHealth(healthDatabase);

  assert.equal(PUBLIC_SEO_REPEATED_FAILURE_THRESHOLD, 3);
  assert.deepEqual(health.map(item => item.language), ['en', 'de', 'ar', 'fr', 'es']);
  assert.deepEqual(health[0], {
    language: 'en',
    successCount7d: 12,
    failureCount7d: 4,
    repeatedFailureWarning: true,
    lastSuccessAt: '2026-12-30T09:00:00.000Z',
    lastFailureAt: '2026-12-30T08:00:00.000Z',
  });
  assert.deepEqual(health[1], {
    language: 'de',
    successCount7d: 8,
    failureCount7d: 2,
    repeatedFailureWarning: false,
    lastSuccessAt: '2026-12-30T09:00:00.000Z',
    lastFailureAt: '2026-12-30T08:00:00.000Z',
  });
  assert.deepEqual(health[2], {
    language: 'ar',
    successCount7d: 0,
    failureCount7d: 0,
    repeatedFailureWarning: false,
    lastSuccessAt: null,
    lastFailureAt: null,
  });
  assert.match(queryText, /public_seo_translation_health_hourly/);
  assert.match(queryText, /failure_count\) FILTER/);
  assert.match(queryText, /interval '23 hours'/);
  assert.doesNotMatch(queryText, /account_translations|translated_text|content_key/);
  assert.deepEqual(Object.keys(health[0]).sort(), [
    'failureCount7d',
    'language',
    'lastFailureAt',
    'lastSuccessAt',
    'repeatedFailureWarning',
    'successCount7d',
  ]);
});

test('outcome recording stores only a public locale and aggregate result', async () => {
  const calls = [];
  const healthDatabase = {
    async query(sql, values) {
      calls.push({ sql: String(sql), values });
      return { rows: [] };
    },
  };

  await recordPublicSeoTranslationOutcome('fr', 'failure', healthDatabase);
  assert.equal(calls.length, 2);
  assert.match(calls[0].sql, /INSERT INTO public_seo_translation_health_hourly/);
  assert.deepEqual(calls[0].values, ['fr', 'failure']);
  assert.doesNotMatch(calls[0].sql, /translated_text|source_text|content_key|user_id/);
  assert.match(calls[1].sql, /DELETE FROM public_seo_translation_health_hourly/);

  await recordPublicSeoTranslationOutcome('tr', 'success', healthDatabase);
  assert.equal(calls.length, 2, 'non-public locales do not enter public SEO health');
});

test('health recording remains separate from account-consent translation', async () => {
  const source = await readFile(new URL('../src/lib/content-translation.ts', import.meta.url), 'utf8');
  const accountSection = source.slice(
    source.indexOf('export async function translateForAccount'),
    source.indexOf('type PublicSeoTranslationSource'),
  );
  const publicSection = source.slice(source.indexOf('export async function translateForPublicSeo'));

  assert.doesNotMatch(accountSection, /recordPublicTranslationOutcomeSafely|public_seo_translation_health/);
  assert.match(publicSection, /recordPublicTranslationOutcomeSafely\(target, 'success'\)/);
  assert.match(publicSection, /recordPublicTranslationOutcomeSafely\(target, 'failure'\)/);
});

test('administrator health endpoint is protected and returns aggregate signals only', async () => {
  const routeSource = await readFile(new URL('../src/routes/seo.ts', import.meta.url), 'utf8');
  const endpointStart = routeSource.indexOf("router.get('/admin/seo/public-locales/health'");
  const endpointEnd = routeSource.indexOf("router.put('/admin/seo/public-locales'", endpointStart);
  const endpoint = routeSource.slice(endpointStart, endpointEnd);

  assert.notEqual(endpointStart, -1);
  assert.match(endpoint, /await adminActor\(req\)/);
  assert.match(endpoint, /getPublicSeoTranslationHealth\(\)/);
  assert.doesNotMatch(endpoint, /account_translations|translated_text|content_key/);
});
