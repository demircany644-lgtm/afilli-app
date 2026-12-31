import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

const testDatabaseUrl = process.env.VISUAL_STORY_TEST_DATABASE_URL;
if (!testDatabaseUrl) {
  throw new Error('Set VISUAL_STORY_TEST_DATABASE_URL to a dedicated PostgreSQL test database.');
}
if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1') {
  throw new Error('Public SEO translation health integration tests cannot run in production.');
}

function databaseTarget(value) {
  const url = new URL(value);
  return `${url.hostname}:${url.port || '5432'}${url.pathname}`;
}

if (process.env.DATABASE_URL && databaseTarget(testDatabaseUrl) === databaseTarget(process.env.DATABASE_URL)) {
  throw new Error('The public SEO translation health test database must be separate from DATABASE_URL.');
}

process.env.DATABASE_URL = testDatabaseUrl;
const { pool } = await import('@workspace/db');
const Pool = pool.constructor;
const { ensureLocaleSchema, getPublicSeoTranslationHealth, recordPublicSeoTranslationOutcome } =
  await import('../src/lib/locale-schema.ts');
const { translateForPublicSeo } = await import('../src/lib/content-translation.ts');

test('real public translations update locale-only health aggregates and honor seven-day and retention boundaries', async () => {
  const schema = `public_translation_health_${randomUUID().replaceAll('-', '')}`;
  const quotedSchema = `"${schema}"`;
  const adminPool = new Pool({ connectionString: testDatabaseUrl, max: 1 });
  let schemaCreated = false;
  pool.options.options = `-c search_path=${schema},pg_catalog,public`;

  try {
    await adminPool.query(`CREATE SCHEMA ${quotedSchema}`);
    schemaCreated = true;
    await pool.query('CREATE TABLE community_users(id text PRIMARY KEY)');
    await ensureLocaleSchema();

    const sourceA = 'source-only-health-fixture-en-first';
    const sourceB = 'source-only-health-fixture-en-second';
    const translatedA = 'translated-only-health-fixture-en-first';
    const translatedB = 'translated-only-health-fixture-en-second';
    let successfulProviderCalls = 0;
    const successfulTranslator = async (language, items) => {
      successfulProviderCalls += 1;
      assert.equal(language, 'en');
      return items.map(item => ({
        id: item.id,
        text: item.text === sourceA ? translatedA : translatedB,
        sourceLanguage: 'en',
      }));
    };

    const firstResponse = await translateForPublicSeo('en', [{ id: 'health:en:first', text: sourceA }],
      async () => {}, successfulTranslator);
    const secondResponse = await translateForPublicSeo('en', [{ id: 'health:en:second', text: sourceB }],
      async () => {}, successfulTranslator);
    assert.equal(successfulProviderCalls, 2, 'each uncached public translation calls the injected translator');
    assert.deepEqual(firstResponse, [{ id: 'health:en:first', text: translatedA, sourceLanguage: 'en' }]);
    assert.deepEqual(secondResponse, [{ id: 'health:en:second', text: translatedB, sourceLanguage: 'en' }]);

    const healthBeforeFailure = await getPublicSeoTranslationHealth(pool);
    const healthFor = (rows, language) => rows.find(row => row.language === language);
    assert.deepEqual(healthFor(healthBeforeFailure, 'en'), {
      language: 'en',
      successCount7d: 2,
      failureCount7d: 0,
      repeatedFailureWarning: false,
      lastSuccessAt: healthFor(healthBeforeFailure, 'en').lastSuccessAt,
      lastFailureAt: null,
    });
    assert.ok(healthFor(healthBeforeFailure, 'en').lastSuccessAt);
    assert.deepEqual(healthFor(healthBeforeFailure, 'fr'), {
      language: 'fr',
      successCount7d: 0,
      failureCount7d: 0,
      repeatedFailureWarning: false,
      lastSuccessAt: null,
      lastFailureAt: null,
    });
    for (const language of ['de', 'ar', 'es']) {
      assert.equal(healthFor(healthBeforeFailure, language).successCount7d, 0);
      assert.equal(healthFor(healthBeforeFailure, language).failureCount7d, 0);
    }

    const failureSource = 'source-only-health-fixture-fr-failure';
    let failedProviderCalls = 0;
    await assert.rejects(
      () => translateForPublicSeo('fr', [{ id: 'health:fr:failure', text: failureSource }],
        async () => {}, async () => {
          failedProviderCalls += 1;
          return [];
        }),
      /incomplete public batch/,
    );
    assert.equal(failedProviderCalls, 1, 'the failing public request is exercised once without an external provider');

    await pool.query(`INSERT INTO public_seo_translation_health_hourly(
        locale,hour_started_at,success_count,failure_count,last_success_at,last_failure_at)
      SELECT 'es', cutoff, count_value, 0, now(), NULL
      FROM (VALUES
        (date_trunc('hour',now()) - interval '8 days' - interval '1 hour', 7),
        (date_trunc('hour',now()) - interval '8 days', 9),
        (date_trunc('hour',now()) - interval '7 days', 11)
      ) AS boundary(cutoff,count_value)`);
    await recordPublicSeoTranslationOutcome('ar', 'success', pool);

    const clockBoundary = await pool.query(
      `SELECT date_trunc('hour',now()) AS "currentHour"`);
    const currentHour = new Date(clockBoundary.rows[0].currentHour);
    const previousHour = new Date(currentHour.getTime() - 60 * 60 * 1000);
    const previousHourInstant = new Date(previousHour.getTime() + 15 * 60 * 1000);
    const currentHourInstant = new Date(currentHour.getTime() + 15 * 60 * 1000);
    await pool.query(`CREATE TABLE ${quotedSchema}.translation_test_clock (
      clock_value timestamptz NOT NULL
    )`);
    await pool.query(`INSERT INTO ${quotedSchema}.translation_test_clock(clock_value) VALUES($1)`,
      [previousHourInstant]);
    await pool.query(`CREATE FUNCTION ${quotedSchema}.clock_timestamp()
      RETURNS timestamptz LANGUAGE sql VOLATILE AS
      'SELECT clock_value FROM ${quotedSchema}.translation_test_clock LIMIT 1'`);
    const shadowedClock = await pool.query(
      `SELECT clock_timestamp() AS "testClock"`);
    assert.equal(new Date(shadowedClock.rows[0].testClock).toISOString(), previousHourInstant.toISOString(),
      'the isolated schema clock controls translation outcome timestamps');

    await recordPublicSeoTranslationOutcome('de', 'success', pool);
    await recordPublicSeoTranslationOutcome('de', 'success', pool);
    await recordPublicSeoTranslationOutcome('de', 'failure', pool);
    await pool.query(`UPDATE ${quotedSchema}.translation_test_clock SET clock_value=$1`, [currentHourInstant]);
    await recordPublicSeoTranslationOutcome('de', 'failure', pool);
    await recordPublicSeoTranslationOutcome('de', 'failure', pool);
    await recordPublicSeoTranslationOutcome('de', 'success', pool);

    const hourlyRows = await pool.query(`SELECT hour_started_at,success_count,failure_count,
        last_success_at,last_failure_at
      FROM public_seo_translation_health_hourly
      WHERE locale='de'
      ORDER BY hour_started_at`);
    assert.equal(hourlyRows.rows.length, 2, 'crossing the hour creates a separate bucket');
    assert.equal(new Date(hourlyRows.rows[0].hour_started_at).toISOString(), previousHour.toISOString());
    assert.equal(Number(hourlyRows.rows[0].success_count), 2);
    assert.equal(Number(hourlyRows.rows[0].failure_count), 1);
    assert.equal(new Date(hourlyRows.rows[0].last_success_at).toISOString(), previousHourInstant.toISOString());
    assert.equal(new Date(hourlyRows.rows[0].last_failure_at).toISOString(), previousHourInstant.toISOString());
    assert.equal(new Date(hourlyRows.rows[1].hour_started_at).toISOString(), currentHour.toISOString());
    assert.equal(Number(hourlyRows.rows[1].success_count), 1);
    assert.equal(Number(hourlyRows.rows[1].failure_count), 2);
    assert.equal(new Date(hourlyRows.rows[1].last_success_at).toISOString(), currentHourInstant.toISOString());
    assert.equal(new Date(hourlyRows.rows[1].last_failure_at).toISOString(), currentHourInstant.toISOString());

    const health = await getPublicSeoTranslationHealth(pool);
    assert.deepEqual(healthFor(health, 'en'), {
      ...healthFor(healthBeforeFailure, 'en'),
      failureCount7d: 0,
    });
    assert.equal(healthFor(health, 'fr').successCount7d, 0, 'a French failure does not increment English successes');
    assert.equal(healthFor(health, 'fr').failureCount7d, 1, 'a failed French request increments only French failures');
    assert.ok(healthFor(health, 'fr').lastFailureAt);
    assert.equal(healthFor(health, 'ar').successCount7d, 1);
    assert.equal(healthFor(health, 'de').successCount7d, 3,
      'the seven-day aggregate combines successes from both hourly buckets');
    assert.equal(healthFor(health, 'de').failureCount7d, 3,
      'the seven-day aggregate combines failures from both hourly buckets');
    assert.equal(healthFor(health, 'es').successCount7d, 11, 'the exact seven-day boundary is included, but older data is not');
    assert.equal(healthFor(health, 'es').failureCount7d, 0);

    const retainedRows = await pool.query(`SELECT hour_started_at,success_count
      FROM public_seo_translation_health_hourly WHERE locale='es' ORDER BY hour_started_at`);
    assert.equal(retainedRows.rows.length, 2, 'retention removes rows strictly older than the eight-day boundary');
    assert.equal(Number(retainedRows.rows[0].success_count), 9, 'the exact eight-day retention boundary is retained');
    assert.equal(Number(retainedRows.rows[1].success_count), 11);

    const cache = await pool.query(`SELECT content_key,translated_text
      FROM public_seo_translations WHERE target_language IN ('en','fr') ORDER BY content_key`);
    assert.equal(cache.rows.length, 2, 'failed translations do not enter the public translation cache');
    assert.deepEqual(cache.rows.map(row => row.translated_text).sort(), [translatedA, translatedB].sort());
    assert.ok(cache.rows.every(row => !row.content_key.startsWith('health:fr:')));

    const healthColumns = await pool.query(`SELECT column_name FROM information_schema.columns
      WHERE table_schema=$1 AND table_name='public_seo_translation_health_hourly'
      ORDER BY ordinal_position`, [schema]);
    assert.deepEqual(healthColumns.rows.map(row => row.column_name), [
      'locale', 'hour_started_at', 'success_count', 'failure_count', 'last_success_at', 'last_failure_at',
    ]);
    const healthRecords = await pool.query(
      `SELECT to_jsonb(row_data)::text AS record FROM public_seo_translation_health_hourly row_data`);
    const healthJson = JSON.stringify(health);
    for (const sensitiveText of [sourceA, sourceB, translatedA, translatedB, failureSource]) {
      assert.ok(!healthJson.includes(sensitiveText), 'health response contains aggregate data only');
      assert.ok(healthRecords.rows.every(row => !row.record.includes(sensitiveText)),
        'health records contain no source or translated text');
    }
    for (const row of health) {
      assert.deepEqual(Object.keys(row).sort(), [
        'failureCount7d', 'language', 'lastFailureAt', 'lastSuccessAt', 'repeatedFailureWarning', 'successCount7d',
      ]);
    }
  } finally {
    try {
      await pool.end();
    } finally {
      try {
        if (schemaCreated) await adminPool.query(`DROP SCHEMA ${quotedSchema} CASCADE`);
      } finally {
        await adminPool.end();
      }
    }
  }
});
