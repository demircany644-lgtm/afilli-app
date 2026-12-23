import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import {
  isAccessibleStaffRoleAppearance,
  staffIdentitySql,
  staffRoleColorContrastRatio,
} from '../src/lib/staff-styling.ts';

const base = process.env.AFILLI_API_BASE_URL?.replace(/\/+$/, '')
  ?? (process.env.REPLIT_DEV_DOMAIN ? `https://${process.env.REPLIT_DEV_DOMAIN}/api` : null);
const appOrigin = base ? new URL(base).origin : null;
if (process.env.NODE_ENV === 'production' || !base) {
  throw new Error('Synthetic development sessions only');
}

const tag = randomUUID().replaceAll('-', '');
const users = ['a', 'b', 'staff', 'admin', 'super', 'operator', 'management', 'master']
  .map(name => `af_cht_pref_${tag}_${name}`);
const emails = ['a', 'b', 'staff', 'admin', 'super', 'operator', 'management', 'master']
  .map(name => `cht-pref-${name}-${tag}@example.com`);
const password = `Synthetic-${randomUUID()}`;
const colors = ['blue', 'purple', 'ice_blue', 'orange', 'burgundy'];
let checks = 0;
let guestUserId = null;
let roleAdminToken = null;
let originalStaffAppearances = null;
let staffAppearancesTouched = false;
let browser = null;
const preference = (roomColor, staffTextColor = null, staffBubbleColor = null, canCustomizeStaffStyle = false, staffNameColor = null) => ({
  roomColor, staffTextColor, staffBubbleColor, staffNameColor, canCustomizeStaffStyle,
});

async function api(path, token = null, method = 'GET', data, expected = 200) {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const body = await response.clone().text();
  assert.equal(response.status, expected, `${method} ${path}: ${body}`);
  checks++;
  return expected === 204 ? null : JSON.parse(body);
}

