import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { okeyTestOwnerIdentifierHash } from '../src/lib/okey-admin-service.ts';
import { chromium } from 'playwright';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1') {
  throw new Error('Synthetic Okey league tests are development-only.');
}
if (!process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Synthetic Okey league tests require the Replit development environment.');
}

const base = (process.env.AFFILLI_TEST_API_BASE
  || `https://${process.env.REPLIT_DEV_DOMAIN}/api`).replace(/\/+$/, '');
const hostname = new URL(base).hostname;
if (!['localhost', '127.0.0.1', '::1'].includes(hostname) && !hostname.endsWith('.replit.dev')) {
  throw new Error('Okey league tests only allow a local or Replit development API host.');
}
const appOrigin = new URL(`https://${process.env.REPLIT_DEV_DOMAIN}`).origin;

const tag = randomUUID().replaceAll('-', '');
const userIds = [`af_okey_league_${tag}_0`, `af_okey_league_${tag}_1`, `af_okey_league_${tag}_2`];
const emails = userIds.map((_, index) => `okey-league-${tag}-${index}@example.invalid`);
const password = `Okey-League-Synthetic-${randomUUID()}-7f`;
const testOwnerGrantHash = okeyTestOwnerIdentifierHash(userIds[0]);
let cleanupReady = false;
let previousThresholds;
let checks = 0;
let browser;

async function api(path, token, method = 'GET', body, expected = 200) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  assert.equal(response.status, expected, `${method} ${path}: ${text}`);
  checks += 1;
  return text ? JSON.parse(text) : null;
}

function assertExpiryAroundDays(expiresAt, days, requestedAt) {
  const expiry = Date.parse(expiresAt);
  const expected = requestedAt + days * 24 * 60 * 60 * 1000;
  const toleranceMs = 2 * 60 * 60 * 1000;
  assert.ok(Number.isFinite(expiry), 'temporary Okey VIP must return a valid expiry date');
  assert.ok(
    expiry > expected - toleranceMs && expiry < expected + toleranceMs,
    `${days}-day Okey VIP should expire near ${new Date(expected).toISOString()}, got ${expiresAt}`,
  );
  return expiry;
}

async function browserLoginCookie(email, password) {
  const response = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Afilli-Client': 'web' },
    body: JSON.stringify({ email, password }),
  });
  const text = await response.text();
  assert.equal(response.status, 200, `web login: ${text}`);
  const payload = JSON.parse(text);
  assert.equal(payload.token, undefined, 'web login must keep its bearer token in the HttpOnly cookie');
  const setCookie = response.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /^afilli_session=/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Secure/i);
  return setCookie.split(';', 1)[0];
}

async function premiumAndBillingSnapshot(targetUserIds) {
  const [memberships, applications, featureEntitlements, stylePreferences, billingRequests] = await Promise.all([
    pool.query(`SELECT to_jsonb(m) AS record FROM premium_memberships m
      WHERE m.user_id=ANY($1::text[]) ORDER BY m.user_id`, [targetUserIds]),
    pool.query(`SELECT to_jsonb(a) AS record FROM premium_applications a
      WHERE a.user_id=ANY($1::text[]) ORDER BY a.user_id,a.id`, [targetUserIds]),
    pool.query(`SELECT to_jsonb(e) AS record FROM premium_feature_entitlements e
      WHERE e.user_id=ANY($1::text[]) ORDER BY e.user_id,e.feature_id`, [targetUserIds]),
    pool.query(`SELECT to_jsonb(p) AS record FROM premium_style_preferences p
      WHERE p.user_id=ANY($1::text[]) ORDER BY p.user_id`, [targetUserIds]),
    pool.query(`SELECT to_jsonb(p) AS record FROM community_chat_payment_requests p
      WHERE p.user_id=ANY($1::text[]) ORDER BY p.user_id,p.created_at,p.id`, [targetUserIds]),
  ]);
  return {
    memberships: memberships.rows.map((row) => row.record),
    applications: applications.rows.map((row) => row.record),
    featureEntitlements: featureEntitlements.rows.map((row) => row.record),
    stylePreferences: stylePreferences.rows.map((row) => row.record),
    billingRequests: billingRequests.rows.map((row) => row.record),
  };
}

