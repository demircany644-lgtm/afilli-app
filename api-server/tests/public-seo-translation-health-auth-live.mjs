import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import express from 'express';
import { pool } from '@workspace/db';
import { digest, hashPassword } from '../src/lib/auth-crypto.ts';
import { authMiddleware } from '../src/lib/auth-session.ts';
import { assertDevelopmentDatabaseTarget } from '../tools/development-db-guard.ts';

assertDevelopmentDatabaseTarget('Public SEO translation health authorization test');

const apiBase = process.env.API_TEST_BASE_URL ?? 'http://localhost:80/api';
const apiHost = new URL(apiBase).hostname;
if (!['localhost', '127.0.0.1'].includes(apiHost) && !apiHost.endsWith('.replit.dev')) {
  throw new Error('The live health authorization test must target a local or Replit development API.');
}
const marker = randomUUID().replaceAll('-', '');
const password = `Synthetic-health-${randomUUID()}`;
const readerId = `health_reader_${marker}`;
const adminId = `health_admin_${marker}`;
const readerEmail = `health-reader-${marker}@example.com`;
const adminEmail = `health-admin-${marker}@example.com`;
const contentKeyCanary = `health-source-canary-${marker}`;
const translatedTextCanary = `health-translated-canary-${marker}`;
const accountIds = [readerId, adminId];
const accountEmails = [readerEmail, adminEmail];
const endpoint = '/admin/seo/public-locales/health';
let accountsInserted = false;
let cacheCanaryInserted = false;

async function api(path, token, expectedStatus, method = 'GET', body) {
  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  const payload = raw ? JSON.parse(raw) : null;
  assert.equal(response.status, expectedStatus,
    `${method} ${path}: expected ${expectedStatus}, received ${response.status}: ${payload?.error ?? raw}`);
  return payload;
}

async function browserLoginCookie(email) {
  const response = await fetch(`${apiBase}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Afilli-Client': 'web' },
    body: JSON.stringify({ email, password }),
  });
  const raw = await response.text();
  const payload = raw ? JSON.parse(raw) : null;
  assert.equal(response.status, 200, `Web login failed: ${payload?.error ?? raw}`);
  assert.equal(payload.token, undefined, 'Web login must not expose its bearer token in JSON');
  const setCookie = response.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /^afilli_session=/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Secure/i);
  return { cookie: setCookie.split(';', 1)[0], user: payload.user };
}

async function browserApi(cookie, expectedStatus, path = endpoint) {
  const response = await fetch(`${apiBase}${path}`, {
    headers: { 'X-Afilli-Client': 'web', Cookie: cookie },
  });
  const cacheControl = response.headers.get('cache-control') ?? '';
  assert.match(cacheControl, /(?:^|,)\s*no-store(?:\s*(?:,|$))/i,
    `Web session GET ${endpoint} must prevent caching, received Cache-Control: ${cacheControl || '(missing)'}`);
  const raw = await response.text();
  const payload = raw ? JSON.parse(raw) : null;
  assert.equal(response.status, expectedStatus,
    `Web session GET ${path}: expected ${expectedStatus}, received ${response.status}: ${payload?.error ?? raw}`);
  return payload;
}

async function browserUpdateLocaleSettings(cookie, locales, expectedStatus) {
  const path = '/admin/seo/public-locales';
  const response = await fetch(`${apiBase}${path}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'web',
      Cookie: cookie,
    },
    body: JSON.stringify({ locales }),
  });
  const cacheControl = response.headers.get('cache-control') ?? '';
  assert.match(cacheControl, /(?:^|,)\s*no-store(?:\s*(?:,|$))/i,
    `Web session PUT ${path} must prevent caching, received Cache-Control: ${cacheControl || '(missing)'}`);
  const raw = await response.text();
  const payload = raw ? JSON.parse(raw) : null;
  assert.equal(response.status, expectedStatus,
    `Web session PUT ${path}: expected ${expectedStatus}, received ${response.status}: ${payload?.error ?? raw}`);
  return payload;
}

async function browserLogout(cookie) {
  const response = await fetch(`${apiBase}/auth/logout`, {
    method: 'POST',
    headers: { 'X-Afilli-Client': 'web', Cookie: cookie },
  });
  assert.equal(response.status, 204, `Web logout expected 204, received ${response.status}`);
  const setCookie = response.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /^afilli_session=;/);
  assert.match(setCookie, /Path=\/api/i);
}

async function expireBrowserSession(cookie, userId) {
  const token = cookie.slice('afilli_session='.length);
  const result = await pool.query(`UPDATE afilli_auth_sessions
    SET expires_at=now()-interval '1 second'
    WHERE token_hash=$1 AND user_id=$2 AND revoked_at IS NULL`, [digest(token), userId]);
  assert.equal(result.rowCount, 1, 'the synthetic Web session must be expired in the development database');
}