try {
  const passwordHash = await hashPassword(password);
  for (let index = 0; index < users.length; index++) {
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [
      users[index], `Room Color Test ${index + 1} ${tag.slice(0, 6)}`,
    ]);
    await pool.query(
      'INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified,role) VALUES($1,$2,$3,true,$4)',
      [users[index], emails[index], passwordHash,
        ['user', 'user', 'vip', 'admin', 'superadmin', 'operator', 'management', 'master'][index]],
    );
  }

  const sessions = await Promise.all(emails.map(email => api('/auth/login', null, 'POST', { email, password })));
  const [firstUser, secondUser, staffUser, adminUser, superAdminUser] = sessions.map(session => session.token);
  roleAdminToken = adminUser;
  await api('/community-chat/preferences', null, 'GET', undefined, 401);

  const roomId = '00000000-0000-0000-0000-000000000000';
  assert.equal((await api(`/community-chat/state?roomId=${roomId}`, firstUser)).roomId, roomId);
  assert.ok((await api(`/community-chat/rooms`, firstUser)).rooms.some(room => room.id === roomId));
  assert.ok(Array.isArray((await api(`/community-chat/online?roomId=${roomId}`, firstUser)).items));
  assert.ok(Array.isArray((await api(`/community-chat/messages?roomId=${roomId}`, firstUser)).items));
  const writerRoomAvailable = await pool.query(`SELECT 1 FROM community_chat_rooms WHERE id=$1
    AND closed_at IS NULL AND archived_at IS NULL AND (expires_at IS NULL OR expires_at>now())`,
  ['1a000000-0000-4000-8000-000000000001']);
  if (writerRoomAvailable.rowCount) {
    const guest = await api('/community-chat/guest-session', null, 'POST', {}, 201);
    guestUserId = guest.userId;
    const abortStream = new AbortController();
    const streamResponse = await fetch(`${base}/community-chat-events`, {
      headers: { 'X-Afilli-Client': 'native', 'X-Afilli-Chat-Guest': guest.token },
      signal: abortStream.signal,
    });
    assert.equal(streamResponse.status, 200, 'a valid in-app guest session should open the community event stream');
    const streamReader = streamResponse.body.getReader();
    const firstEvent = await streamReader.read();
    assert.match(new TextDecoder().decode(firstEvent.value), /"kind":"ready"/);
    abortStream.abort();
    await streamReader.cancel().catch(() => {});
    checks++;
  }

  assert.deepEqual(await api('/community-chat/preferences', firstUser), preference(null));
  assert.deepEqual(await api('/community-chat/preferences', secondUser), preference(null));
  assert.deepEqual(await api('/community-chat/preferences', staffUser), preference(null));

  for (const roomColor of colors) {
    const saved = await api('/community-chat/preferences', firstUser, 'PUT', { roomColor });
    assert.deepEqual(saved, preference(roomColor));
    assert.deepEqual(await api('/community-chat/preferences', firstUser), preference(roomColor));
  }
  const firstUserSecondDevice = (await api('/auth/login', null, 'POST', { email: emails[0], password })).token;
  assert.deepEqual(await api('/community-chat/preferences', firstUserSecondDevice), preference('burgundy'),
    'A second session for the same account must load its saved personal color.');

  const forgedOwnerAttempt = await api('/community-chat/preferences', firstUser, 'PUT', {
    roomColor: 'orange',
    userId: users[1],
  });
  assert.deepEqual(forgedOwnerAttempt, preference('orange'));
  assert.deepEqual(await api('/community-chat/preferences', secondUser), preference(null),
    'A client-supplied user ID must not change another account preference.');

  await api('/community-chat/users/' + users[1] + '/message-style-permission', firstUser, 'PUT', { enabled: true }, 403);
  await api('/community-chat/users/' + users[3] + '/message-style-permission', adminUser, 'PUT', { enabled: true }, 403);
  await api('/community-chat/users/' + users[4] + '/message-style-permission', adminUser, 'PUT', { enabled: true }, 403);
  const grant = await api('/community-chat/users/' + users[2] + '/message-style-permission', adminUser, 'PUT', { enabled: true });
  assert.deepEqual(grant, { userId: users[2], enabled: true }); checks++;
  assert.deepEqual(await api('/community-chat/preferences', staffUser), preference(null, null, null, true));
  await pool.query(`INSERT INTO chat_room_presence(room_id,user_id,connection_id,expires_at)
    SELECT $1::uuid,present_user.user_id,gen_random_uuid(),now()+interval '5 minutes'
    FROM unnest($2::text[]) AS present_user(user_id)`,
  [roomId, users]);
  const regularOnline = await api(`/community-chat/online?roomId=${roomId}`, firstUser);
  assert.equal(regularOnline.items.find(user => user.id === users[2])?.canCustomizeStaffStyle, false); checks++;
  const adminOnline = await api(`/community-chat/online?roomId=${roomId}`, adminUser);
  assert.equal(adminOnline.items.find(user => user.id === users[2])?.canCustomizeStaffStyle, true); checks++;
  const publicStaff = regularOnline.items.find(user => user.id === users[2]);
  const managerStaff = adminOnline.items.find(user => user.id === users[2]);
  assert.deepEqual(Object.keys(publicStaff.staff).sort(), ['color']);
  assert.equal(publicStaff.staff.role, undefined);
  assert.equal(publicStaff.staff.label, undefined);
  assert.equal(publicStaff.membershipTier, null, 'The VIP account role must not become a paid chat membership.');
  assert.equal(managerStaff.staff.role, 'vip');
  assert.equal(managerStaff.staff.label, 'VIP');
  for (const [index, role] of [[2, 'vip'], [3, 'admin'], [4, 'superadmin'], [5, 'operator'], [6, 'management'], [7, 'master']]) {
    const publicIdentity = regularOnline.items.find(user => user.id === users[index]).staff;
    const managerIdentity = adminOnline.items.find(user => user.id === users[index]).staff;
    assert.deepEqual(Object.keys(publicIdentity).sort(), ['color'], `Public viewers must not receive ${role} identity details.`);
    assert.equal(publicIdentity.role, undefined);
    assert.equal(publicIdentity.label, undefined);
    assert.equal(managerIdentity.role, role, `Managers should receive the actual ${role} role.`);
    assert.ok(managerIdentity.label);
    const publicProfile = await api(`/profiles/${users[index]}`, firstUser);
    const managerProfile = await api(`/profiles/${users[index]}`, adminUser);
    assert.deepEqual(Object.keys(publicProfile.staff).sort(), ['color'], `Public profiles must hide ${role} details.`);
    assert.equal(publicProfile.staff.role, undefined);
    assert.equal(managerProfile.staff.role, role, `Manager profiles should retain the actual ${role} role.`);
  }
  assert.equal((await api('/admin/community-chat/staff-roles', firstUser, 'GET', undefined, 403)).items, undefined);
  originalStaffAppearances = await api('/admin/community-chat/staff-roles', adminUser);
  const originalVip = originalStaffAppearances.items.find(item => item.role === 'vip');
  assert.ok(originalVip);
  await api('/admin/community-chat/staff-roles', adminUser, 'PUT', {
    items: originalStaffAppearances.items.map(item => item.role === 'vip'
      ? { ...item, badgeTextColor: item.color }
      : item),
  }, 400);
  const updatedAppearances = {
    items: originalStaffAppearances.items.map(item => item.role === 'vip'
      ? { ...item, color: '#123456', badgeTextColor: '#FFFFFF' }
      : item),
  };
  await api('/admin/community-chat/staff-roles', adminUser, 'PUT', updatedAppearances);
  staffAppearancesTouched = true;
  const updatedPublicStaff = (await api(`/community-chat/online?roomId=${roomId}`, firstUser)).items.find(user => user.id === users[2]);
  const updatedManagerStaff = (await api(`/community-chat/online?roomId=${roomId}`, adminUser)).items.find(user => user.id === users[2]);
  assert.deepEqual(Object.keys(updatedPublicStaff.staff).sort(), ['color']);
  assert.equal(updatedPublicStaff.staff.color, '#123456');
  assert.equal(updatedManagerStaff.staff.role, 'vip');
  assert.equal(updatedManagerStaff.staff.color, '#123456');
  await api('/admin/community-chat/staff-roles', adminUser, 'PUT', originalStaffAppearances);
  staffAppearancesTouched = false;
  await api('/community-chat/preferences', firstUser, 'PUT', { staffTextColor: 'black', staffBubbleColor: 'gold' }, 403);
  await api('/community-chat/preferences', firstUser, 'PUT', {
    roomColor: 'blue', staffTextColor: 'black', staffBubbleColor: 'gold', role: 'superadmin',
  }, 403);
  const staffSaved = await api('/community-chat/preferences', staffUser, 'PUT', {
    staffTextColor: 'black', staffBubbleColor: 'gold', staffNameColor: 'black',
  });
  assert.deepEqual(staffSaved, preference(null, 'black', 'gold', true, 'black'));
  const styleSql = staffIdentitySql('$1');
  const grantedStyle = (await pool.query(`SELECT ${styleSql.staffStyle} AS style`, [users[2]])).rows[0].style;
  assert.deepEqual(grantedStyle, { textColor: '#16151A', bubbleColor: '#FFC94A', nameColor: '#16151A' }); checks++;
  await api('/community-chat/preferences', staffUser, 'PUT', {
    staffTextColor: 'white', staffBubbleColor: 'gold', staffNameColor: 'black',
  }, 400);
  assert.deepEqual(await api('/community-chat/preferences', staffUser), preference(null, 'black', 'gold', true, 'black'));
  assert.deepEqual(await api('/community-chat/preferences', staffUser, 'PUT', {
    staffTextColor: null, staffBubbleColor: null, staffNameColor: null,
  }), preference(null, null, null, true));
  await api('/community-chat/users/' + users[2] + '/message-style-permission', adminUser, 'PUT', { enabled: false });
  assert.deepEqual(await api('/community-chat/preferences', staffUser), preference(null));
  assert.equal((await pool.query(`SELECT ${styleSql.staffStyle} AS style`, [users[2]])).rows[0].style, null); checks++;
  await api('/community-chat/preferences', staffUser, 'PUT', {
    staffTextColor: 'black', staffBubbleColor: 'gold', staffNameColor: 'black',
  }, 403);

  await api('/community-chat/preferences', firstUser, 'PUT', { roomColor: 'green' }, 400);
  await api('/community-chat/preferences', firstUser, 'PUT', { roomColor: '#ffffff' }, 400);
  assert.deepEqual(await api('/community-chat/preferences', firstUser), preference('orange'),
    'Invalid color values must leave the saved preference unchanged.');
  assert.deepEqual(await api('/community-chat/preferences', firstUser, 'PUT', { roomColor: null }), preference(null),
    'Resetting the personal room color must clear the saved preference.');
  assert.deepEqual(await api('/community-chat/preferences', firstUser), preference(null),
    'A fresh preference read must return the shared default after reset.');
  assert.deepEqual(await api('/community-chat/preferences', firstUserSecondDevice), preference(null),
    'A second device session must observe the account-wide reset.');
  assert.deepEqual(await api('/community-chat/preferences', secondUser), preference(null),
    'Resetting one account must not affect another account.');
  await api('/community-chat/users/' + users[0] + '/message-style-permission', adminUser, 'PUT', { enabled: true });
  assert.deepEqual(await api('/community-chat/preferences', firstUser), preference(null, null, null, true));
  await api('/community-chat/preferences', firstUser, 'PUT', {
    staffTextColor: 'black', staffBubbleColor: 'gold', staffNameColor: 'burgundy',
  });
  assert.deepEqual(await api('/community-chat/preferences', firstUser), preference(null, 'black', 'gold', true, 'burgundy'));
  await api('/community-chat/users/' + users[0] + '/message-style-permission', adminUser, 'PUT', { enabled: false });
  assert.deepEqual(await api('/community-chat/preferences', firstUser), preference(null));
  assert.equal((await pool.query(`SELECT ${styleSql.staffStyle} AS style`, [users[0]])).rows[0].style, null); checks++;

  staffAppearancesTouched = true;
  for (const item of originalStaffAppearances.items) {
    await pool.query(`INSERT INTO community_chat_staff_role_appearances(role,color,badge_text_color,updated_at)
      VALUES($1,$2,$2,now()) ON CONFLICT(role) DO UPDATE SET
        color=excluded.color,badge_text_color=excluded.badge_text_color,updated_at=now()`,
    [item.role, item.color]);
  }

  browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {}),
  });
  const loginInBrowser = async (email) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.route('**/*', route =>
      route.request().resourceType() === 'image' ? route.abort() : route.continue());
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto(`${appOrigin}/giris`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('input-email').fill(email);
    await page.getByTestId('input-password').fill(password);
    const loginResponse = page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/auth/login' && response.request().method() === 'POST');
    await page.getByTestId('button-login').click();
    assert.equal((await loginResponse).status(), 200, 'Synthetic user should log in through the real web form.');
    await page.waitForFunction(() => window.location.pathname === '/', null, { timeout: 30_000 });
    return { context, page, pageErrors };
  };

  const adminBrowser = await loginInBrowser(emails[3]);
  await adminBrowser.page.goto(`${appOrigin}/profil/${users[2]}`, { waitUntil: 'domcontentloaded' });
  await adminBrowser.page.getByTestId('badge-profile-staff-role').waitFor({ state: 'visible', timeout: 30_000 });
  assert.equal(await adminBrowser.page.getByTestId('badge-profile-staff-role').innerText(), 'VIP',
    'A manager should see the actual staff role badge on a web profile.');
  await adminBrowser.page.goto(`${appOrigin}/sohbet`, { waitUntil: 'domcontentloaded' });
  await adminBrowser.page.getByTestId('page-chat-salon').waitFor({ state: 'visible', timeout: 30_000 });
  await adminBrowser.page.getByTestId('button-chat-navigation').click();
  await adminBrowser.page.getByTestId('button-open-chat-management').click();
  await adminBrowser.page.getByTestId('admin-staff-role-appearance').waitFor({ state: 'visible', timeout: 30_000 });
  await adminBrowser.page.getByTestId('staff-role-color-vip').waitFor({ state: 'visible', timeout: 30_000 });
  assert.equal(await adminBrowser.page.locator('[data-testid^="staff-role-color-"]').count(), 6,
    'The web admin panel should render all six persistent role color settings.');
  for (const original of originalStaffAppearances.items) {
    const row = adminBrowser.page.getByTestId(`staff-role-color-${original.role}`);
    const colorInputs = row.locator('input[type="color"]');
    const background = (await colorInputs.nth(0).inputValue()).toUpperCase();
    const badgeText = (await colorInputs.nth(1).inputValue()).toUpperCase();
    assert.equal(background, original.color.toUpperCase(), `${original.role}: preserve its saved background color`);
    assert.ok(['#000000', '#FFFFFF'].includes(badgeText), `${original.role}: automatically choose black or white`);
    assert.ok(staffRoleColorContrastRatio(badgeText, background) >= 4.5,
      `${original.role}: verify 4.5:1 before saving`);
    checks++;
  }
  const vipRow = adminBrowser.page.getByTestId('staff-role-color-vip');
  const vipNameColor = vipRow.locator('input[type="color"]').nth(0);
  const readVipPreviewStyles = async () => Promise.all([
    adminBrowser.page.getByTestId('staff-role-chat-preview-vip'),
    adminBrowser.page.getByTestId('staff-role-profile-preview-vip'),
  ].map(async preview => preview.evaluate(node => {
    const spans = [...node.querySelectorAll('span')];
    const name = spans.find(span => span.textContent === 'Afilli Okuru');
    const badge = spans.find(span => span.textContent === 'VIP');
    const rgb = value => value.match(/\d+/g)?.slice(0, 3).map(Number) ?? [];
    const colorHex = value => {
      const [red, green, blue] = rgb(value);
      return `#${[red, green, blue].map(channel => channel.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
    };
    return {
      nameColor: colorHex(getComputedStyle(name).color),
      badgeBackground: colorHex(getComputedStyle(badge).backgroundColor),
      badgeTextColor: colorHex(getComputedStyle(badge).color),
    };
  })));
  await vipNameColor.evaluate((input, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, '#123456');
  await adminBrowser.page.waitForFunction(() =>
    document.querySelector('[data-testid="staff-role-color-vip"] input[type="color"]')?.value === '#123456');
  const draftPreviewStyles = await readVipPreviewStyles();
  assert.equal(draftPreviewStyles.length, 2);
  for (const [index, preview] of draftPreviewStyles.entries()) {
    assert.equal(preview.badgeBackground, '#123456',
      `The ${index === 0 ? 'chat' : 'profile'} preview immediately reflects the changed VIP color.`);
    assert.ok(staffRoleColorContrastRatio(preview.badgeTextColor, preview.badgeBackground) >= 4.5,
      `The ${index === 0 ? 'chat' : 'profile'} role badge remains readable while editing.`);
    const nameSurface = index === 0 ? '#FFFFFF' : '#1D0008';
    assert.ok(staffRoleColorContrastRatio(preview.nameColor, nameSurface) >= 4.5,
      `The ${index === 0 ? 'chat' : 'profile'} example keeps its account name readable.`);
  }
  assert.equal(await adminBrowser.page.getByTestId('button-save-staff-role-colors').isDisabled(), false,
    'A valid changed color enables saving.');
  const saveResponse = adminBrowser.page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/admin/community-chat/staff-roles'
      && response.request().method() === 'PUT');
  await adminBrowser.page.getByTestId('button-save-staff-role-colors').click();
  assert.equal((await saveResponse).status(), 200, 'Save only after all six corrected colors pass contrast checks.');
  const savedStaffAppearances = await api('/admin/community-chat/staff-roles', adminUser);
  assert.equal(savedStaffAppearances.items.length, 6);
  for (const original of originalStaffAppearances.items) {
    const saved = savedStaffAppearances.items.find(item => item.role === original.role);
    assert.ok(saved);
    assert.equal(saved.color, original.role === 'vip' ? '#123456' : original.color,
      `${original.role}: the server stores the submitted background and leaves other roles unchanged`);
    assert.ok(isAccessibleStaffRoleAppearance(saved.color, saved.badgeTextColor),
      `${original.role}: only an accessible color pair can be saved`);
    checks++;
  }
  assert.equal((await api('/admin/community-chat/staff-roles', adminUser)).items
    .find(item => item.role === 'vip').color, '#123456',
  'A fresh authenticated API read returns the saved VIP color.');
  await adminBrowser.page.reload({ waitUntil: 'domcontentloaded' });
  await adminBrowser.page.getByTestId('page-chat-salon').waitFor({ state: 'visible', timeout: 30_000 });
  await adminBrowser.page.getByTestId('button-chat-navigation').click();
  await adminBrowser.page.getByTestId('button-open-chat-management').click();
  await adminBrowser.page.getByTestId('admin-staff-role-appearance').waitFor({ state: 'visible', timeout: 30_000 });
  assert.equal((await vipRow.locator('input[type="color"]').nth(0).inputValue()).toUpperCase(), '#123456',
    'Reopening the signed-in web editor reloads the server-backed color.');
  assert.deepEqual(await readVipPreviewStyles(), draftPreviewStyles,
    'Both web examples show the same server-backed role styling after reload.');
  assert.equal(await adminBrowser.page.getByTestId('button-save-staff-role-colors').isDisabled(), true,
    'The reloaded settings are not treated as an unsaved draft.');
  assert.deepEqual(adminBrowser.pageErrors, [], 'The signed-in web role settings should not raise browser exceptions.');
  await adminBrowser.context.close();

  const publicBrowser = await loginInBrowser(emails[0]);
  await publicBrowser.page.goto(`${appOrigin}/profil/${users[2]}`, { waitUntil: 'domcontentloaded' });
  await publicBrowser.page.getByText(`Room Color Test 3 ${tag.slice(0, 6)}`, { exact: true })
    .waitFor({ state: 'visible', timeout: 30_000 });
  assert.equal(await publicBrowser.page.getByTestId('badge-profile-staff-role').count(), 0,
    'A regular signed-in viewer must not see the staff role title on a web profile.');
  assert.deepEqual(publicBrowser.pageErrors, [], 'The signed-in public profile should not raise browser exceptions.');
  await publicBrowser.context.close();
  checks += 8;

  console.log(`PASS ${checks} role and styling checks: six-role API privacy, persistent accessible colors, authenticated web UI and account separation.`);
} finally {
  const cleanupErrors = [];
  try {
    if (browser) await browser.close();
    if (staffAppearancesTouched && roleAdminToken && originalStaffAppearances) {
      await api('/admin/community-chat/staff-roles', roleAdminToken, 'PUT', originalStaffAppearances);
      staffAppearancesTouched = false;
    }
    if (guestUserId) await pool.query('DELETE FROM community_chat_guest_sessions WHERE user_id=$1', [guestUserId]);
    await pool.query('DELETE FROM chat_room_presence WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [users]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
    if (guestUserId) await pool.query('DELETE FROM community_users WHERE id=$1', [guestUserId]);
  } catch (error) {
    cleanupErrors.push(error);
  } finally {
    await pool.end();
  }
  assert.equal(cleanupErrors.length, 0,
    `Synthetic preference cleanup failed: ${cleanupErrors.map(error => String(error)).join('; ')}`);
}
