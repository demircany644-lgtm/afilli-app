import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { communityChatRoomProofObject } from '../src/lib/bulletin-storage.ts';

if (process.env.NODE_ENV === 'production' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Development-only browser test: REPLIT_DEV_DOMAIN is required.');
}

const tag = randomUUID().replaceAll('-', '');
const baseOrigin = new URL(process.env.AFILLI_WEB_BASE_URL ?? `https://${process.env.REPLIT_DEV_DOMAIN}`).origin;
const apiBase = `${baseOrigin}/api`;
const password = `Layout-${randomUUID()}-Aa9!`;
const memberIds = ['desktop', 'tablet', 'mobile'].map((label) => `chat_layout_${tag}_${label}`);
const rosterId = `chat_layout_${tag}_roster`;
const adminId = `chat_layout_${tag}_admin`;
const grantId = `chat_layout_${tag}_grant`;
const userIds = [...memberIds, rosterId, adminId, grantId];
const accountEmails = userIds.map((_, index) => `chat-layout-${tag}-${index}@example.com`);
const memberNicknames = ['Masaustu', 'TabletTest', 'MobilTest'];
const rosterNickname = `Roster${tag.slice(0, 6)}`;
const grantNickname = `Grant${tag.slice(0, 6)}`;
const planId = randomUUID();
const planKey = `layout-${tag.slice(0, 16)}`;
const planName = `Layout Deneme ${tag.slice(0, 6)}`;
let browser;
let checks = 0;

async function api(path, token, method = 'GET', data, expectedStatus = 200) {
  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const text = await response.clone().text();
  assert.equal(response.status, expectedStatus,
    `${method} ${path} expected ${expectedStatus}, received ${response.status}: ${text}`);
  checks++;
  return {
    response,
    data: text ? JSON.parse(text) : null,
  };
}

async function addWebSession(context, email, expectedUserId) {
  const login = await api('/auth/login', null, 'POST', { email, password }, 200);
  assert.ok(login.data.token, 'native login must return a development session token');
  const handoff = await api('/auth/web-handoff', login.data.token, 'POST', {}, 201);
  const exchanged = await api('/auth/web-handoff/exchange', null, 'POST', { code: handoff.data.code }, 200);
  assert.equal(exchanged.data.user.id, expectedUserId);
  const cookie = exchanged.response.headers.get('set-cookie')?.split(';', 1)[0];
  assert.ok(cookie, 'web handoff must set the signed-in browser cookie');
  const separator = cookie.indexOf('=');
  await context.addCookies([{
    name: cookie.slice(0, separator),
    value: cookie.slice(separator + 1),
    domain: new URL(baseOrigin).hostname,
    path: '/api',
    httpOnly: true,
    secure: new URL(baseOrigin).protocol === 'https:',
    sameSite: 'None',
  }]);
  return login.data.token;
}

async function assertNoHorizontalOverflow(page, label) {
  const dimensions = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    offscreen: [...document.querySelectorAll('body *')].flatMap((element) => {
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height) return [];
      return rect.left < -1 || rect.right > window.innerWidth + 1
        ? [`${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}`]
        : [];
    }).slice(0, 8),
  }));
  const widest = Math.max(dimensions.document, dimensions.body);
  assert.ok(widest <= dimensions.viewport && dimensions.offscreen.length === 0,
    `${label} has horizontal overflow: document ${widest}px, viewport ${dimensions.viewport}px; offscreen elements: ${dimensions.offscreen.join(', ')}`);
  checks++;
}

async function createFixtures() {
  const settings = (await pool.query(
    'SELECT bank_name,iban,payee_name,payment_description FROM community_chat_membership_settings WHERE id=true',
  )).rows[0];
  assert.ok(settings?.iban, 'chat membership bank settings must be configured for the checkout test');

  const passwordHash = await hashPassword(password);
  for (let index = 0; index < userIds.length; index++) {
    const id = userIds[index];
    const nickname = index < memberIds.length
      ? memberNicknames[index]
      : id === rosterId ? rosterNickname
        : id === adminId ? `LayoutAdmin${tag.slice(0, 4)}` : grantNickname;
    const role = id === adminId ? 'superadmin' : 'user';
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, nickname]);
    await pool.query(
      `INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified,role)
       VALUES($1,$2,$3,true,$4)`,
      [id, accountEmails[index], passwordHash, role],
    );
  }

  await pool.query(
    `INSERT INTO community_chat_membership_plans(
       id,plan_key,tier,name,price_try,duration_days,features,enabled,sort_order)
     VALUES($1,$2,'vip',$3,99,30,'["Rozet","Sohbet görünümü"]'::jsonb,true,0)`,
    [planId, planKey, planName],
  );
  await pool.query(
    `INSERT INTO community_chat_memberships(
       user_id,tier,plan_name,source,features,starts_at,expires_at,granted_by)
     VALUES($1,'premium','Layout roster test','admin','[]'::jsonb,now(),now()+interval '30 days',$2)`,
    [rosterId, adminId],
  );
  return settings;
}