async function assertAuthLookupFailureNotCached() {
  const app = express();
  let protectedRouteReached = false;
  app.use(authMiddleware);
  app.get('/api/admin/seo/public-locales/health', (_req, res) => {
    protectedRouteReached = true;
    res.json({ locales: [] });
  });

  const originalQueryDescriptor = Object.getOwnPropertyDescriptor(pool, 'query');
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const address = server.address();
    assert.ok(address && typeof address !== 'string', 'the isolated auth test server must have a TCP port');

    pool.query = async () => {
      throw new Error('Synthetic auth-session lookup failure');
    };
    const response = await fetch(`http://127.0.0.1:${address.port}/api/admin/seo/public-locales/health`, {
      headers: {
        'X-Afilli-Client': 'web',
        Authorization: `Bearer ${'A'.repeat(43)}`,
      },
    });
    assert.equal(response.status, 503, 'a failed auth-session lookup must return the service error');
    assert.match(response.headers.get('cache-control') ?? '', /(?:^|,)\s*no-store(?:\s*(?:,|$))/i,
      'a failed auth-session lookup response must not be cached');
    const payload = await response.json();
    assert.equal(payload.locales, undefined, 'failed authentication must not expose health locale data');
    assert.match(payload.error ?? '', /Oturum kontrolü geçici olarak yapılamıyor/,
      'the auth-session lookup failure must return its safe service message');
    assert.equal(protectedRouteReached, false, 'the protected route must not run after an auth-session lookup failure');
  } finally {
    if (originalQueryDescriptor) Object.defineProperty(pool, 'query', originalQueryDescriptor);
    else delete pool.query;
    if (server.listening) {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  }
}

async function expireNativeSession(token, userId) {
  const result = await pool.query(`UPDATE afilli_auth_sessions
    SET expires_at=now()-interval '1 second'
    WHERE token_hash=$1 AND user_id=$2 AND revoked_at IS NULL`, [digest(token), userId]);
  assert.equal(result.rowCount, 1, 'the synthetic native session must be expired in the development database');
}

function assertAggregateHealth(response) {
  assert.deepEqual(Object.keys(response).sort(), ['locales']);
  assert.deepEqual(response.locales.map(row => row.language), ['en', 'de', 'ar', 'fr', 'es']);
  for (const locale of response.locales) {
    assert.deepEqual(Object.keys(locale).sort(), [
      'failureCount7d', 'language', 'lastFailureAt', 'lastSuccessAt', 'repeatedFailureWarning', 'successCount7d',
    ]);
    assert.ok(Number.isInteger(locale.successCount7d) && locale.successCount7d >= 0);
    assert.ok(Number.isInteger(locale.failureCount7d) && locale.failureCount7d >= 0);
    assert.equal(typeof locale.repeatedFailureWarning, 'boolean');
    for (const timestamp of [locale.lastSuccessAt, locale.lastFailureAt]) {
      assert.ok(timestamp === null || (typeof timestamp === 'string' && Number.isFinite(Date.parse(timestamp))));
    }
  }
}

function assertNoTranslationContent(payload) {
  const text = JSON.stringify(payload);
  assert.ok(!text.includes(contentKeyCanary), 'health responses must not expose source content keys');
  assert.ok(!text.includes(translatedTextCanary), 'health responses must not expose translated text');
}