try {
  const identity = await pool.query('SELECT current_database() AS name');
  const databaseName = String(identity.rows[0]?.name ?? '');
  if (!databaseName || /(^|[_-])prod(?:uction)?($|[_-])/i.test(databaseName)) {
    throw new Error('Synthetic Okey league tests refuse a production or unidentified database.');
  }
  const schema = await pool.query(`SELECT
    to_regclass('public.okey_league_settings') AS settings,
    to_regclass('public.okey_vip_memberships') AS vip,
    to_regclass('public.okey_admin_audit') AS audit,
    to_regclass('public.premium_applications') AS premium_applications,
    to_regclass('public.premium_memberships') AS premium_memberships,
    to_regclass('public.premium_feature_entitlements') AS premium_feature_entitlements,
    to_regclass('public.premium_style_preferences') AS premium_style_preferences,
    to_regclass('public.community_chat_payment_requests') AS billing_requests`);
  if (Object.values(schema.rows[0] ?? {}).some((value) => !value)) {
    throw new Error('Development Okey league and Premium schemas are not installed.');
  }
  const existingTestGrant = await pool.query(
    'SELECT user_id FROM admin_bootstrap_grants WHERE identifier_hash=$1',
    [testOwnerGrantHash],
  );
  assert.equal(existingTestGrant.rowCount, 0, 'the synthetic owner grant must not already exist');
  const settingsSnapshot = await pool.query(`SELECT novice_max AS "noviceMax",
    rookie_max AS "rookieMax",master_max AS "masterMax",updated_by AS "updatedBy",
    updated_at::text AS "updatedAt" FROM okey_league_settings WHERE id=1`);
  previousThresholds = settingsSnapshot.rows[0] ?? null;
  cleanupReady = true;

  const passwordHash = await hashPassword(password);
  for (let index = 0; index < userIds.length; index += 1) {
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)',
      [userIds[index], `LeagueTest${index}${tag.slice(0, 6)}`]);
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified)
      VALUES($1,$2,$3,true)`, [userIds[index], emails[index], passwordHash]);
  }
  for (const targetUserId of userIds.slice(1)) {
    const applicationId = randomUUID();
    await pool.query(`INSERT INTO premium_applications(id,user_id,plan_name,status,decision,decided_at)
      VALUES($1,$2,'Synthetic Afilli Premium','active','paid',now())`, [applicationId, targetUserId]);
    await pool.query(`INSERT INTO premium_memberships
      (user_id,application_id,source,status,started_at,expires_at,verified_at)
      VALUES($1,$2,'paid','active',now(),now()+interval '30 days',now())`, [targetUserId, applicationId]);
    await pool.query(`INSERT INTO community_chat_payment_requests
      (user_id,client_id,purpose,profile_product_key,plan_name,amount_try,duration_days,
       bank_name,iban,payee_name,payment_description,status,reference_code,decided_by,decided_at)
      VALUES($1,$2,'profile_product','afilli_premium','Synthetic Afilli Premium',1000,30,
       'Synthetic Test Bank','TR330006100519786457841326','Synthetic Test Payee',
       'Synthetic Premium payment record','approved',$3,$4,now())`,
    [targetUserId, randomUUID(), `OKEY-PREMIUM-${tag}-${targetUserId.slice(-1)}`, userIds[0]]);
  }
  await pool.query(`INSERT INTO admin_bootstrap_grants(identifier_hash,user_id,applied_at)
    VALUES($1,$2,now())`, [testOwnerGrantHash, userIds[0]]);
  const tokens = [];
  for (const email of emails) {
    tokens.push((await api('/auth/login', null, 'POST', { email, password })).token);
  }
  const [ownerToken, guestToken] = tokens;

  const noviceAccess = await api('/okey/access', ownerToken);
  assert.equal(noviceAccess.currentLeague, 'acemiler');
  assert.equal(noviceAccess.isVip, false);
  assert.equal(noviceAccess.isPlatformOwner, true);
  assert.deepEqual(noviceAccess.leagues.map((league) => league.unlocked), [true, false, false, false]);
  const guestAccess = await api('/okey/access', guestToken);
  assert.equal(guestAccess.isPlatformOwner, false);
  const noviceRanking = await api('/okey/leagues/acemiler/rankings', ownerToken);
  assert.equal(noviceRanking.league.id, 'acemiler');
  await api('/okey/leagues/ustalar/rankings', ownerToken, 'GET', undefined, 403);
  await api('/okey/admin', guestToken, 'GET', undefined, 403);

  const thresholds = { noviceMax: 401, rookieMax: 1201, masterMax: 3201 };
  await api('/okey/admin/leagues', guestToken, 'PATCH', thresholds, 403);
  assert.deepEqual(await api('/okey/admin/leagues', ownerToken, 'PATCH', thresholds), thresholds);
  const ownerOverview = await api('/okey/admin', ownerToken);
  assert.deepEqual(ownerOverview.thresholds, thresholds);

  const oneDayPremiumBefore = await premiumAndBillingSnapshot([userIds[1]]);
  const oneDayRequestedAt = Date.now();
  const temporaryVip = await api('/okey/admin/vip', ownerToken, 'POST',
    { userId: userIds[1], days: 1 });
  assert.equal(temporaryVip.userId, userIds[1]);
  assert.ok(temporaryVip.expiresAt, 'temporary Okey VIP must have an expiry');
  assertExpiryAroundDays(temporaryVip.expiresAt, 1, oneDayRequestedAt);
  assert.deepEqual(await premiumAndBillingSnapshot([userIds[1]]), oneDayPremiumBefore,
    'one-day Okey VIP must not change Afilli Premium entitlement or billing records');
  const maxDurationPremiumBefore = await premiumAndBillingSnapshot([userIds[1]]);
  const maxDurationRequestedAt = Date.now();
  const maxDurationVip = await api('/okey/admin/vip', ownerToken, 'POST',
    { userId: userIds[1], days: 3650 });
  assert.equal(maxDurationVip.userId, userIds[1]);
  assert.ok(maxDurationVip.expiresAt, '3650-day Okey VIP must have an expiry');
  const maxDurationExpiry = assertExpiryAroundDays(maxDurationVip.expiresAt, 3650, maxDurationRequestedAt);
  assert.deepEqual(await premiumAndBillingSnapshot([userIds[1]]), maxDurationPremiumBefore,
    '3650-day Okey VIP renewal must not change Afilli Premium entitlement or billing records');
  await api('/okey/admin/vip', guestToken, 'POST', { userId: userIds[2], days: null }, 403);
  const longDurationPremiumBefore = await premiumAndBillingSnapshot([userIds[2]]);
  const longDurationVip = await api('/okey/admin/vip', ownerToken, 'POST',
    { userId: userIds[2], days: 3650 });
  assert.equal(longDurationVip.userId, userIds[2]);
  assert.ok(longDurationVip.expiresAt, '3650-day Okey VIP must have an expiry');
  const longExpiry = Date.parse(longDurationVip.expiresAt);
  assert.ok(longExpiry > Date.now() + 3649 * 24 * 60 * 60 * 1000);
  assert.ok(longExpiry < Date.now() + 3651 * 24 * 60 * 60 * 1000);
  assert.deepEqual(await premiumAndBillingSnapshot([userIds[2]]), longDurationPremiumBefore,
    '3650-day Okey VIP must not change Afilli Premium entitlement or billing records');
  const temporaryAccess = await api('/okey/access', guestToken);
  assert.equal(temporaryAccess.isVip, true);
  assert.equal(Date.parse(temporaryAccess.vipExpiresAt), maxDurationExpiry);
  const secondAccountAccess = await api('/okey/access', tokens[2]);
  assert.equal(secondAccountAccess.isVip, true);
  assert.ok(secondAccountAccess.vipExpiresAt);
  const updatedOverview = await api('/okey/admin', ownerToken);
  assert.ok(updatedOverview.audit.some((row) => row.action === 'league_thresholds_updated'
    && row.actorId === userIds[0]));
  assert.equal(updatedOverview.audit.filter((row) => row.action === 'vip_granted'
    && row.actorId === userIds[0]).length, 3);

  const audit = await pool.query(`SELECT action,actor_id AS "actorId",
    target_user_id AS "targetUserId",details FROM okey_admin_audit
    WHERE actor_id=$1 AND (target_user_id=ANY($2::text[]) OR action='league_thresholds_updated')
    ORDER BY action,target_user_id`, [userIds[0], userIds]);
  assert.equal(audit.rowCount, 4);
  assert.ok(audit.rows.some((row) => row.action === 'league_thresholds_updated'
    && row.details.noviceMax === thresholds.noviceMax
    && row.details.rookieMax === thresholds.rookieMax
    && row.details.masterMax === thresholds.masterMax));
  assert.ok(audit.rows.some((row) => row.action === 'vip_granted'
    && row.targetUserId === userIds[1] && row.details.days === 1));
  assert.ok(audit.rows.some((row) => row.action === 'vip_granted'
    && row.targetUserId === userIds[1] && row.details.days === 3650));
  assert.ok(audit.rows.some((row) => row.action === 'vip_granted'
    && row.targetUserId === userIds[2] && row.details.days === 3650));

  const settingsBeforeInvalid = await pool.query(`SELECT novice_max AS "noviceMax",
    rookie_max AS "rookieMax",master_max AS "masterMax",updated_by AS "updatedBy",
    updated_at::text AS "updatedAt" FROM okey_league_settings WHERE id=1`);
  const vipBeforeInvalid = await pool.query(`SELECT user_id AS "userId",
    starts_at::text AS "startsAt",expires_at::text AS "expiresAt",source,
    created_by AS "createdBy",created_at::text AS "createdAt"
    FROM okey_vip_memberships WHERE user_id=ANY($1::text[]) ORDER BY user_id`, [userIds]);
  const auditBeforeInvalid = await pool.query(`SELECT action,actor_id AS "actorId",
    target_user_id AS "targetUserId",details,created_at::text AS "createdAt"
    FROM okey_admin_audit
    WHERE actor_id=$1 AND (target_user_id=ANY($2::text[]) OR action='league_thresholds_updated')
    ORDER BY action,target_user_id,created_at`, [userIds[0], userIds]);

  const invalidThresholds = [
    { noviceMax: 800, rookieMax: 700, masterMax: 900 },
    { noviceMax: -1, rookieMax: 1201, masterMax: 3201 },
    { noviceMax: 401, rookieMax: 1201, masterMax: 2_000_000_001 },
  ];
  for (const invalid of invalidThresholds) {
    await api('/okey/admin/leagues', ownerToken, 'PATCH', invalid, 400);
  }
  const invalidVipGrants = [
    { userId: userIds[1], days: 0 },
    { userId: userIds[2], days: 1.5 },
    { userId: userIds[1], days: 3651 },
  ];
  for (const invalid of invalidVipGrants) {
    await api('/okey/admin/vip', ownerToken, 'POST', invalid, 400);
  }

  const settingsAfterInvalid = await pool.query(`SELECT novice_max AS "noviceMax",
    rookie_max AS "rookieMax",master_max AS "masterMax",updated_by AS "updatedBy",
    updated_at::text AS "updatedAt" FROM okey_league_settings WHERE id=1`);
  const vipAfterInvalid = await pool.query(`SELECT user_id AS "userId",
    starts_at::text AS "startsAt",expires_at::text AS "expiresAt",source,
    created_by AS "createdBy",created_at::text AS "createdAt"
    FROM okey_vip_memberships WHERE user_id=ANY($1::text[]) ORDER BY user_id`, [userIds]);
  const auditAfterInvalid = await pool.query(`SELECT action,actor_id AS "actorId",
    target_user_id AS "targetUserId",details,created_at::text AS "createdAt"
    FROM okey_admin_audit
    WHERE actor_id=$1 AND (target_user_id=ANY($2::text[]) OR action='league_thresholds_updated')
    ORDER BY action,target_user_id,created_at`, [userIds[0], userIds]);
  assert.deepEqual(settingsAfterInvalid.rows, settingsBeforeInvalid.rows,
    'invalid thresholds must not change saved settings or timestamps');
  assert.deepEqual(vipAfterInvalid.rows, vipBeforeInvalid.rows,
    'invalid VIP durations must not change existing memberships');
  assert.deepEqual(auditAfterInvalid.rows, auditBeforeInvalid.rows,
    'invalid admin requests must not create audit rows');
  checks += 3;

  await pool.query(`INSERT INTO okey_player_scores(user_id,points,wins,losses,team_wins)
    VALUES($1,1500,15,0,0)`, [userIds[1]]);
  const masterAccess = await api('/okey/access', guestToken);
  assert.equal(masterAccess.currentLeague, 'ustalar');
  assert.equal(masterAccess.isVip, true);
  assert.deepEqual(masterAccess.leagues.map((league) => league.unlocked), [true, true, true, true]);

  await pool.query(`INSERT INTO okey_vip_memberships(user_id,starts_at,expires_at,source)
    VALUES($1,now(),now()+interval '1 day','migration')`, [userIds[0]]);
  const vipAccess = await api('/okey/access', ownerToken);
  assert.equal(vipAccess.isVip, true);
  assert.equal(vipAccess.leagues.every((league) => league.unlocked), true);

  const created = await api('/okey/tables', ownerToken, 'POST', { mode: 'single', visibility: 'invite' }, 201);
  const tableId = created.state.id;
  await api(`/okey/tables/${tableId}/join`, guestToken, 'POST', { inviteToken: created.inviteToken });
  await api(`/okey/tables/${tableId}/kick`, guestToken, 'POST', { userId: userIds[1] }, 403);
  await api(`/okey/tables/${tableId}/kick`, ownerToken, 'POST', { userId: userIds[1] });
  const afterKick = await api(`/okey/tables/${tableId}`, ownerToken);
  assert.deepEqual(afterKick.players.map((player) => player.userId), [userIds[0]]);

  const cookie = await browserLoginCookie(emails[0], password);
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    ?? (process.platform === 'linux' ? '/repl/tools/bin/chromium' : undefined);
  browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({ viewport: { width: 402, height: 874 } });
  await context.addCookies([{
    name: 'afilli_session',
    value: cookie.slice('afilli_session='.length),
    url: `${appOrigin}/api`,
    httpOnly: true,
    secure: true,
    sameSite: 'None',
  }]);
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.sessionStorage.setItem('afilli_welcome_seen', '1');
  });
  await page.goto(`${appOrigin}/okey/yonetim`, { waitUntil: 'domcontentloaded' });
  const browserSession = await page.evaluate(async () => {
    const response = await fetch('/api/auth/session');
    const data = await response.json();
    return { status: response.status, userId: data.user?.id };
  });
  assert.deepEqual(browserSession, { status: 200, userId: userIds[0] },
    'the real browser must use the synthetic development owner session');
  await page.getByTestId('page-okey-admin').waitFor({ timeout: 20_000 });
  await page.getByTestId('input-league-novice-max').waitFor();
  assert.equal(await page.getByTestId('input-league-novice-max').inputValue(), String(thresholds.noviceMax));

  const browserThresholds = { noviceMax: 411, rookieMax: 1211, masterMax: 3211 };
  const thresholdInputTestIds = {
    noviceMax: 'input-league-novice-max',
    rookieMax: 'input-league-rookie-max',
    masterMax: 'input-league-master-max',
  };
  const thresholdResponsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/okey/admin/leagues'
      && response.request().method() === 'PATCH');
  for (const [key, value] of Object.entries(browserThresholds)) {
    await page.getByTestId(thresholdInputTestIds[key]).fill(String(value));
  }
  await page.getByTestId('button-save-okey-leagues').click();
  const thresholdResponse = await thresholdResponsePromise;
  assert.equal(thresholdResponse.status(), 200);
  assert.deepEqual(await thresholdResponse.json(), browserThresholds,
    'the real API must return the thresholds submitted by the browser');
  await page.getByTestId('status-okey-admin-notice').getByText('Lig puan sınırları kaydedildi.').waitFor();
  for (const [key, value] of Object.entries(browserThresholds)) {
    assert.equal(await page.getByTestId(thresholdInputTestIds[key]).inputValue(), String(value));
  }

  const temporaryDays = 1;
  const browserOneDayRequestedAt = Date.now();
  const temporaryVipResponsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/okey/admin/vip'
      && response.request().method() === 'POST');
  await page.getByTestId('input-okey-vip-user').fill(userIds[1]);
  await page.getByTestId('input-okey-vip-days').fill(String(temporaryDays));
  await page.getByTestId('button-grant-okey-vip').click();
  const temporaryVipResponse = await temporaryVipResponsePromise;
  assert.equal(temporaryVipResponse.status(), 200);
  const browserTemporaryVip = await temporaryVipResponse.json();
  assert.equal(browserTemporaryVip.userId, userIds[1]);
  assert.ok(browserTemporaryVip.expiresAt, 'the real API must return a temporary VIP expiry');
  assertExpiryAroundDays(browserTemporaryVip.expiresAt, temporaryDays, browserOneDayRequestedAt);
  await page.getByTestId('status-okey-admin-notice').getByText('Ayrı Okey VIP üyeliği verildi.').waitFor();
  const temporaryVipRow = page.getByTestId('list-active-okey-vip').locator('.round-score-row')
    .filter({ hasText: `LeagueTest1${tag.slice(0, 6)}` });
  await temporaryVipRow.waitFor();
  const oneDayExpiryLabel = `${await page.evaluate((expiresAt) =>
    new Date(expiresAt).toLocaleDateString('tr-TR'), browserTemporaryVip.expiresAt)} · 1 gün kaldı`;
  assert.equal(await temporaryVipRow.locator('small').innerText(), oneDayExpiryLabel,
    'the active Okey VIP list must display the one-day API expiry');

  const maxDurationDays = 3650;
  const browserMaxDurationRequestedAt = Date.now();
  const maxDurationVipResponsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/okey/admin/vip'
      && response.request().method() === 'POST');
  await page.getByTestId('input-okey-vip-user').fill(userIds[2]);
  await page.getByTestId('input-okey-vip-days').fill(String(maxDurationDays));
  await page.getByTestId('button-grant-okey-vip').click();
  const browserMaxDurationVipResponse = await maxDurationVipResponsePromise;
  assert.equal(browserMaxDurationVipResponse.status(), 200);
  const browserMaxDurationVip = await browserMaxDurationVipResponse.json();
  assert.equal(browserMaxDurationVip.userId, userIds[2]);
  assert.ok(browserMaxDurationVip.expiresAt, 'the real API must return the 3650-day VIP expiry');
  assertExpiryAroundDays(browserMaxDurationVip.expiresAt, maxDurationDays, browserMaxDurationRequestedAt);
  await page.getByTestId('status-okey-admin-notice').getByText('Ayrı Okey VIP üyeliği verildi.').waitFor();
  const maxDurationExpiryLabel = `${await page.evaluate((expiresAt) =>
    new Date(expiresAt).toLocaleDateString('tr-TR'), browserMaxDurationVip.expiresAt)} · ${maxDurationDays} gün kaldı`;
  const maxDurationVipRow = page.getByTestId('list-active-okey-vip').locator('.round-score-row')
    .filter({ hasText: `LeagueTest2${tag.slice(0, 6)}` });
  assert.equal(await maxDurationVipRow.locator('small').innerText(), maxDurationExpiryLabel,
    'the active Okey VIP list must display the 3650-day API expiry');

  const reloadedOverviewResponsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/okey/admin'
      && response.request().method() === 'GET');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByTestId('page-okey-admin').waitFor({ timeout: 20_000 });
  const reloadedOverviewResponse = await reloadedOverviewResponsePromise;
  assert.equal(reloadedOverviewResponse.status(), 200,
    'the signed-in owner must reload the VIP list successfully');
  const reloadedOverview = await reloadedOverviewResponse.json();
  const persistedOneDayVip = reloadedOverview.vipMembers.find((member) => member.userId === userIds[1]);
  const persistedMaxDurationVip = reloadedOverview.vipMembers.find((member) => member.userId === userIds[2]);
  assert.ok(persistedOneDayVip, 'the one-day membership must remain active after reload');
  assert.ok(persistedMaxDurationVip, 'the 3650-day membership must remain active after reload');
  assert.equal(Date.parse(persistedOneDayVip.expiresAt), Date.parse(browserTemporaryVip.expiresAt),
    'the one-day expiry timestamp must remain unchanged after reload');
  assert.equal(Date.parse(persistedMaxDurationVip.expiresAt), Date.parse(browserMaxDurationVip.expiresAt),
    'the 3650-day expiry timestamp must remain unchanged after reload');
  for (const [key, value] of Object.entries(browserThresholds)) {
    assert.equal(await page.getByTestId(thresholdInputTestIds[key]).inputValue(), String(value),
      'saved Okey league thresholds must survive an authenticated page reload');
  }
  const reloadedOneDayVipRow = page.getByTestId('list-active-okey-vip').locator('.round-score-row')
    .filter({ hasText: `LeagueTest1${tag.slice(0, 6)}` });
  assert.equal(await reloadedOneDayVipRow.locator('small').innerText(), oneDayExpiryLabel,
    'the one-day expiry must remain visible and unchanged after an authenticated reload');
  const reloadedMaxDurationVipRow = page.getByTestId('list-active-okey-vip').locator('.round-score-row')
    .filter({ hasText: `LeagueTest2${tag.slice(0, 6)}` });
  assert.equal(await reloadedMaxDurationVipRow.locator('small').innerText(), maxDurationExpiryLabel,
    'the 3650-day expiry must remain visible and unchanged after an authenticated reload');
  const adminAudit = await page.getByTestId('list-okey-admin-audit').innerText();
  assert.match(adminAudit, /league thresholds updated/i);
  assert.match(adminAudit, /vip granted/i);
  checks += 1;

  await pool.query('DELETE FROM admin_bootstrap_grants WHERE identifier_hash=$1 AND user_id=$2',
    [testOwnerGrantHash, userIds[0]]);
  const revokedBrowserAccess = await page.evaluate(async (replacementThresholds) => {
    const sessionResponse = await fetch('/api/auth/session');
    const adminReadResponse = await fetch('/api/okey/admin');
    const adminWriteResponse = await fetch('/api/okey/admin/leagues', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(replacementThresholds),
    });
    return {
      sessionStatus: sessionResponse.status,
      adminReadStatus: adminReadResponse.status,
      adminWriteStatus: adminWriteResponse.status,
    };
  }, { noviceMax: 421, rookieMax: 1221, masterMax: 3221 });
  assert.deepEqual(revokedBrowserAccess, {
    sessionStatus: 200,
    adminReadStatus: 403,
    adminWriteStatus: 403,
  }, 'removing the grant must revoke admin access without ending the browser session');
  const thresholdsAfterRevokedWrite = await pool.query(`SELECT novice_max AS "noviceMax",
    rookie_max AS "rookieMax",master_max AS "masterMax"
    FROM okey_league_settings WHERE id=1`);
  assert.deepEqual(thresholdsAfterRevokedWrite.rows[0], browserThresholds,
    'a write from the still-signed-in browser must not change settings after revocation');
  checks += 2;
} finally {
  await browser?.close().catch(() => {});
  if (cleanupReady) {
    await pool.query('DELETE FROM admin_bootstrap_grants WHERE identifier_hash=$1 AND user_id=$2',
      [testOwnerGrantHash, userIds[0]]).catch(() => {});
    await pool.query('DELETE FROM okey_admin_audit WHERE actor_id=ANY($1::text[]) OR target_user_id=ANY($1::text[])', [userIds]).catch(() => {});
    await pool.query(`DELETE FROM okey_games WHERE owner_id=ANY($1::text[])
      OR id IN (SELECT game_id FROM okey_game_players WHERE user_id=ANY($1::text[]))`, [userIds]).catch(() => {});
    await pool.query('DELETE FROM okey_live_connections WHERE user_id=ANY($1::text[])', [userIds]).catch(() => {});
    await pool.query('DELETE FROM okey_vip_memberships WHERE user_id=ANY($1::text[])', [userIds]).catch(() => {});
    await pool.query('DELETE FROM okey_player_scores WHERE user_id=ANY($1::text[])', [userIds]).catch(() => {});
    await pool.query('DELETE FROM community_chat_payment_requests WHERE user_id=ANY($1::text[])', [userIds]).catch(() => {});
    await pool.query('DELETE FROM premium_feature_entitlements WHERE user_id=ANY($1::text[])', [userIds]).catch(() => {});
    await pool.query('DELETE FROM premium_style_preferences WHERE user_id=ANY($1::text[])', [userIds]).catch(() => {});
    await pool.query('DELETE FROM premium_memberships WHERE user_id=ANY($1::text[])', [userIds]).catch(() => {});
    await pool.query('DELETE FROM premium_applications WHERE user_id=ANY($1::text[])', [userIds]).catch(() => {});
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [userIds]).catch(() => {});
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [userIds]).catch(() => {});
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [userIds]).catch(() => {});
    if (previousThresholds) {
      await pool.query(`UPDATE okey_league_settings SET novice_max=$1,rookie_max=$2,master_max=$3,
        updated_by=$4,updated_at=$5::timestamptz WHERE id=1`,
      [previousThresholds.noviceMax, previousThresholds.rookieMax, previousThresholds.masterMax,
        previousThresholds.updatedBy, previousThresholds.updatedAt]).catch(() => {});
    } else {
      await pool.query('DELETE FROM okey_league_settings WHERE id=1').catch(() => {});
    }
    const remaining = await pool.query(`SELECT
      (SELECT count(*)::int FROM okey_games WHERE owner_id=ANY($1::text[])
        OR id IN (SELECT game_id FROM okey_game_players WHERE user_id=ANY($1::text[]))) AS games,
      (SELECT count(*)::int FROM okey_player_scores WHERE user_id=ANY($1::text[])) AS scores,
      (SELECT count(*)::int FROM okey_vip_memberships WHERE user_id=ANY($1::text[])) AS vip,
      (SELECT count(*)::int FROM okey_admin_audit WHERE actor_id=ANY($1::text[])
        OR target_user_id=ANY($1::text[])) AS audit,
      (SELECT count(*)::int FROM community_chat_payment_requests WHERE user_id=ANY($1::text[])) AS billing_requests,
      (SELECT count(*)::int FROM premium_memberships WHERE user_id=ANY($1::text[])) AS premium_memberships,
      (SELECT count(*)::int FROM premium_applications WHERE user_id=ANY($1::text[])) AS premium_applications,
      (SELECT count(*)::int FROM premium_feature_entitlements WHERE user_id=ANY($1::text[])) AS premium_entitlements,
      (SELECT count(*)::int FROM premium_style_preferences WHERE user_id=ANY($1::text[])) AS premium_preferences,
      (SELECT count(*)::int FROM admin_bootstrap_grants WHERE identifier_hash=$2
        AND user_id=ANY($1::text[])) AS test_owner_grants,
      (SELECT count(*)::int FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])) AS accounts,
      (SELECT count(*)::int FROM community_users WHERE id=ANY($1::text[])) AS users`,
    [userIds, testOwnerGrantHash]);
    assert.deepEqual(remaining.rows[0],
      { games: 0, scores: 0, vip: 0, audit: 0, billing_requests: 0, premium_memberships: 0,
        premium_applications: 0, premium_entitlements: 0, premium_preferences: 0,
        test_owner_grants: 0, accounts: 0, users: 0 },
      'synthetic Okey league records and accounts must be cleaned up');
    if (previousThresholds) {
      const restored = await pool.query(`SELECT novice_max AS "noviceMax",rookie_max AS "rookieMax",
        master_max AS "masterMax",updated_by AS "updatedBy",updated_at::text AS "updatedAt"
        FROM okey_league_settings WHERE id=1`);
      assert.deepEqual(restored.rows[0], previousThresholds,
        'development Okey league thresholds must be restored exactly');
    } else {
      const restored = await pool.query('SELECT 1 FROM okey_league_settings WHERE id=1');
      assert.equal(restored.rowCount, 0, 'new Okey league settings row must be removed');
    }
    checks += 1;
  }
  await pool.end();
}

console.log(`Development-only Okey API, signed-in admin browser, VIP, ranking, authorization, kick, and cleanup checks passed: ${checks}`);