async function runBrowserFlow(settings) {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    ?? (existsSync('/repl/tools/bin/chromium') ? '/repl/tools/bin/chromium' : undefined);
  browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ['--no-sandbox'],
  });

  const sizes = [
    { key: 'desktop', width: 1440, height: 960 },
    { key: 'tablet', width: 834, height: 1112 },
    { key: 'mobile', width: 390, height: 844 },
  ];
  const memberContexts = [];
  let adminContext;
  try {
    const memberPages = [];
    for (let index = 0; index < memberIds.length; index++) {
      const context = await browser.newContext({
        viewport: { width: sizes[index].width, height: sizes[index].height },
      });
      memberContexts.push(context);
      await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseOrigin });
      const page = await context.newPage();
      await addWebSession(context, accountEmails[index], memberIds[index]);
      memberPages.push(page);
    }

    adminContext = await browser.newContext({
      viewport: { width: sizes[0].width, height: sizes[0].height },
    });
    const adminToken = await addWebSession(adminContext, accountEmails[userIds.indexOf(adminId)], adminId);

    for (let index = 0; index < sizes.length; index++) {
      const size = sizes[index];
      const memberPage = memberPages[index];
      await memberPage.setViewportSize({ width: size.width, height: size.height });
      await memberPage.goto(`${baseOrigin}/sohbet`, { waitUntil: 'domcontentloaded' });
      await memberPage.getByTestId('page-chat-salon').waitFor();

      // Open membership from the hamburger menu and check that the selected
      // plan remains reachable at every viewport size.
      await memberPage.getByTestId('button-chat-navigation').click();
      await memberPage.getByTestId('menu-chat-navigation').waitFor();
      await memberPage.getByTestId('button-open-chat-membership-navigation').click();
      const membershipDialog = memberPage.getByTestId('dialog-chat-membership');
      await membershipDialog.waitFor();
      await memberPage.getByTestId(`card-chat-plan-${planId}`).waitFor();
      await memberPage.getByTestId(`radio-chat-plan-${planId}`).check();
      await assertNoHorizontalOverflow(memberPage, `${size.key} plan selector`);

      const createResponsePromise = memberPage.waitForResponse((response) =>
        response.request().method() === 'POST'
        && new URL(response.url()).pathname.endsWith('/community-chat/payment-requests'));
      await memberPage.getByTestId('button-create-membership-checkout').click();
      const createResponse = await createResponsePromise;
      assert.equal(createResponse.status(), 201, `${size.key} checkout creation`);
      const created = await createResponse.json();
      const paymentId = created.request.id;
      await memberPage.getByTestId('panel-chat-bank-details').waitFor();
      assert.equal(await memberPage.getByTestId('text-membership-iban').innerText(), settings.iban);
      await assertNoHorizontalOverflow(memberPage, `${size.key} IBAN checkout`);

      await memberPage.getByTestId('button-copy-chat-membership-iban').click();
      await memberPage.getByText('Kopyalandı').waitFor();
      assert.equal(await memberPage.evaluate(() => navigator.clipboard.readText()), settings.iban,
        `${size.key} copy IBAN action`);
      checks++;

      const reference = `LAYOUT-${tag.slice(0, 8)}-${size.key}`;
      await memberPage.getByTestId('input-chat-payment-date').fill(new Date().toISOString().slice(0, 10));
      await memberPage.getByTestId('input-chat-payment-reference').fill(reference);
      const receipt = await sharp({
        create: {
          width: 64,
          height: 64,
          channels: 3,
          background: { r: 72 + index * 40, g: 130, b: 190 },
        },
      }).png().toBuffer();
      await memberPage.getByTestId('input-chat-payment-receipt').setInputFiles({
        name: `layout-receipt-${size.key}.png`,
        mimeType: 'image/png',
        buffer: receipt,
      });
      await memberPage.getByTestId('button-submit-chat-payment').click();
      await memberPage.getByTestId('status-chat-payment-submitted').waitFor();
      await assertNoHorizontalOverflow(memberPage, `${size.key} receipt upload`);
      await memberPage.goto(`${baseOrigin}/profil`, { waitUntil: 'domcontentloaded' });
      const profileSubscription = memberPage.getByTestId('card-profile-subscription');
      await profileSubscription.waitFor();
      assert.match(await profileSubscription.innerText(), /Ödeme onayı bekleniyor/);
      assert.match(await memberPage.getByTestId('profile-account-role').innerText(), /Hesap rolü: Kullanıcı/);
      await assertNoHorizontalOverflow(memberPage, `${size.key} profile subscription status`);

      // Open the real administrator queue, receipt image, bank/plan settings,
      // and membership roster for the same request at the matching viewport.
      const adminPage = await adminContext.newPage();
      await adminPage.setViewportSize({ width: size.width, height: size.height });
      await adminPage.goto(`${baseOrigin}/sohbet`, { waitUntil: 'domcontentloaded' });
      await adminPage.getByTestId('page-chat-salon').waitFor();
      await adminPage.getByTestId('button-chat-navigation').click();
      await adminPage.getByTestId('button-open-chat-management').click();
      const membershipAdmin = adminPage.getByTestId('panel-chat-membership-admin');
      await membershipAdmin.waitFor();
      const queueCard = adminPage.getByTestId(`card-chat-payment-review-${paymentId}`);
      await queueCard.waitFor();
      assert.match(await queueCard.innerText(), new RegExp(planName));
      assert.match(await queueCard.innerText(), /İncelemede/);
      await assertNoHorizontalOverflow(adminPage, `${size.key} review queue`);

      const previewButton = adminPage.getByTestId(`button-view-chat-receipt-${paymentId}`);
      const receiptResponsePromise = adminPage.waitForResponse((response) =>
        response.request().method() === 'GET'
        && new URL(response.url()).pathname.endsWith(`/community-chat/payment-requests/${paymentId}/receipt`));
      const popupPromise = adminContext.waitForEvent('page');
      await previewButton.click();
      const [receiptPage, receiptResponse] = await Promise.all([popupPromise, receiptResponsePromise]);
      assert.equal(receiptResponse.status(), 200, `${size.key} administrator receipt preview`);
      assert.match(receiptResponse.headers()['content-type'] ?? '', /image\/jpeg/);
      await receiptPage.waitForURL(/^blob:/);
      await receiptPage.waitForLoadState('load');
      assert.match(receiptPage.url(), /^blob:/);
      checks += 2;
      await receiptPage.close();
      await assertNoHorizontalOverflow(adminPage, `${size.key} receipt preview return`);

      const settingsField = adminPage.getByTestId('input-chat-admin-iban');
      await settingsField.scrollIntoViewIfNeeded();
      assert.equal(await settingsField.inputValue(), settings.iban, `${size.key} admin bank settings`);
      const configuredPlanKeys = await adminPage.locator('input[data-testid^="input-chat-admin-plan-key-"]')
        .evaluateAll((inputs) => inputs.map((input) => input.value));
      assert.ok(configuredPlanKeys.includes(planKey), `${size.key} admin plan settings`);
      await assertNoHorizontalOverflow(adminPage, `${size.key} bank and plan settings`);

      const rosterCard = adminPage.locator(`[data-testid^="card-chat-membership-${rosterId}-"]`);
      await rosterCard.scrollIntoViewIfNeeded();
      await rosterCard.waitFor();
      assert.match(await rosterCard.innerText(), /Etkin/);
      assert.match(await rosterCard.innerText(), /Hesap rolü: Kullanıcı/);
      if (index === 0) {
        const searchUser = adminPage.getByTestId('input-grant-chat-membership-user');
        await searchUser.fill(grantNickname);
        const candidate = adminPage.getByTestId(`button-select-chat-membership-user-${grantId}`);
        await candidate.waitFor();
        await candidate.click();
        await adminPage.getByTestId('select-grant-chat-membership-plan').selectOption(planKey);
        const localDate = (date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
        const startDate = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const endDate = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
        await adminPage.getByTestId('input-grant-chat-membership-start').fill(localDate(startDate));
        await adminPage.getByTestId('input-grant-chat-membership-end').fill(localDate(endDate));
        await adminPage.getByTestId('input-grant-chat-membership-reason').fill('Test için yetkili paket ataması.');
        await adminPage.getByTestId('button-grant-chat-membership').click();
        await adminPage.getByTestId('status-chat-membership-admin').waitFor();
        const assignedCard = adminPage.locator(`[data-testid^="card-chat-membership-${grantId}-"]`);
        await assignedCard.waitFor();
        const assignedText = await assignedCard.innerText();
        assert.match(assignedText, /SOHBET V[İI]P/);
        assert.match(assignedText, /Hesap rolü: Kullanıcı/);
        assert.match(assignedText, /Etkin/);
        const persistedRoster = await api('/admin/community-chat/memberships', adminToken, 'GET', undefined, 200);
        const assignedRecord = persistedRoster.data.items.find((item) => item.userId === grantId);
        assert.equal(assignedRecord.tier, 'vip');
        assert.equal(assignedRecord.accountRole, 'user');
        checks += 4;
      }
      await assertNoHorizontalOverflow(adminPage, `${size.key} membership roster`);
      await adminPage.close();
      await memberPage.close();
    }
  } finally {
    await Promise.allSettled(memberContexts.map((context) => context.close()));
    await adminContext?.close().catch(() => {});
    await browser?.close().catch(() => {});
    browser = undefined;
  }
}