try {
  const healthTable = await pool.query(`SELECT to_regclass('public_seo_translation_health_hourly') AS table_name`);
  assert.ok(healthTable.rows[0]?.table_name, 'the public translation health schema must be installed in development');

  const passwordHash = await hashPassword(password);
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2),($3,$4)', [
    readerId, `HealthReader${marker.slice(0, 6)}`,
    adminId, `HealthAdmin${marker.slice(0, 6)}`,
  ]);
  await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified)
    VALUES($1,$2,$3,'user',true),($4,$5,$3,'admin',true)`,
  [readerId, readerEmail, passwordHash, adminId, adminEmail]);
  accountsInserted = true;

  const cacheSourceHash = createHash('sha256').update(contentKeyCanary).digest('hex');
  await pool.query(`INSERT INTO public_seo_translations(
      content_key,target_language,source_hash,source_language,translated_text,expires_at)
    VALUES($1,'en',$2,'tr',$3,now()+interval '1 day')`,
  [contentKeyCanary, cacheSourceHash, translatedTextCanary]);
  cacheCanaryInserted = true;

  const unauthenticatedResponse = await api(endpoint, null, 401);
  assert.equal(unauthenticatedResponse?.locales, undefined);

  const readerSession = await api('/auth/login', null, 200, 'POST', { email: readerEmail, password });
  const adminSession = await api('/auth/login', null, 200, 'POST', { email: adminEmail, password });

  const nativeReaderDenied = await api(endpoint, readerSession.token, 403);
  const nativeAdminHealth = await api(endpoint, adminSession.token, 200);
  assertAggregateHealth(nativeAdminHealth);

  const nativeExpiredAdmin = await api('/auth/login', null, 200, 'POST', { email: adminEmail, password });
  assert.equal(nativeExpiredAdmin.user.id, adminId);
  const nativeExpiredAdminHealth = await api(endpoint, nativeExpiredAdmin.token, 200);
  assertAggregateHealth(nativeExpiredAdminHealth);
  await expireNativeSession(nativeExpiredAdmin.token, adminId);
  const expiredNativeAdminDenied = await api(endpoint, nativeExpiredAdmin.token, 401);
  assert.equal(expiredNativeAdminDenied?.locales, undefined,
    'an expired native session must not receive translation locale health data');

  const browserReader = await browserLoginCookie(readerEmail);
  const browserAdmin = await browserLoginCookie(adminEmail);
  assert.equal(browserReader.user.id, readerId);
  assert.equal(browserAdmin.user.id, adminId);
  const browserReaderDenied = await browserApi(browserReader.cookie, 403);
  const browserAdminHealth = await browserApi(browserAdmin.cookie, 200);
  assertAggregateHealth(browserAdminHealth);

  const browserExpiredAdmin = await browserLoginCookie(adminEmail);
  assert.equal(browserExpiredAdmin.user.id, adminId);
  const browserExpiredAdminHealth = await browserApi(browserExpiredAdmin.cookie, 200);
  assertAggregateHealth(browserExpiredAdminHealth);
  const browserLocaleSettings = await browserApi(
    browserExpiredAdmin.cookie, 200, '/admin/seo/public-locales',
  );
  assert.ok(Array.isArray(browserLocaleSettings?.locales),
    'an active Web administrator must receive the SEO locale settings');
  await expireBrowserSession(browserExpiredAdmin.cookie, adminId);
  const expiredAdminDenied = await browserApi(browserExpiredAdmin.cookie, 401);
  assert.equal(expiredAdminDenied?.locales, undefined,
    'an expired Web session must not receive translation locale health data');
  const expiredLocaleSettingsDenied = await browserApi(
    browserExpiredAdmin.cookie, 401, '/admin/seo/public-locales',
  );
  assert.equal(expiredLocaleSettingsDenied?.locales, undefined,
    'an expired Web session must not receive SEO locale settings');
  const attemptedLocaleSettings = browserLocaleSettings.locales.map(({ language, enabled }) => ({
    language,
    enabled: !enabled,
  }));
  const expiredLocaleUpdateDenied = await browserUpdateLocaleSettings(
    browserExpiredAdmin.cookie, attemptedLocaleSettings, 401,
  );
  assert.equal(expiredLocaleUpdateDenied?.locales, undefined,
    'an expired Web session must not receive or update SEO locale settings');
  const localeSettingsAfterDeniedUpdate = await browserApi(
    browserAdmin.cookie, 200, '/admin/seo/public-locales',
  );
  assert.deepEqual(localeSettingsAfterDeniedUpdate?.locales, browserLocaleSettings.locales,
    'a rejected expired-session update must leave SEO locale settings unchanged');

  await browserLogout(browserAdmin.cookie);
  const loggedOutAdminDenied = await browserApi(browserAdmin.cookie, 401);
  assert.equal(loggedOutAdminDenied?.locales, undefined,
    'a revoked Web session must not receive translation locale health data');

  for (const response of [
    nativeReaderDenied, nativeAdminHealth, nativeExpiredAdminHealth, expiredNativeAdminDenied,
    browserReaderDenied, browserAdminHealth, browserExpiredAdminHealth,
    browserLocaleSettings, expiredAdminDenied, expiredLocaleSettingsDenied, loggedOutAdminDenied,
    expiredLocaleUpdateDenied, localeSettingsAfterDeniedUpdate,
  ]) {
    assertNoTranslationContent(response);
  }
  const browserDisabledAdmin = await browserLoginCookie(adminEmail);
  assert.equal(browserDisabledAdmin.user.id, adminId);
  await pool.query('UPDATE afilli_auth_accounts SET disabled=true WHERE user_id=$1', [adminId]);
  const disabledBrowserResponse = await browserApi(browserDisabledAdmin.cookie, 401);
  assert.equal(disabledBrowserResponse?.locales, undefined,
    'a disabled Web admin session must not receive locale health data');
  assertNoTranslationContent(disabledBrowserResponse);

  const disabledAdminResponse = await api(endpoint, adminSession.token, 401);
  assert.equal(disabledAdminResponse?.locales, undefined,
    'a disabled admin session must not receive locale health data');
  assertNoTranslationContent(disabledAdminResponse);

  await assertAuthLookupFailureNotCached();
  console.log('PASS: expired native bearer tokens and Web cookies cannot read or update protected health and SEO locale data; auth lookup failures return uncached 503 errors; reader, logout, and disabled-admin checks pass.');
} finally {
  if (cacheCanaryInserted) {
    await pool.query('DELETE FROM public_seo_translations WHERE content_key=$1 AND target_language=$2',
      [contentKeyCanary, 'en']).catch(() => {});
  }
  if (accountsInserted) {
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [accountIds]).catch(() => {});
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [accountIds]).catch(() => {});
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [accountIds]).catch(() => {});
  } else {
    await pool.query('DELETE FROM afilli_auth_accounts WHERE email=ANY($1::text[])', [accountEmails]).catch(() => {});
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [accountIds]).catch(() => {});
  }
}
