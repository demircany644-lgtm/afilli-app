import { pool, type PoolClient } from '@workspace/db';

export const PUBLIC_SEO_LOCALES = ['en', 'de', 'ar', 'fr', 'es'] as const;
export type PublicSeoLocale = typeof PUBLIC_SEO_LOCALES[number];
export type PublicSeoTranslationOutcome = 'success' | 'failure';
export type PublicSeoTranslationHealth = {
  language: PublicSeoLocale;
  successCount7d: number;
  failureCount7d: number;
  repeatedFailureWarning: boolean;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
};
export const PUBLIC_SEO_REPEATED_FAILURE_THRESHOLD = 3;

export async function ensureLocaleSchema() {
  await pool.query(`
    ALTER TABLE community_users
      ADD COLUMN IF NOT EXISTS country_code text,
      ADD COLUMN IF NOT EXISTS preferred_language text,
      ADD COLUMN IF NOT EXISTS translation_consent boolean NOT NULL DEFAULT false
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS account_translations (
      user_id text NOT NULL REFERENCES community_users(id) ON DELETE CASCADE,
      source_hash text NOT NULL,
      target_language text NOT NULL,
      source_language text NOT NULL,
      translated_text text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      PRIMARY KEY (user_id, source_hash, target_language)
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS account_translations_expiry ON account_translations(expires_at)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public_seo_translations (
      content_key text NOT NULL,
      target_language text NOT NULL,
      source_hash text NOT NULL,
      source_language text NOT NULL,
      translated_text text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      PRIMARY KEY (content_key,target_language)
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS public_seo_translations_expiry ON public_seo_translations(expires_at)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public_seo_locale_settings (
      locale text PRIMARY KEY,
      enabled boolean NOT NULL DEFAULT true,
      updated_by text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT public_seo_locale_settings_supported CHECK (locale IN ('en','de','ar','fr','es'))
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public_seo_translation_health_hourly (
      locale text NOT NULL,
      hour_started_at timestamptz NOT NULL,
      success_count integer NOT NULL DEFAULT 0 CHECK (success_count >= 0),
      failure_count integer NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
      last_success_at timestamptz,
      last_failure_at timestamptz,
      PRIMARY KEY (locale, hour_started_at),
      CONSTRAINT public_seo_translation_health_locale_supported
        CHECK (locale IN ('en','de','ar','fr','es'))
    )
  `);
  await pool.query(
    `INSERT INTO public_seo_locale_settings(locale,enabled)
     SELECT supported.locale,true FROM unnest($1::text[]) AS supported(locale)
     ON CONFLICT(locale) DO NOTHING`,
    [PUBLIC_SEO_LOCALES],
  );
}

export async function getPublicSeoLocaleSettings(db: PoolClient | typeof pool = pool) {
  const result = await db.query<{ locale: PublicSeoLocale; enabled: boolean }>(
    `SELECT locale,enabled FROM public_seo_locale_settings WHERE locale=ANY($1::text[])`,
    [PUBLIC_SEO_LOCALES],
  );
  const enabled = new Map(result.rows.map((row) => [row.locale, row.enabled]));
  return PUBLIC_SEO_LOCALES.map((language) => ({ language, enabled: enabled.get(language) ?? false }));
}

export async function getEnabledPublicSeoLocales(db: PoolClient | typeof pool = pool): Promise<PublicSeoLocale[]> {
  const settings = await getPublicSeoLocaleSettings(db);
  return settings.filter((setting) => setting.enabled).map((setting) => setting.language);
}

export async function recordPublicSeoTranslationOutcome(
  language: string,
  outcome: PublicSeoTranslationOutcome,
  db: PoolClient | typeof pool = pool,
) {
  if (!PUBLIC_SEO_LOCALES.includes(language as PublicSeoLocale)) return;
  await db.query(`INSERT INTO public_seo_translation_health_hourly(
      locale,hour_started_at,success_count,failure_count,last_success_at,last_failure_at)
    VALUES(
      $1,date_trunc('hour',clock_timestamp()),
      ($2='success')::int,($2='failure')::int,
      CASE WHEN $2='success' THEN clock_timestamp() END,
      CASE WHEN $2='failure' THEN clock_timestamp() END)
    ON CONFLICT(locale,hour_started_at) DO UPDATE SET
      success_count=public_seo_translation_health_hourly.success_count+EXCLUDED.success_count,
      failure_count=public_seo_translation_health_hourly.failure_count+EXCLUDED.failure_count,
      last_success_at=coalesce(EXCLUDED.last_success_at,public_seo_translation_health_hourly.last_success_at),
      last_failure_at=coalesce(EXCLUDED.last_failure_at,public_seo_translation_health_hourly.last_failure_at)`,
  [language, outcome]);
  await db.query(`DELETE FROM public_seo_translation_health_hourly
    WHERE hour_started_at < date_trunc('hour',now()) - interval '8 days'`);
}

export async function getPublicSeoTranslationHealth(
  db: PoolClient | typeof pool = pool,
): Promise<PublicSeoTranslationHealth[]> {
  const result = await db.query<{
    locale: PublicSeoLocale;
    successCount7d: number;
    failureCount7d: number;
    failureCount24h: number;
    lastSuccessAt: Date | string | null;
    lastFailureAt: Date | string | null;
  }>(`SELECT locale,
      coalesce(sum(success_count),0)::int AS "successCount7d",
      coalesce(sum(failure_count),0)::int AS "failureCount7d",
      coalesce(sum(failure_count) FILTER (
        WHERE hour_started_at >= date_trunc('hour',now()) - interval '23 hours'
      ),0)::int AS "failureCount24h",
      max(last_success_at) AS "lastSuccessAt",
      max(last_failure_at) AS "lastFailureAt"
    FROM public_seo_translation_health_hourly
    WHERE hour_started_at >= date_trunc('hour',now()) - interval '7 days'
    GROUP BY locale`);
  const byLanguage = new Map(result.rows.map((row) => [row.locale, row]));
  const toIso = (value: Date | string | null | undefined) => value
    ? new Date(value).toISOString()
    : null;
  return PUBLIC_SEO_LOCALES.map((language) => {
    const row = byLanguage.get(language);
    return {
      language,
      successCount7d: Number(row?.successCount7d ?? 0),
      failureCount7d: Number(row?.failureCount7d ?? 0),
      repeatedFailureWarning: Number(row?.failureCount24h ?? 0) >= PUBLIC_SEO_REPEATED_FAILURE_THRESHOLD,
      lastSuccessAt: toIso(row?.lastSuccessAt),
      lastFailureAt: toIso(row?.lastFailureAt),
    };
  });
}