let settingsSnapshot;
try {
  settingsSnapshot = await createFixtures();
  await runBrowserFlow(settingsSnapshot);
  console.log(`PASS ${checks} responsive signed-in membership checks at desktop, tablet, and mobile widths.`);
} finally {
  await browser?.close().catch(() => {});
  try {
    const cleanupErrors = [];
    let requests = [];
    try {
      requests = (await pool.query(
        `SELECT id,receipt_client_id FROM community_chat_payment_requests WHERE user_id=ANY($1::text[])`,
        [userIds],
      )).rows;
    } catch (error) {
      cleanupErrors.push(new Error(`Could not find test receipts for removal: ${String(error)}`));
    }
    const proofDeletes = await Promise.allSettled(requests.flatMap((request) => request.receipt_client_id
      ? [
        communityChatRoomProofObject(`${request.id}/${request.receipt_client_id}/source`).delete({ ignoreNotFound: true }),
        communityChatRoomProofObject(`${request.id}/${request.receipt_client_id}/receipt.jpg`).delete({ ignoreNotFound: true }),
      ]
      : []));
    cleanupErrors.push(...proofDeletes
      .filter((result) => result.status === 'rejected')
      .map((result) => result.reason));
    const requestIds = requests.map((request) => request.id);
    const cleanupSteps = [
      ['payment events', () => requestIds.length
        ? pool.query('DELETE FROM community_chat_payment_events WHERE request_id=ANY($1::uuid[])', [requestIds])
        : Promise.resolve()],
      ['payment requests', () => requestIds.length
        ? pool.query('DELETE FROM community_chat_payment_requests WHERE id=ANY($1::uuid[])', [requestIds])
        : Promise.resolve()],
      ['test memberships', () => pool.query(
        'DELETE FROM community_chat_memberships WHERE user_id=ANY($1::text[]) OR granted_by=ANY($1::text[])',
        [userIds],
      )],
      ['membership preferences', () => pool.query(
        'DELETE FROM community_chat_membership_preferences WHERE user_id=ANY($1::text[])', [userIds],
      )],
      ['test plan', () => pool.query('DELETE FROM community_chat_membership_plans WHERE id=$1', [planId])],
      ['web handoffs', () => pool.query('DELETE FROM afilli_auth_codes WHERE user_id=ANY($1::text[])', [userIds])],
      ['sessions', () => pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [userIds])],
      ['test accounts', () => pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [userIds])],
      ['test users', () => pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [userIds])],
    ];
    for (const [label, cleanup] of cleanupSteps) {
      try {
        await cleanup();
      } catch (error) {
        cleanupErrors.push(new Error(`Could not remove ${label}: ${String(error)}`));
      }
    }
    try {
      const residue = (await pool.query(
        `SELECT
          (SELECT count(*)::int FROM community_users WHERE id=ANY($1::text[])) AS users,
          (SELECT count(*)::int FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])) AS accounts,
          (SELECT count(*)::int FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])) AS sessions,
          (SELECT count(*)::int FROM afilli_auth_codes WHERE user_id=ANY($1::text[])) AS codes,
          (SELECT count(*)::int FROM community_chat_membership_plans WHERE id=$2) AS plans,
          (SELECT count(*)::int FROM community_chat_memberships WHERE user_id=ANY($1::text[]) OR granted_by=ANY($1::text[])) AS memberships,
          (SELECT count(*)::int FROM community_chat_payment_requests WHERE user_id=ANY($1::text[])) AS payments`,
        [userIds, planId],
      )).rows[0];
      if (Object.values(residue).some((count) => count !== 0)) {
        cleanupErrors.push(new Error(`Disposable membership test rows remain: ${JSON.stringify(residue)}`));
      }
    } catch (error) {
      cleanupErrors.push(new Error(`Could not verify test data cleanup: ${String(error)}`));
    }
    assert.equal(cleanupErrors.length, 0,
      `Test cleanup failed: ${cleanupErrors.map(String).join('; ')}`);
  } finally {
    await pool.end();
  }
}
